import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../sedeQaRuntimeGuard.js';
import {authorizePromotion,promotionConfig,readPromotionProfiles} from './tournamentPromotionQa.js';
import {planTournamentPromotion,promotionPlanSummary} from './tournamentPromotionDeliveryPlan.js';
import {lockQaFipaTournament} from './qaFipaGate.js';
import {readQaRegistrationWindow} from './qaRegistrationWindow.js';
import {DateTime} from 'luxon';
import {tournamentPromotionDeliveryTime} from './tournamentPromotionDeliveryTime.js';
import {promotionTarget,matchesPromotion} from './tournamentPromotionQa.js';
import {encodeNotificationLinkPayload} from '../../utils/notificacionesMetadata.js';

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
async function readDeliveryScope(c,actorId,tid){
 if(!await schemaReady(c))return null;
 await lockQaFipaTournament(c,tid);
 const tournament=(await c.query('select t.*,t.fecha_inicio::text as fecha_inicio,t.fecha_fin::text as fecha_fin from public.torneos t where t.id=$1 for update',[tid])).rows[0];
 if(!tournament)throw fail(404,'TORNEO_NOT_FOUND');
 const {venue}=await authorizePromotion(c,actorId,tournament.sede_id);
 const config=(await c.query('select config,qa_only,delivery_contract_version,delivery_summary from public.torneo_promotion_config_qa where torneo_id=$1 and sede_id=$2 for update',[tid,tournament.sede_id])).rows[0];
 if(!config||config.qa_only!==true)throw fail(409,'PROMOTION_NOT_CONFIGURED');
 return {tournament,venue,config};
}
async function openingContext(c,{tournament,venue,config},actorId,tid){
 const official=tournament.oficial===true||['club_oficial','nacional','internacional','mundial','fipa'].includes(tournament.nivel_torneo);
 let approved=false;
 if(official){
  const latest=(await c.query("select estado from public.crm_competition_requests_qa where tipo='fipa' and sede_id=$1 and torneo_id=$2 order by created_at desc,id desc limit 1 for share",[tournament.sede_id,tid])).rows[0];
  approved=latest?.estado==='aprobada';
  if(!approved)return {waiting:'pending_fipa'};
 }
 const window=await readQaRegistrationWindow(c,tid);
 const clock=(await c.query('select clock_timestamp() as now')).rows[0]?.now;
 const actualZone=(await c.query("select coalesce(to_jsonb(s)->>'timezone',to_jsonb(s)->>'zona_horaria') as time_zone from public.sedes s where s.id=$1 for share",[tournament.sede_id])).rows[0]?.time_zone;
 const context={contractVersion:1,config:config.config,tournament,venue:{...venue,timezone:actualZone},window,fipaAuthorized:approved,actorId,now:new Date(clock)};
 const readiness=planTournamentPromotion({...context,profiles:[]});
 return readiness.state==='planned'?{context}:{waiting:readiness.state};
}
async function queueInTransaction(c,actorId,tid){
 const scope=await readDeliveryScope(c,actorId,tid);if(!scope)return pending();
 const {tournament,config}=scope;
 // Historical default-on configurations never become delivery consent.
 if(config.delivery_contract_version!==1)return pending();
 if(config.delivery_summary?.cohort_frozen===true)return frozenReceipt(config.delivery_summary);
 if(!promotionConfig(config.config).activo)return {...pending(),state:'not_requested'};
 const {context,waiting}=await openingContext(c,scope,actorId,tid);
 if(waiting)return {...pending(),state:waiting};
 // authorizePromotion and the planner use the same authoritative venue clock.
 const today=DateTime.fromJSDate(context.now,{zone:context.venue.timezone}).toISODate();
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

async function saveJobPayload(c,job,payload){
 const saved=await c.query('update public.push_delivery_jobs set payload=$1::jsonb,updated_at=clock_timestamp() where id=$2 and source=$3 and idempotency_key=$4 returning id',[JSON.stringify(payload),job.id,SOURCE,job.idempotency_key]);
 if(saved.rowCount!==1)throw fail(503,'PROMOTION_INBOX_RECEIPT_UNCONFIRMED');
}
async function processInboxInTransaction(c,actorId,tid){
 const scope=await readDeliveryScope(c,actorId,tid);if(!scope)return pending();
 const {tournament,config}=scope;
 if(config.delivery_contract_version!==1)return pending();
 if(!config.delivery_summary?.cohort_frozen)return {...pending(),state:'waiting_cohort'};
 const receipt=frozenReceipt(config.delivery_summary);
 if(!promotionConfig(config.config).activo)return {...pending(),state:'not_requested'};
 const {context,waiting}=await openingContext(c,scope,actorId,tid);
 if(waiting)return {...pending(),state:waiting};
 const jobs=(await c.query("select id,idempotency_key,source,category,event_type,title,body,payload from public.push_delivery_jobs where source=$1 and category='marketing' and event_type='torneo_nuevo' and payload @> $2::jsonb order by idempotency_key for update",[SOURCE,JSON.stringify({contract_version:1,torneo_id:tid,sede_id:Number(tournament.sede_id)})])).rows;
 if(jobs.length!==receipt.planned||jobs.length>5000)throw fail(503,'PROMOTION_COHORT_UNVERIFIED');
 const result={qa_only:true,state:'inbox_reconciled',cohort:jobs.length,inbox_created:0,inbox_verified:0,inbox_skipped:0,waiting_player_clock:0,deferred:0,unprocessed:0,sent:0,transport_enabled:false};
 const today=DateTime.fromJSDate(context.now,{zone:context.venue.timezone}).toISODate(),target=promotionTarget(tournament);
 const since=new Date(Date.parse(today+'T00:00:00Z')-90*86400000).toISOString().slice(0,10);
 const delivered=jobs.filter(job=>job.payload?.inbox?.state==='created');
 if(delivered.some(job=>!Number.isSafeInteger(job.payload.inbox.notification_id)||job.payload.inbox.notification_id<=0))throw fail(503,'PROMOTION_INBOX_RECEIPT_UNVERIFIED');
 const confirmed=delivered.length?(await c.query('select id,user_id,tipo,titulo,mensaje,link from public.notificaciones where id=any($1::bigint[]) for share',[delivered.map(job=>job.payload.inbox.notification_id)])).rows:[];
 const confirmedById=new Map(confirmed.map(row=>[Number(row.id),row]));
 // Bound lock-holding/query work per invocation. Oldest unchecked pending jobs
 // come first, so a missing clock never starves the rest of a larger cohort.
 const candidates=jobs.filter(job=>!['created','skipped'].includes(job.payload?.inbox?.state)).sort((a,b)=>String(a.payload?.inbox_checked_at||'').localeCompare(String(b.payload?.inbox_checked_at||''))||a.idempotency_key.localeCompare(b.idempotency_key));
 const selected=new Set(candidates.slice(0,50).map(job=>job.id));result.unprocessed=Math.max(0,candidates.length-selected.size);
 for(const job of jobs){
  const p=job.payload,uid=p?.user_id;
  if(!UUID.test(String(uid))||job.idempotency_key!==`j38:v1:${tid}:${uid}`||p.contract_version!==1||p.torneo_id!==tid||p.sede_id!==Number(tournament.sede_id)||!job.title||!job.body)throw fail(503,'PROMOTION_QUEUE_SCOPE_CONFLICT');
  const link=encodeNotificationLinkPayload({original_link:`/torneos/${tid}`,type:'torneo_nuevo',torneo_id:tid,sede_id:Number(tournament.sede_id),recipient_user_id:uid,dedupe_key:job.idempotency_key});
  if(p.inbox?.state==='created'){
   const row=confirmedById.get(p.inbox.notification_id);
   if(!row||row.user_id!==uid||row.tipo!=='torneo_nuevo'||row.link!==link||row.titulo!==job.title||row.mensaje!==job.body)throw fail(503,'PROMOTION_INBOX_RECEIPT_UNVERIFIED');result.inbox_verified++;continue;
  }
  if(p.inbox?.state==='skipped'){result.inbox_skipped++;continue;}
  if(!selected.has(job.id))continue;
  // Lock the actual consent/profile/qualifying bookings before the final read.
  // A concurrent opt-out must commit before this check, or wait until this inbox transaction commits.
  await c.query('select id from public.jugadores_perfil where user_id=$1 for share',[uid]);
  await c.query('select user_id from public.push_notification_preferences where user_id=$1 for share',[uid]);
  await c.query('select id from public.reservas where user_id=$1 and sede_id=$2 and fecha >= $3 and fecha <= $4 for share',[uid,tournament.sede_id,since,today]);
  const profile=(await readPromotionProfiles(c,tournament.sede_id,today,{withTimeZone:true,userId:uid}))[0];
  if(!profile||profile.marketing_enabled!==true||matchesPromotion(profile,target,today)!=='matching'){
   await saveJobPayload(c,job,{...p,phase:'skipped',inbox_checked_at:context.now.toISOString(),inbox:{state:'skipped',reason:'eligibility_or_consent_changed'}});result.inbox_skipped++;continue;
  }
  const instant=new Date((await c.query('select clock_timestamp() as now')).rows[0]?.now);
  if(!Number.isFinite(instant.getTime())||DateTime.fromJSDate(instant,{zone:context.venue.timezone}).toISODate()!==today)throw fail(409,'PROMOTION_CLOCK_CHANGED_RETRY');
  let schedule;
  try{schedule=tournamentPromotionDeliveryTime({timeZone:profile.time_zone,now:instant});}
  catch(error){if(error.code!=='PROMOTION_PLAYER_CLOCK_UNKNOWN')throw error;await saveJobPayload(c,job,{...p,time_zone:null,not_before:null,phase:'waiting_clock',inbox_checked_at:instant.toISOString()});result.waiting_player_clock++;continue;}
  if(schedule.quiet){await saveJobPayload(c,job,{...p,time_zone:schedule.timeZone,not_before:schedule.notBefore,phase:'queued',inbox_checked_at:instant.toISOString()});result.deferred++;continue;}
  const freshWindow=await readQaRegistrationWindow(c,tid);
  if(planTournamentPromotion({...context,now:instant,window:freshWindow,profiles:[]}).state!=='planned')throw fail(409,'PROMOTION_WINDOW_CHANGED_RETRY');
  const existing=(await c.query('select id,tipo,titulo,mensaje from public.notificaciones where user_id=$1 and link=$2 for update',[uid,link])).rows;
  if(existing.length>1||existing.some(row=>row.tipo!=='torneo_nuevo'||row.titulo!==job.title||row.mensaje!==job.body))throw fail(503,'PROMOTION_INBOX_SCOPE_CONFLICT');
  const row=existing[0]||(await c.query("insert into public.notificaciones(user_id,tipo,titulo,mensaje,leida,link) select $1,$2,$3,$4,false,$5 where extract(hour from(clock_timestamp() at time zone $6))>=9 and extract(hour from(clock_timestamp() at time zone $6))<22 returning id",[uid,'torneo_nuevo',job.title,job.body,link,schedule.timeZone])).rows[0];
  if(!row)throw fail(409,'PROMOTION_PLAYER_CLOCK_CHANGED_RETRY');
  const notificationId=Number(row.id);if(!Number.isSafeInteger(notificationId)||notificationId<=0)throw fail(503,'PROMOTION_INBOX_RECEIPT_UNCONFIRMED');
  await saveJobPayload(c,job,{...p,time_zone:schedule.timeZone,not_before:schedule.notBefore,phase:'inbox_ready',inbox_checked_at:instant.toISOString(),inbox:{state:'created',notification_id:notificationId}});
  if(existing.length)result.inbox_verified++;else result.inbox_created++;
 }
 if(result.waiting_player_clock||result.deferred||result.unprocessed)result.state='inbox_pending';
 return result;
}

/** Prepared QA storage only. No route, startup work, scheduler or provider transport.
 * Uses existing attestation with every outbound/background/push flag kept false.
 * Missing additive metadata and version0 remain inert. Activation is separate. */
export function createQaTournamentPromotionQueue({pool,runtime,env=process.env}){
 if(!qaGuardRequired(runtime,env))return null;
 const guarded=createQaGuardedPool(pool,{runtime,env});
 const transact=async(actorId,torneoId,operation)=>{
  assertQaRuntime(runtime,env);
  const tid=Number(torneoId);
  if(!UUID.test(String(actorId||''))||!/^[1-9]\d*$/.test(String(torneoId))||!Number.isSafeInteger(tid))throw fail(400,'PROMOTION_SCOPE_INVALID');
  const c=await guarded.connect();let began=false,destroy=false;
  try{
   await c.query('begin');began=true;await c.query("set local statement_timeout='5000ms'");
   const result=await operation(c,actorId,tid);
   await c.query('commit');began=false;return result;
  }catch(error){if(began){try{await c.query('rollback');}catch{destroy=true;}}throw error;}
  finally{c.release(destroy);}
 };
 return {queueForTournament:(actorId,tid)=>transact(actorId,tid,queueInTransaction),processInboxForTournament:(actorId,tid)=>transact(actorId,tid,processInboxInTransaction)};
}
