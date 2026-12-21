import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {createQaTournamentPromotionQueue} from './tournamentPromotionQueueQa.js';

const actor='00000000-0000-4000-8000-000000000099';
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env={RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',RENDER_GIT_COMMIT:'a'.repeat(40)};
async function fixture({metadata=true,version=1}={}){
 const db=new PGlite(),calls=[],released=[];let injectSaveFailure=false,injectRollbackFailure=false,injectJobFailure=false,clock='2026-12-21T20:00:00Z',insertClock=null,windowReads=0,closeWindowOnRecheck=false;
 await db.exec(`create table user_roles(user_id uuid,role text,sede_id bigint);
 create table sedes(id bigint primary key,nombre text,alta_estado text,tipo_sede text,licencia_activa boolean,provisoria_hasta timestamptz,timezone text);
 insert into sedes values(4,'Club QA','habilitada','reservable',true,null,'America/Argentina/Buenos_Aires');
 insert into user_roles values('${actor}','admin_club',4);
 create table torneos(id bigint primary key,sede_id bigint,nombre text,estado text,deporte text,nivel_torneo text,tipo_competencia text,categoria text,categoria_edad text,fecha_inicio date,fecha_fin date,inscripcion_monto numeric,inscripcion_moneda text);
 insert into torneos values(33,4,'Copa QA','inscripcion_abierta','padbol','club_no_oficial','masculino','Libre','open','2026-12-27','2026-12-28',1000,'ARS');
 create table torneo_promotion_config_qa(torneo_id bigint primary key,sede_id bigint,config jsonb,qa_only boolean default true,delivery_state text default 'pending_notifications_module'${metadata?',delivery_contract_version integer default 0,delivery_summary jsonb default \'{}\'':''});
 insert into torneo_promotion_config_qa(torneo_id,sede_id,config${metadata?',delivery_contract_version':''}) values(33,4,'{"activo":true,"want_amp":false,"want_rem":false}'${metadata?','+version:''});
 create table jugadores_perfil(id bigint,user_id uuid,created_at timestamptz default now(),sede_id bigint,ciudad text,deportes text[],deportes_preferidos text[],fecha_nacimiento date,genero text,nivel text,categoria_validada boolean);
 create table push_notification_preferences(user_id uuid primary key,marketing_enabled boolean${metadata?',time_zone text':''});
 create table reservas(id bigint generated always as identity,user_id uuid,sede_id bigint,fecha date,estado text);
 create table push_delivery_jobs(id uuid primary key default gen_random_uuid(),idempotency_key text unique,source text,category text,event_type text,title text,body text,payload jsonb,actor_user_id uuid,recipient_count integer,status text,updated_at timestamptz default now());
 create table notificaciones(id bigint generated always as identity primary key,user_id uuid not null,tipo text not null,titulo text not null,mensaje text not null,leida boolean not null default false,link text,created_at timestamptz default now());
 create table crm_competition_requests_qa(id bigint,tipo text,sede_id bigint,torneo_id bigint,estado text,created_at timestamptz default now());
 create table qa_window(value jsonb);insert into qa_window values('{"qa_only":true,"torneo_id":33,"modo":"abierta","permite_inscripcion":true}');
 create function qa_refresh_registration_window(bigint)returns jsonb language sql as 'select value from qa_window';`);
 if(metadata)for(let n=1;n<=5;n++){
  await db.query(`insert into jugadores_perfil(id,user_id,sede_id,deportes,fecha_nacimiento,genero,nivel,categoria_validada) values($1,$2,4,array['padbol'],$3,$4,'3ra',true)`,[n,uid(n),n===5?null:'2000-01-01',n===4?'femenino':'masculino']);
  await db.query('insert into push_notification_preferences values($1,$2,$3)',[uid(n),n!==3,n===2?null:'Asia/Tokyo']);
 }
 const client={connectionParameters:{host:'db.vxikhdulhuvghfqeutnp.supabase.co',user:'postgres',database:'postgres'},release:destroy=>released.push(destroy),async query(sql,args){
  calls.push({sql,args});
  if(sql==='select clock_timestamp() as now')return {rows:[{now:clock}],rowCount:1};
  if(injectSaveFailure&&sql.startsWith('update public.torneo_promotion_config_qa'))throw Error('Injected storage failure');
  if(injectRollbackFailure&&sql==='rollback')throw Error('Injected rollback failure');
  if(injectJobFailure&&sql.startsWith('update public.push_delivery_jobs'))throw Error('Injected inbox receipt failure');
  if(sql.includes('qa_refresh_registration_window')){windowReads++;if(closeWindowOnRecheck&&windowReads>1)await db.exec("update qa_window set value=jsonb_set(value,'{permite_inscripcion}','false')");}
  const controlledClock=sql.startsWith('insert into public.notificaciones')?(insertClock||clock):clock;
  const r=await db.query(sql.replaceAll('clock_timestamp()',`('${controlledClock}'::timestamptz)`),args);return {...r,rowCount:r.affectedRows??r.rows.length};
 }};
 const pool={connect:async()=>client};
 return {db,calls,released,pool,api:createQaTournamentPromotionQueue({pool,runtime,env}),failSave:()=>{injectSaveFailure=true;},failRollback:()=>{injectRollbackFailure=true;},failJob:()=>{injectJobFailure=true;},setClock:value=>{clock=value;},setInsertClock:value=>{insertClock=value;},closeOnRecheck:()=>{windowReads=0;closeWindowOnRecheck=true;},close:()=>db.close()};
}
test('queue has no startup effects, is absent outside QA and cannot weaken outbound guards',async()=>{
 let connections=0;const pool={connect:async()=>{connections++;throw Error('unexpected connection');}};
 assert.equal(createQaTournamentPromotionQueue({pool,runtime:{},env:{}}),null);
 for(const key of ['outboundDeliveryEnabled','backgroundJobsEnabled','pushSendEnabled']){
  const api=createQaTournamentPromotionQueue({pool,runtime:{...runtime,[key]:true},env});await assert.rejects(api.queueForTournament(actor,33),{code:'QA_RUNTIME_UNAVAILABLE'});
 }
 assert.equal(connections,0);
});
test('old schema and version0 never read recipients, refresh opening or create queue rows',async()=>{
 for(const options of [{metadata:false},{version:0}]){
  const f=await fixture(options);try{const r=await f.api.queueForTournament(actor,33);assert.equal(r.state,'pending_notifications_module');assert.equal(r.sent,0);assert(!f.calls.some(c=>/qa_refresh_registration_window|from public.jugadores_perfil|insert into public.push_delivery_jobs/.test(c.sql)));assert.equal((await f.db.query('select count(*) from push_delivery_jobs')).rows[0].count,0);}finally{await f.close();}
 }
});
test('opening and approved FIPA gate audience access independently',async()=>{
 const f=await fixture();try{
 await f.db.exec(`update torneos set nivel_torneo='club_oficial';insert into crm_competition_requests_qa(id,tipo,sede_id,torneo_id,estado)values(1,'fipa',4,33,'pendiente');`);
 assert.equal((await f.api.queueForTournament(actor,33)).state,'pending_fipa');assert(!f.calls.some(c=>c.sql.includes('from public.jugadores_perfil')));
 await f.db.exec(`update crm_competition_requests_qa set estado='aprobada';update qa_window set value=jsonb_set(value,'{permite_inscripcion}','false');`);
 assert.equal((await f.api.queueForTournament(actor,33)).state,'not_open');assert(!f.calls.some(c=>c.sql.includes('from public.jugadores_perfil')));
 await f.db.exec(`update qa_window set value=jsonb_set(value,'{permite_inscripcion}','true');`);
 assert.equal((await f.api.queueForTournament(actor,33)).planned,2);
 }finally{await f.close();}
});
test('actual SQL atomically freezes opted-in cohort, clocks and factual copy without sends or private response IDs',async()=>{
 const f=await fixture();try{
 const result=await f.api.queueForTournament(actor,33);assert.equal(result.state,'transport_disabled');assert.equal(result.planned,2);assert.equal(result.unknown_player_clocks,1);assert.equal(result.unknown_profiles,1);assert.equal(result.sent,0);assert(!JSON.stringify(result).includes(uid(1)));
 const jobs=(await f.db.query('select * from push_delivery_jobs order by idempotency_key')).rows;assert.equal(jobs.length,2);assert.equal(jobs[0].payload.not_before,'2026-12-22T00:00:00.000Z');assert.equal(jobs[1].payload.phase,'waiting_clock');assert.equal(jobs[1].payload.not_before,null);assert.equal(jobs[0].title,'Club QA organiza un torneo');assert(jobs[0].body.includes('Copa QA'));assert(!f.calls.some(c=>/insert into public.notificaciones|push_delivery_attempts/.test(c.sql)));
 await f.db.exec(`update torneos set nombre='Edición posterior';update push_notification_preferences set marketing_enabled=true,time_zone='UTC';`);
 assert.deepEqual(await f.api.queueForTournament(actor,33),result);assert.equal((await f.db.query('select count(*) from push_delivery_jobs')).rows[0].count,2);assert((await f.db.query('select body from push_delivery_jobs limit 1')).rows[0].body.includes('Copa QA'));
 }finally{await f.close();}
});
test('zero-recipient opening is frozen and later consent does not become a second broadcast',async()=>{
 const f=await fixture();try{
 await f.db.exec('update push_notification_preferences set marketing_enabled=false');const r=await f.api.queueForTournament(actor,33);assert.equal(r.state,'completed');assert.equal(r.planned,0);assert.equal(r.cohort_frozen,true);
 await f.db.exec('update push_notification_preferences set marketing_enabled=true');assert.deepEqual(await f.api.queueForTournament(actor,33),r);assert.equal((await f.db.query('select count(*) from push_delivery_jobs')).rows[0].count,0);
 }finally{await f.close();}
});
test('role or venue revocation denies writes and an unknown venue clock is never replaced by UTC',async()=>{
 const f=await fixture();try{
 await f.db.exec('delete from user_roles');await assert.rejects(f.api.queueForTournament(actor,33),{code:'PROMOTION_FORBIDDEN'});
 await f.db.exec(`insert into user_roles values('${actor}','admin_club',4);update sedes set alta_estado='revocada';`);await assert.rejects(f.api.queueForTournament(actor,33),{code:'VENUE_UNAVAILABLE'});
 await f.db.exec(`update sedes set alta_estado='habilitada',timezone=null`);await assert.rejects(f.api.queueForTournament(actor,33),{code:'PROMOTION_CLOCK_UNVERIFIED'});assert.equal((await f.db.query('select count(*) from push_delivery_jobs')).rows[0].count,0);
 }finally{await f.close();}
});
test('a conflicting existing idempotency key rolls back the rest of the cohort without overwriting it',async()=>{
 const f=await fixture();try{
 await f.db.query(`insert into push_delivery_jobs(idempotency_key,source,payload)values($1,'other-module','{}')`,[`j38:v1:33:${uid(1)}`]);
 await assert.rejects(f.api.queueForTournament(actor,33),{code:'PROMOTION_QUEUE_SCOPE_CONFLICT'});
 assert.equal((await f.db.query('select count(*) from push_delivery_jobs')).rows[0].count,1);assert.deepEqual((await f.db.query('select delivery_summary from torneo_promotion_config_qa')).rows[0].delivery_summary,{});
 }finally{await f.close();}
});
test('saving the cohort receipt failing rolls back every newly inserted job',async()=>{
 const f=await fixture();try{
 f.failSave();await assert.rejects(f.api.queueForTournament(actor,33),/Injected storage failure/);assert.equal((await f.db.query('select count(*) from push_delivery_jobs')).rows[0].count,0);assert.deepEqual((await f.db.query('select delivery_summary from torneo_promotion_config_qa')).rows[0].delivery_summary,{});assert.equal(f.released.at(-1),false);
 }finally{await f.close();}
});
test('a failed rollback destroys the leased connection and preserves the original error',async()=>{
 const f=await fixture();try{
 f.failSave();f.failRollback();await assert.rejects(f.api.queueForTournament(actor,33),/Injected storage failure/);assert.equal(f.released.at(-1),true);
 }finally{await f.close();}
});
test('additive draft migration preserves historical default-on configs as version0 without a send or a consent change',async()=>{
 const f=await fixture({metadata:false});try{
 await f.db.exec(`create table torneo_calendar_operations_qa(id bigint);
 alter table torneo_promotion_config_qa add constraint torneo_promotion_config_qa_qa_only_check check(qa_only=true);
 alter table torneo_promotion_config_qa add constraint torneo_promotion_config_qa_delivery_state_check check(delivery_state='pending_notifications_module');`);
 const sql=await readFile(new URL('../../sql/candidates/20261221_tournament_promotion_queue_metadata_qa.sql',import.meta.url),'utf8');await f.db.exec(sql);
 const saved=(await f.db.query('select * from torneo_promotion_config_qa')).rows[0];assert.equal(saved.delivery_contract_version,0);assert.deepEqual(saved.delivery_summary,{});assert.deepEqual(saved.config,{activo:true,want_amp:false,want_rem:false});
 assert.equal((await f.api.queueForTournament(actor,33)).state,'pending_notifications_module');assert.equal((await f.db.query('select count(*) from push_delivery_jobs')).rows[0].count,0);
 await assert.rejects(f.db.exec(sql),/EXISTING_COLUMN_REQUIRES_REVIEW_BEFORE_RETRY/);await f.db.exec('rollback');
 assert.equal((await f.db.query('select delivery_contract_version from torneo_promotion_config_qa')).rows[0].delivery_contract_version,0);
 }finally{await f.close();}
});

test('inbox waits for each actual player clock and creates one unread notification without a push token',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);const waiting=await f.api.processInboxForTournament(actor,33);assert.equal(waiting.deferred,1);assert.equal(waiting.waiting_player_clock,1);assert.equal(waiting.inbox_created,0);
 await f.db.query('update push_notification_preferences set time_zone=$1 where user_id=$2',['UTC',uid(2)]);f.setClock('2026-12-22T12:00:00Z');
 const first=await f.api.processInboxForTournament(actor,33);assert.equal(first.inbox_created,2);assert.equal(first.sent,0);assert.equal(first.transport_enabled,false);assert(!JSON.stringify(first).includes(uid(1)));
 const rows=(await f.db.query('select * from notificaciones order by user_id')).rows;assert.equal(rows.length,2);assert(rows.every(r=>r.leida===false&&r.tipo==='torneo_nuevo'));assert(rows.every(r=>r.link.startsWith('padbol:notif:v1h:')));
 await f.db.exec('update notificaciones set leida=true');const again=await f.api.processInboxForTournament(actor,33);assert.equal(again.inbox_created,0);assert.equal(again.inbox_verified,2);assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,2);assert((await f.db.query('select leida from notificaciones')).rows.every(r=>r.leida===true));
 }finally{await f.close();}
});
test('consent revoked after opening is not restored and does not become a late opt-in broadcast',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);await f.db.query('update push_notification_preferences set marketing_enabled=false where user_id=$1',[uid(1)]);f.setClock('2026-12-22T12:00:00Z');
 const skipped=await f.api.processInboxForTournament(actor,33);assert.equal(skipped.inbox_skipped,1);assert.equal(skipped.inbox_created,0);
 await f.db.query('update push_notification_preferences set marketing_enabled=true where user_id=$1',[uid(1)]);assert.equal((await f.api.processInboxForTournament(actor,33)).inbox_skipped,1);assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,0);
 }finally{await f.close();}
});
test('a player moving outside the venue audience or division is skipped before the inbox insert',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);await f.db.query('update jugadores_perfil set sede_id=5 where user_id=$1',[uid(1)]);await f.db.query("update jugadores_perfil set genero='femenino' where user_id=$1",[uid(2)]);f.setClock('2026-12-22T12:00:00Z');
 const r=await f.api.processInboxForTournament(actor,33);assert.equal(r.inbox_skipped,2);assert.equal(r.inbox_created,0);assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,0);
 }finally{await f.close();}
});
test('fresh FIPA, registration, role and venue guards apply again to a frozen cohort',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);await f.db.exec("update torneos set nivel_torneo='club_oficial'");assert.equal((await f.api.processInboxForTournament(actor,33)).state,'pending_fipa');
 await f.db.exec("insert into crm_competition_requests_qa(id,tipo,sede_id,torneo_id,estado)values(1,'fipa',4,33,'aprobada');update qa_window set value=jsonb_set(value,'{permite_inscripcion}','false')");assert.equal((await f.api.processInboxForTournament(actor,33)).state,'not_open');
 await f.db.exec('delete from user_roles');await assert.rejects(f.api.processInboxForTournament(actor,33),{code:'PROMOTION_FORBIDDEN'});await f.db.exec(`insert into user_roles values('${actor}','admin_club',4);update sedes set alta_estado='revocada'`);await assert.rejects(f.api.processInboxForTournament(actor,33),{code:'VENUE_UNAVAILABLE'});
 assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,0);
 }finally{await f.close();}
});
test('inbox creation and durable job receipt are one transaction on storage failure',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);f.setClock('2026-12-22T12:00:00Z');f.failJob();await assert.rejects(f.api.processInboxForTournament(actor,33),/Injected inbox receipt failure/);
 assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,0);assert((await f.db.query('select payload from push_delivery_jobs')).rows.every(row=>!row.payload.inbox));
 }finally{await f.close();}
});
test('an already delivered but missing inbox row never causes a replacement notification',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);f.setClock('2026-12-22T12:00:00Z');await f.api.processInboxForTournament(actor,33);await f.db.exec('delete from notificaciones');
 await assert.rejects(f.api.processInboxForTournament(actor,33),{code:'PROMOTION_INBOX_RECEIPT_UNVERIFIED'});assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,0);
 }finally{await f.close();}
});
test('the database insert itself rejects crossing into 22h after the application clock check',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);f.setClock('2026-12-22T12:59:59Z');f.setInsertClock('2026-12-22T13:00:00Z');
 await assert.rejects(f.api.processInboxForTournament(actor,33),{code:'PROMOTION_PLAYER_CLOCK_CHANGED_RETRY'});assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,0);assert((await f.db.query('select payload from push_delivery_jobs')).rows.every(row=>!row.payload.inbox));
 }finally{await f.close();}
});
test('registration closing between readiness and insert rolls back the notification batch',async()=>{
 const f=await fixture();try{
 await f.api.queueForTournament(actor,33);f.setClock('2026-12-22T12:00:00Z');f.closeOnRecheck();
 await assert.rejects(f.api.processInboxForTournament(actor,33),{code:'PROMOTION_WINDOW_CHANGED_RETRY'});assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,0);
 }finally{await f.close();}
});
test('bounded batches let the rest of a cohort proceed despite quiet hours and a missing player clock',async()=>{
 const f=await fixture();try{
 await f.db.exec(`insert into jugadores_perfil(id,user_id,sede_id,deportes,fecha_nacimiento,genero,nivel,categoria_validada)
 select n,('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,4,array['padbol'],'2000-01-01'::date,'masculino','3ra',true from generate_series(6,56) n;
 insert into push_notification_preferences select user_id,true,'UTC' from jugadores_perfil where id>=6;`);
 assert.equal((await f.api.queueForTournament(actor,33)).planned,53);
 const first=await f.api.processInboxForTournament(actor,33);assert.equal(first.unprocessed,3);assert.equal(first.inbox_created,48);assert.equal(first.deferred,1);assert.equal(first.waiting_player_clock,1);
 const next=await f.api.processInboxForTournament(actor,33);assert.equal(next.unprocessed,0);assert.equal(next.inbox_created,3);assert.equal(next.inbox_verified,48);
 assert.equal((await f.db.query('select count(*) from notificaciones')).rows[0].count,51);assert.equal((await f.db.query('select count(distinct link) from notificaciones')).rows[0].count,51);
 }finally{await f.close();}
});
