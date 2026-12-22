import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';

const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69';
const outsider='d29ec7e5-f01e-4594-aa30-371ad3194851';
const contact='22222222-2222-4222-8222-222222222222';
const conv='11111111-1111-4111-8111-111111111111';
const caseId='33333333-3333-4333-8333-333333333333';
const replyId='44444444-4444-4444-8444-444444444444';
const requestId='55555555-5555-4555-8555-555555555555';
const plan='66666666-6666-4666-8666-666666666666';
const plan2='77777777-7777-4777-8777-777777777777';
const tenant='88888888-8888-4888-8888-888888888888';
const channel='99999999-9999-4999-8999-999999999999';
const organization='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const recipient='5491155555555';
const license='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const inboundOld='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const inboundOther='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const inboundFuture='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const inboundInfinity='ffffffff-ffff-4fff-8fff-ffffffffffff';
const inboundNear='12121212-1212-4212-8212-121212121212';
const pendingReply='13131313-1313-4313-8313-131313131313';
const config={graphVersion:'v26.0',phoneNumberId:'1376102838911694',wabaId:'928900479733370',channelId:channel,organizationId:organization};
const body='Hola, te compartimos el presupuesto aprobado.';
const templateKey='presupuesto_es',templateName='presupuesto_es';

test('Postgres 107 generic template claim/dispatch: consent, config locks, origin/window, replay/conflict, pending and concurrency',{timeout:240000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'crm792-t107-'));const port=39000+Math.floor(Math.random()*8000);let running=false;let a,b;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};a=new pg.Client(cfg);await a.connect();
  await a.query(`create role anon;create role authenticated;create role service_role;create role postgres superuser;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;create function auth.role() returns text language sql stable as $f$ select current_setting('role',true) $f$;create extension if not exists "uuid-ossp";create extension if not exists pgcrypto;`);
  await a.query(await readFile(new URL('../sql/migrations/rpc_schema_real.sql',import.meta.url),'utf8'));
  await a.query("create sequence public.crm_commercial_team_audit_id_seq;alter table public.crm_commercial_team_audit alter column id set default nextval('public.crm_commercial_team_audit_id_seq');");
  await a.query(`create function public.crm_commercial_team_manage(p_actor uuid,p_superadmin boolean) returns boolean language sql stable set search_path=pg_catalog,public as $$ select coalesce(p_superadmin,false) or exists(select 1 from auth.users where id=p_actor and id='7225442b-defd-42c1-a5a2-b9c1c339fa69'::uuid and lower(email)='sm@padbol.com' and email_confirmed_at is not null) $$;
   create function public.crm_commercial_team_case_allowed(p_actor uuid,p_superadmin boolean,p_assigned uuid) returns boolean language sql stable set search_path=pg_catalog,public as $$ select p_actor is not null and (public.crm_commercial_team_manage(p_actor,p_superadmin) or exists(select 1 from public.crm_commercial_advisors a join auth.users u on u.id=a.user_id where a.user_id=p_actor and a.user_id=p_assigned and a.active and u.email_confirmed_at is not null and lower(u.email)=a.email)) $$;`);
  await a.query(await readFile(new URL('../sql/20261020000000_crm_whatsapp_manual_claim.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/migrations/20261026100000_commercial_visible_conversations.sql',import.meta.url),'utf8'));
  for(const path of ['../supabase/migrations/20261214161721_crm_competition_requests_qa.sql','../supabase/migrations/20261214175938_crm_core_qa_bootstrap.sql','../supabase/migrations/20261214222609_crm_attention_receipts_qa.sql','../sql/candidates/20261221_crm792_team_lifecycle.sql','../sql/candidates/20261221_crm792_manager_coherence.sql','../sql/candidates/20261221_crm792_advisory_locking.sql','../sql/candidates/20261221_crm792_stage4_actions.sql','../sql/candidates/20261221_crm792_stage5_agenda.sql','../sql/candidates/20261221_crm792_stage6_delivery.sql','../sql/candidates/20261221_crm792_stage7_management_type.sql','../sql/candidates/20261221_crm792_stage8_retry.sql','../sql/candidates/20261222_crm792_generic_template_claim.sql'])await a.query(await readFile(new URL(path,import.meta.url),'utf8'));
  await a.query(`insert into auth.users values('${manager}','sm@padbol.com',now()),('${outsider}','outsider@example.invalid',now());
   insert into crm_contacts(id,nombre,email_normalized,phone_normalized,review_needed) values('${contact}','Cliente','client@example.test','${recipient}',false);
   insert into crm_conversations(id,contact_id,source_channel,source_ref,attempt_id,identity_used,estado,origin,received_at,ticket_number,test_hidden_at)
    values('${conv}','${contact}','whatsapp','wa-source','wa-attempt','${recipient}','nuevo','whatsapp:1376102838911694',now()-interval '48 hours',100001,null);
   insert into crm_commercial_cases(id,conversation_id,assigned_user_id,status,progress_state) values('${caseId}','${conv}','${manager}','open','nuevo');
   insert into organizaciones(id,nombre) values('${organization}','Padbol QA');
   insert into whatsapp_tenants(id,organization_id,display_name,status) values('${tenant}','${organization}','Padbol QA','active');
   insert into whatsapp_tenant_channels(id,tenant_id,meta_phone_number_id,meta_waba_id,credential_ref,active) values('${channel}','${tenant}','1376102838911694','928900479733370','QA_REF',true);
   insert into crm_commercial_followups(id,case_type,case_id,conversation_id,language,consent_evidence,template_key,started_by,status,recipient_wa_id) values('${plan}','whatsapp','${caseId}','${conv}','es','Cliente autorizó expresamente seguimiento por WhatsApp','${templateKey}','${manager}','active','${recipient}');
   insert into solicitudes_licencia(id,nombre_club,pais,ciudad,nombre_responsable,email,whatsapp,whatsapp_followup_consent,whatsapp_followup_consent_source,whatsapp_followup_consent_version,whatsapp_followup_consent_text,whatsapp_followup_consent_at) values('${license}','Club','Uruguay','Montevideo','Cliente','client@example.test','${recipient}',true,'web_form','whatsapp-followup-v1','Acepto seguimiento por WhatsApp',now()-interval '2 days');
   insert into crm_inbound_events(id,conversation_id,source_channel,source_ref,origin,body,received_at) values('${inboundOld}','${conv}','whatsapp','wa-old','whatsapp:1376102838911694','Hola',now()-interval '25 hours');`);
  b=new pg.Client(cfg);await b.connect();
  const projected=(await a.query('select public.crm_commercial_team_case_read($1,false,$2) r',[manager,caseId])).rows[0].r;
  assert.equal(projected.origin,'whatsapp:1376102838911694');assert.equal(Array.isArray(projected.inbound),true);assert.equal(Array.isArray(projected.replies),true);

  const claim=(over={})=>{const v={actor:manager,superadmin:false,case:caseId,reply:replyId,request:requestId,language:'es',key:templateKey,name:templateName,code:'es',body,config,...over};return a.query('select public.crm_commercial_team_claim_template($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) r',[v.actor,v.superadmin,v.case,v.reply,v.request,v.language,v.key,v.name,v.code,v.body,v.config]);};
  const dispatch=(over={})=>{const v={actor:manager,superadmin:false,case:caseId,reply:replyId,request:requestId,language:'es',key:templateKey,name:templateName,code:'es',config,...over};return a.query('select public.crm_commercial_team_template_dispatch_check($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) r',[v.actor,v.superadmin,v.case,v.reply,v.request,v.language,v.key,v.name,v.code,v.config]);};
  const countRows=async(request='99999999-9999-4999-8999-999999999999')=> (await a.query("select (select count(*) from crm_replies where id=$1)::int replies,(select count(*) from crm_commercial_case_send_attempts where reply_id=$1)::int attempts,(select count(*) from crm_commercial_team_audit where action='whatsapp_template_claimed' and subject_id=$2 and details->>'requestId'=$3)::int audits",[replyId,caseId,request])).rows[0];

  // Roles/scope/NULL/format are rejected before any durable claim.
  await assert.rejects(claim({actor:outsider,request:'66666666-6666-4666-8666-666666666666',reply:'77777777-7777-4777-8777-777777777777'}),/case unavailable|case_unavailable/);
  await assert.rejects(claim({language:null}),/invalid template request/);
  await assert.rejects(claim({name:null}),/invalid template request/);
  await assert.rejects(claim({code:null}),/invalid template request/);
  await assert.rejects(claim({key:'ab'}),/invalid template request/);
  await assert.rejects(claim({key:null}),/invalid template request/);
  await assert.rejects(claim({config:{...config,wabaId:'111111111111111'}}),/config_unavailable/);
  await assert.rejects(claim({config:{...config,extra:'secret'}}),/invalid_request/);
  // Reply/case/recipient/config/origin/consent/window guard failures roll back the claim.
  await a.query("update crm_contacts set review_needed=true where id=$1",[contact]);
  await assert.rejects(claim(),/recipient_unavailable/);
  await a.query("update crm_contacts set review_needed=false where id=$1",[contact]);
  await a.query("update crm_conversations set origin='whatsapp:999999999999999' where id=$1",[conv]);
  await assert.rejects(claim(),/case unavailable|recipient_unavailable/);
  await a.query("update crm_conversations set origin='whatsapp:1376102838911694' where id=$1",[conv]);
  await a.query("update crm_commercial_cases set status='suspended' where id=$1",[caseId]);
  await assert.rejects(claim(),/case unavailable|case_unavailable/);
  await a.query("update crm_commercial_cases set status='open' where id=$1",[caseId]);
  await a.query("update crm_conversations set test_hidden_at=now() where id=$1",[conv]);
  await assert.rejects(claim(),/case unavailable|case_unavailable/);
  await a.query("update crm_conversations set test_hidden_at=null where id=$1",[conv]);
  await a.query("update whatsapp_tenant_channels set active=false where id=$1",[channel]);
  await assert.rejects(claim(),/config_unavailable/);
  await a.query("update whatsapp_tenant_channels set active=true where id=$1",[channel]);
  await a.query("update whatsapp_tenants set status='inactive' where id=$1",[tenant]);
  await assert.rejects(claim(),/config_unavailable/);
  await a.query("update whatsapp_tenants set status='active' where id=$1",[tenant]);

  // Future, infinity, missing, near-24h and non-current-origin evidence never authorise.
  await a.query("insert into crm_inbound_events(id,conversation_id,source_channel,source_ref,origin,body,received_at) values($1,$2,'whatsapp','wa-future','whatsapp:1376102838911694','Futuro',now()+interval '1 hour')",[inboundFuture,conv]);
  await assert.rejects(claim(),/window_invalid/);
  await a.query('delete from crm_inbound_events where id=$1',[inboundFuture]);
  await a.query("insert into crm_inbound_events(id,conversation_id,source_channel,source_ref,origin,body,received_at) values($1,$2,'whatsapp','wa-inf','whatsapp:1376102838911694','Infinito','infinity')",[inboundInfinity,conv]);
  await assert.rejects(claim(),/window_invalid/);
  await a.query('delete from crm_inbound_events where id=$1',[inboundInfinity]);
  await a.query("insert into crm_inbound_events(id,conversation_id,source_channel,source_ref,origin,body,received_at) values($1,$2,'whatsapp','wa-other','whatsapp:999999999999999','Otro origen',now()-interval '25 hours')",[inboundOther,conv]);
  await a.query('delete from crm_inbound_events where id=$1',[inboundOld]);
  await assert.rejects(claim(),/window_invalid/);
  await a.query('delete from crm_inbound_events where id=$1',[inboundOther]);
  await assert.rejects(claim(),/window_invalid/);
  await a.query("insert into crm_inbound_events(id,conversation_id,source_channel,source_ref,origin,body,received_at) values($1,$2,'whatsapp','wa-old','whatsapp:1376102838911694','Hola',now()-interval '25 hours')",[inboundOld,conv]);
  await a.query("begin");await a.query("update crm_inbound_events set received_at=now()-interval '24 hours' where id=$1",[inboundOld]);
  await assert.rejects(claim(),/window_closed/);await a.query('rollback');
  await a.query("begin");await a.query("update crm_inbound_events set received_at=now()-interval '23 hours 59 minutes' where id=$1",[inboundOld]);
  await assert.rejects(claim(),/window_closed/);await a.query('rollback');
  await a.query("update crm_inbound_events set received_at=now()-interval '25 hours' where id=$1",[inboundOld]);

  // Opt-out and missing positive consent are closed; absence of opt-out is not consent.
  await a.query("insert into crm_commercial_followup_optouts(recipient_wa_id,conversation_id) values($1,$2)",[recipient,conv]);
  await assert.rejects(claim(),/opted_out/);
  await a.query('delete from crm_commercial_followup_optouts where recipient_wa_id=$1',[recipient]);
  await a.query('update solicitudes_licencia set whatsapp_followup_consent=false,whatsapp_followup_consent_source=null,whatsapp_followup_consent_version=null,whatsapp_followup_consent_text=null,whatsapp_followup_consent_at=null where id=$1',[license]);
  await assert.rejects(claim(),/consent_unavailable/);
  await a.query("update solicitudes_licencia set whatsapp_followup_consent=true,whatsapp_followup_consent_source='web_form',whatsapp_followup_consent_version='whatsapp-followup-v1',whatsapp_followup_consent_text='Acepto seguimiento por WhatsApp',whatsapp_followup_consent_at=now()-interval '2 days' where id=$1",[license]);
  await a.query("update crm_commercial_followups set consent_revoked_at=now() where id=$1",[plan]);
  await assert.rejects(claim(),/consent_unavailable/);
  await a.query('update crm_commercial_followups set consent_revoked_at=null where id=$1',[plan]);

  // Pending send blocks; the response is blocked, not a new claim/send.
  await a.query("insert into crm_replies(id,conversation_id,body,operador,status) values($1,$2,'Pendiente','sm@padbol.com','pending')",[pendingReply,conv]);
  await a.query('insert into crm_whatsapp_manual_attempts(reply_id,conversation_id) values($1,$2)',[pendingReply,conv]);
  const pending=await claim({request:'88888888-8888-4888-8888-888888888888',reply:'99999999-9999-4999-8999-999999999999'});
  assert.equal(pending.rows[0].r.blocked,true);
  await a.query('delete from crm_whatsapp_manual_attempts where reply_id=$1',[pendingReply]);await a.query('delete from crm_replies where id=$1',[pendingReply]);

  // Positive claim with both real existing consents and active config; non-current-origin future is ignored.
  await a.query("update crm_inbound_events set source_ref='wa-other-future',body='Otro futuro',received_at=now()+interval '1 hour' where id=$1",[inboundOther]);
  const positive=await claim();const pos=positive.rows[0].r;
  assert.equal(pos.created,true);assert.equal(pos.recipient,recipient);assert.equal(pos.attemptStatus,'reserved');assert.equal(pos.replyStatus,'pending');
  assert.equal((await a.query('select body,status,operador from crm_replies where id=$1',[replyId])).rows[0].body,body);
  const auditPlan=(await a.query("select actor_id,details from crm_commercial_team_audit where action='whatsapp_template_claimed' and subject_id=$1 and details->>'requestId'=$2",[caseId,requestId])).rows[0];
  assert.equal(auditPlan.actor_id,manager);assert.equal(auditPlan.details.recipient,recipient);assert.equal(auditPlan.details.providerConfig.channelId,channel);assert.equal(auditPlan.details.providerConfig.graphVersion,'v26.0');
  assert.equal(Object.hasOwn(auditPlan.details,'body'),false);assert.equal((await countRows(requestId)).attempts,1);assert.equal((await countRows(requestId)).audits,1);

  // Dispatch revalidates current config/consent/window while the caller holds the locks.
  await a.query("update crm_commercial_case_send_attempts set status='dispatching' where reply_id=$1",[replyId]);
  const dispatched=await dispatch();assert.equal(dispatched.rows[0].r.ok,true);
  await a.query('update whatsapp_tenant_channels set active=false where id=$1',[channel]);
  const revoked=await dispatch();assert.equal(revoked.rows[0].r.ok,false);assert.equal(revoked.rows[0].r.reason,'config_unavailable');
  await a.query('update whatsapp_tenant_channels set active=true where id=$1',[channel]);
  await a.query("delete from crm_commercial_followup_optouts where recipient_wa_id=$1",[recipient]);
  await a.query("insert into crm_commercial_followup_optouts(recipient_wa_id,conversation_id) values($1,$2)",[recipient,conv]);
  const opted=await dispatch();assert.equal(opted.rows[0].r.ok,false);assert.equal(opted.rows[0].r.reason,'opted_out');
  await a.query('delete from crm_commercial_followup_optouts where recipient_wa_id=$1',[recipient]);
  await a.query("update crm_inbound_events set received_at=now()+interval '1 hour' where id=$1",[inboundOld]);
  const futureDispatch=await dispatch();assert.equal(futureDispatch.rows[0].r.ok,false);assert.equal(futureDispatch.rows[0].r.reason,'window_invalid');
  await a.query("update crm_inbound_events set received_at=now()-interval '25 hours' where id=$1",[inboundOld]);

  // Replay returns the same plan without a fresh reply/attempt, and a request conflict does not write.
  const replay=await claim();assert.equal(replay.rows[0].r.created,false);assert.equal(replay.rows[0].r.attemptStatus,'dispatching');
  assert.deepEqual(await countRows(requestId),{replies:1,attempts:1,audits:1});
  await a.query("insert into crm_commercial_followups(id,case_type,case_id,conversation_id,language,consent_evidence,template_key,started_by,status,recipient_wa_id) values($1,'whatsapp',$2,$3,'es','Cliente autorizó otro seguimiento','otra_es',$4,'active',$5)",[plan2,caseId,conv,manager,recipient]);
  await assert.rejects(claim({key:'otra_es',name:'otra_es'}),/template request conflict/);
  assert.deepEqual(await countRows(requestId),{replies:1,attempts:1,audits:1});

  // Clear the claimed reply as sent, then prove two simultaneous claims produce one durable attempt.
  await a.query("update crm_replies set status='sent',provider_message_id='wamid.sql-1' where id=$1",[replyId]);
  await a.query("update crm_commercial_case_send_attempts set status='sent' where reply_id=$1",[replyId]);
  const reply2='14141414-1414-4414-8414-141414141414',request2='15151515-1515-4515-8515-151515151515';
  const values=[manager,false,caseId,reply2,request2,'es',templateKey,templateName,'es',body,JSON.stringify(config)];
  const sql='select public.crm_commercial_team_claim_template($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) r';
  const results=await Promise.all([a.query(sql,values),b.query(sql,values)]);
  const created=results.filter(x=>x.rows[0].r.created===true);assert.equal(created.length,1);
  const rows=(await a.query("select (select count(*) from crm_replies where id=$1)::int replies,(select count(*) from crm_commercial_case_send_attempts where reply_id=$1)::int attempts,(select count(*) from crm_commercial_team_audit where action='whatsapp_template_claimed' and subject_id=$2 and details->>'requestId'=$3)::int audits",[reply2,caseId,request2])).rows[0];
  assert.deepEqual(rows,{replies:1,attempts:1,audits:1});
 }finally{if(a)await a.end().catch(()=>{});if(b)await b.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
