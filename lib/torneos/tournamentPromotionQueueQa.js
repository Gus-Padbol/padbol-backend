import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../sedeQaRuntimeGuard.js';
import {authorizePromotion,promotionConfig,readPromotionProfiles} from './tournamentPromotionQa.js';
import {planTournamentPromotion,promotionPlanSummary} from './tournamentPromotionDeliveryPlan.js';
import {lockQaFipaTournament} from './qaFipaGate.js';
import {readQaRegistrationWindow} from './qaRegistrationWindow.js';
import {DateTime} from 'luxon';

const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SOURCE='qa_tournament_notice_queue_v1';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const pending=()=>({qa_only:true,state:'pending_notifications_module',planned:0,sent:0,transport_enabled:false});
const fields=['matching_players','eligible_opted_in','unknown_profiles','unknown_player_clocks','planned'];
function frozenReceipt(value){
 if(!value||value.cohort_frozen!==true||value.receipt_type!=='cohort_creation'
   ||!['transport_disabled','completed'].includes(value.state)||value.qa_only!==true
   ||value.transport_enabled!==false||value.sent!==0
   ||fields.some(key=>!Number.isSafeInteger(value[key])||value[key]<0))throw fail(503,'PROMOTION_COHORT_UNVERIFIED');
 // Explicit projection: even a damaged stored JSON object cannot expose identities.
 return Object.fromEntries(['qa_only','state','receipt_type','cohort_frozen','transport_enabled','sent',...fields].map(k=>[k,value[k]]));
}
async function schemaReady(c){
 const rows=(await c.query(`select table_name,column_name,data_type from information_schema.columns where table_schema='public' and
 ((table_name='push_notification_preferences' and column_name='time_zone') or
 (table_name='torneo_promotion_config_qa' and column_name in('delivery_contract_version','delivery_summary')))`)).rows;
 const actual=new Map(rows.map(r=>[r.table_name+'.'+r.column_name,r.data_type]));
 return actual.get('push_notification_preferences.time_zone')==='text'
  &&actual.get('torneo_promotion_config_qa.delivery_contract_version')==='integer'
  &&actual.get('torneo_promotion_config_qa.delivery_summary')==='jsonb';
}
async function queueInTransaction(c,actorId,tid){
 if(!await schemaReady(c))return pending();
 await lockQaFipaTournament(c,tid);
 const tournament=(await c.query('select t.*,t.fecha_inicio::text as fecha_inicio,t.fecha_fin::text as fecha_fin from public.torneos t where t.id=$1 for update',[tid])).rows[0];
 if(!tournament)throw fail(404,'TORNEO_NOT_FOUND');
 const {venue}=await authorizePromotion(c,actorId,tournament.sede_id);
 const config=(await c.query('select config,qa_only,delivery_contract_version,delivery_summary from public.torneo_promotion_config_qa where torneo_id=$1 and sede_id=$2 for update',[tid,tournament.sede_id])).rows[0];
 if(!config||config.qa_only!==true)throw fail(409,'PROMOTION_NOT_CONFIGURED');
 // Historical default-on configurations never become delivery consent.
 if(config.delivery_contract_version!==1)return pending();
 if(config.delivery_summary?.cohort_frozen===true)return frozenReceipt(config.delivery_summary);
 if(!promotionConfig(config.config).activo)return {...pending(),state:'not_requested'};
 const official=tournament.oficial===true||['club_oficial','nacional','internacional','mundial','fipa'].includes(tournament.nivel_torneo);
 let approved=false;
 if(official){
  const latest=(await c.query("select estado from public.crm_competition_requests_qa where tipo='fipa' and sede_id=$1 and torneo_id=$2 order by created_at desc,id desc limit 1 for share",[tournament.sede_id,tid])).rows[0];
  approved=latest?.estado==='aprobada';
  if(!approved)return {...pending(),state:'pending_fipa'};
 }
 const window=await readQaRegistrationWindow(c,tid);
 // Validate opening before reading private audience data or persisting any jobs.
 const clock=(await c.query('select clock_timestamp() as now')).rows[0]?.now;
 const actualZone=(await c.query("select coalesce(to_jsonb(s)->>'timezone',to_jsonb(s)->>'zona_horaria') as time_zone from public.sedes s where s.id=$1 for share",[tournament.sede_id])).rows[0]?.time_zone;
 const context={contractVersion:1,config:config.config,tournament,venue:{...venue,timezone:actualZone},window,fipaAuthorized:approved,actorId,now:new Date(clock)};
 const readiness=planTournamentPromotion({...context,profiles:[]});
 if(readiness.state!=='planned')return {...pending(),state:readiness.state};
 // authorizePromotion and the planner use the same authoritative venue clock.
 const today=DateTime.fromJSDate(context.now,{zone:actualZone}).toISODate();
 const profiles=await readPromotionProfiles(c,tournament.sede_id,today,{withTimeZone:true});
 const plan=planTournamentPromotion({...context,profiles});
 if(plan.jobs.length){
  await c.query(`insert into public.push_delivery_jobs(idempotency_key,source,category,event_type,title,body,payload,actor_user_id,recipient_count,status)
   select idempotency_key,source,category,event_type,title,body,payload,actor_user_id,recipient_count,'processing'
   from jsonb_to_recordset($1::jsonb) as j(idempotency_key text,source text,category text,event_type text,title text,body text,payload jsonb,actor_user_id uuid,recipient_count integer)
   on conflict(idempotency_key) do nothing`,[JSON.stringify(plan.jobs)]);
  const existing=(await c.query('select idempotency_key,source,category,event_type,payload,actor_user_id,recipient_count from public.push_delivery_jobs where idempotency_key=any($1::text[]) for update',[plan.jobs.map(j=>j.idempotency_key)])).rows;
  const byKey=new Map(existing.map(row=>[row.idempotency_key,row]));
  if(existing.length!==plan.jobs.length||byKey.size!==plan.jobs.length)throw fail(503,'PROMOTION_QUEUE_UNCONFIRMED');
  for(const job of plan.jobs){
   const row=byKey.get(job.idempotency_key);
   if(!row||row.source!==SOURCE||row.category!=='marketing'||row.event_type!=='torneo_nuevo'
    ||row.actor_user_id!==actorId||row.recipient_count!==1
    ||row.payload?.contract_version!==1||row.payload?.user_id!==job.payload.user_id
    ||row.payload?.torneo_id!==tid||row.payload?.sede_id!==Number(tournament.sede_id))throw fail(503,'PROMOTION_QUEUE_SCOPE_CONFLICT');
  }
 }
 const receipt={...promotionPlanSummary(plan),qa_only:true,state:plan.jobs.length?'transport_disabled':'completed',receipt_type:'cohort_creation',cohort_frozen:true,transport_enabled:false};
 const saved=await c.query(`update public.torneo_promotion_config_qa set delivery_state=$1,delivery_summary=$2::jsonb
  where torneo_id=$3 and sede_id=$4 and qa_only=true and delivery_contract_version=1
  and coalesce(delivery_summary->>'cohort_frozen','false')<>'true' returning torneo_id`,[receipt.state,JSON.stringify(receipt),tid,tournament.sede_id]);
 if(saved.rowCount!==1)throw fail(503,'PROMOTION_COHORT_UNCONFIRMED');
 return frozenReceipt(receipt);
}

/** Prepared QA storage only. No route, startup work, scheduler or provider transport.
 * Uses existing attestation with every outbound/background/push flag kept false.
 * Missing additive metadata and version0 remain inert. Activation is separate. */
export function createQaTournamentPromotionQueue({pool,runtime,env=process.env}){
 if(!qaGuardRequired(runtime,env))return null;
 const guarded=createQaGuardedPool(pool,{runtime,env});
 return {async queueForTournament(actorId,torneoId){
  assertQaRuntime(runtime,env);
  const tid=Number(torneoId);
  if(!UUID.test(String(actorId||''))||!/^[1-9]\d*$/.test(String(torneoId))||!Number.isSafeInteger(tid))throw fail(400,'PROMOTION_SCOPE_INVALID');
  const c=await guarded.connect();let began=false,destroy=false;
  try{
   await c.query('begin');began=true;await c.query("set local statement_timeout='5000ms'");
   const result=await queueInTransaction(c,actorId,tid);
   await c.query('commit');began=false;return result;
  }catch(error){if(began){try{await c.query('rollback');}catch{destroy=true;}}throw error;}
  finally{c.release(destroy);}
 }};
}
