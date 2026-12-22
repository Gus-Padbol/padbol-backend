import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {createCommercialTemplateTransport} from './crmCommercialTemplateTransport.js';
import {createCommercialTeamSender} from './crmCommercialTeamSender.js';

const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69';
const contact='22222222-2222-4222-8222-222222222222';
const conv='11111111-1111-4111-8111-111111111111';
const caseId='33333333-3333-4333-8333-333333333333';
const plan='66666666-6666-4666-8666-666666666666';
const tenant='88888888-8888-4888-8888-888888888888';
const channel='99999999-9999-4999-8999-999999999999';
const organization='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const recipient='5491155555555';
const license='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const inboundOld='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const templateKey='presupuesto_es',templateName='presupuesto_es',body='Hola, te compartimos el presupuesto aprobado.';
const config={graphVersion:'v26.0',phoneNumberId:'1376102838911694',wabaId:'928900479733370',channelId:channel,organizationId:organization};
const env={CRM_WHATSAPP_MANUAL_SEND_ENABLED:'true',CRM_WHATSAPP_MANUAL_SECURITY_APPROVED:'true',BACKEND_RUNTIME_MODE:'production',OUTBOUND_DELIVERY_ENABLED:'true',WHATSAPP_META_GRAPH_VERSION:'v26.0',CRM_WHATSAPP_PHONE_NUMBER_ID:'1376102838911694',CRM_WHATSAPP_WABA_ID:'928900479733370',CRM_WHATSAPP_CHANNEL_ID:channel,CRM_WHATSAPP_ORGANIZATION_ID:organization,CRM_WHATSAPP_ACCESS_TOKEN:'fixture-token',CRM_COMMERCIAL_FOLLOWUP_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false'};
const approved={approved:true,key:templateKey,language:'es',templateName,languageCode:'es',body};
const replyIdFor=requestId=>{const d=createHash('sha256').update(`${caseId.toLowerCase()}:whatsapp:${requestId.toLowerCase()}`).digest('hex');return `${d.slice(0,8)}-${d.slice(8,12)}-4${d.slice(13,16)}-8${d.slice(17,20)}-${d.slice(20,32)}`;};

test('Postgres 108 default factory end-to-end: claim SQL, sender hook, dispatch SQL, provider fake, persisted reply and no repeat send',{timeout:240000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'crm792-t108-'));const port=41000+Math.floor(Math.random()*6000);let running=false;let a,b,realPool;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};a=new pg.Client(cfg);await a.connect();b=new pg.Client(cfg);await b.connect();
  await a.query(`create role anon;create role authenticated;create role service_role;create role postgres superuser;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;create function auth.role() returns text language sql stable as $f$ select current_setting('role',true) $f$;create extension if not exists "uuid-ossp";create extension if not exists pgcrypto;`);
  await a.query(await readFile(new URL('../sql/migrations/rpc_schema_real.sql',import.meta.url),'utf8'));
  await a.query("create sequence public.crm_commercial_team_audit_id_seq;alter table public.crm_commercial_team_audit alter column id set default nextval('public.crm_commercial_team_audit_id_seq');");
  await a.query(`create function public.crm_commercial_team_manage(p_actor uuid,p_superadmin boolean) returns boolean language sql stable set search_path=pg_catalog,public as $$ select coalesce(p_superadmin,false) or exists(select 1 from auth.users where id=p_actor and id='7225442b-defd-42c1-a5a2-b9c1c339fa69'::uuid and lower(email)='sm@padbol.com' and email_confirmed_at is not null) $$;
   create function public.crm_commercial_team_case_allowed(p_actor uuid,p_superadmin boolean,p_assigned uuid) returns boolean language sql stable set search_path=pg_catalog,public as $$ select p_actor is not null and (public.crm_commercial_team_manage(p_actor,p_superadmin) or exists(select 1 from public.crm_commercial_advisors a join auth.users u on u.id=a.user_id where a.user_id=p_actor and a.user_id=p_assigned and a.active and u.email_confirmed_at is not null and lower(u.email)=a.email)) $$;`);
  await a.query(await readFile(new URL('../sql/20261020000000_crm_whatsapp_manual_claim.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/migrations/20261026100000_commercial_visible_conversations.sql',import.meta.url),'utf8'));
  for(const path of ['../supabase/migrations/20261214161721_crm_competition_requests_qa.sql','../supabase/migrations/20261214175938_crm_core_qa_bootstrap.sql','../supabase/migrations/20261214222609_crm_attention_receipts_qa.sql','../sql/candidates/20261221_crm792_team_lifecycle.sql','../sql/candidates/20261221_crm792_manager_coherence.sql','../sql/candidates/20261221_crm792_advisory_locking.sql','../sql/candidates/20261221_crm792_stage4_actions.sql','../sql/candidates/20261221_crm792_stage5_agenda.sql','../sql/candidates/20261221_crm792_stage6_delivery.sql','../sql/candidates/20261221_crm792_stage7_management_type.sql','../sql/candidates/20261221_crm792_stage8_retry.sql','../sql/candidates/20261222_crm792_generic_template_claim.sql'])await a.query(await readFile(new URL(path,import.meta.url),'utf8'));
  await a.query(`insert into auth.users values('${manager}','sm@padbol.com',now());
   insert into crm_contacts(id,nombre,email_normalized,phone_normalized,review_needed) values('${contact}','Cliente','client@example.test','${recipient}',false);
   insert into crm_conversations(id,contact_id,source_channel,source_ref,attempt_id,identity_used,estado,origin,received_at,ticket_number,test_hidden_at) values('${conv}','${contact}','whatsapp','wa-source','wa-attempt','${recipient}','nuevo','whatsapp:1376102838911694',now()-interval '48 hours',100001,null);
   insert into crm_commercial_cases(id,conversation_id,assigned_user_id,status,progress_state) values('${caseId}','${conv}','${manager}','open','nuevo');
   insert into organizaciones(id,nombre) values('${organization}','Padbol QA');
   insert into whatsapp_tenants(id,organization_id,display_name,status) values('${tenant}','${organization}','Padbol QA','active');
   insert into whatsapp_tenant_channels(id,tenant_id,meta_phone_number_id,meta_waba_id,credential_ref,active) values('${channel}','${tenant}','1376102838911694','928900479733370','QA_REF',true);
   insert into crm_commercial_followups(id,case_type,case_id,conversation_id,language,consent_evidence,template_key,started_by,status,recipient_wa_id) values('${plan}','whatsapp','${caseId}','${conv}','es','Cliente autorizó expresamente seguimiento por WhatsApp','${templateKey}','${manager}','active','${recipient}');
   insert into solicitudes_licencia(id,nombre_club,pais,ciudad,nombre_responsable,email,whatsapp,whatsapp_followup_consent,whatsapp_followup_consent_source,whatsapp_followup_consent_version,whatsapp_followup_consent_text,whatsapp_followup_consent_at) values('${license}','Club','Uruguay','Montevideo','Cliente','client@example.test','${recipient}',true,'web_form','whatsapp-followup-v1','Acepto seguimiento por WhatsApp',now()-interval '2 days');
   insert into crm_inbound_events(id,conversation_id,source_channel,source_ref,origin,body,received_at) values('${inboundOld}','${conv}','whatsapp','wa-old','whatsapp:1376102838911694','Hola',now()-interval '25 hours');`);
  realPool=new pg.Pool(cfg);
  let afterClaim=null,providerMode='ok',resolverCalls=0,providerCalls=0;
  const provider=async(url,options)=>{providerCalls++;const sent=JSON.parse(options.body);if(providerMode==='missing')return {ok:true,redirected:false,url,json:async()=>({messages:[]})};if(providerMode==='httpfalse')return {ok:false,redirected:false,url,json:async()=>({messages:[{id:'wamid.should-not'}]})};return {ok:true,redirected:false,url,json:async()=>({messages:[{id:'wamid.e2e'}]})};};
  const wrappedPool={async query(text,params){const result=await realPool.query(text,params);if(/crm_commercial_team_claim_template/.test(text)&&afterClaim){const hook=afterClaim;afterClaim=null;await hook();}return result;},connect(...args){return realPool.connect(...args);}};
  const transport=createCommercialTemplateTransport({pool:wrappedPool,env,fetchImpl:provider,resolveApprovedTemplate:async({language,templateKey:key})=>{resolverCalls++;return language==='es'&&key===templateKey?approved:null;}});
  assert.ok(transport);
  const send=requestId=>transport({user:{id:manager,email:'sm@padbol.com'},superadmin:false,type:'whatsapp',caseId,language:'es',templateKey,requestId,window:{outside24h:true,lastInboundAt:null}});

  const positiveRequest=randomUUID();const positive=await send(positiveRequest);
  assert.equal(positive.status,'sent');assert.equal(positive.acknowledged,true);assert.equal(providerCalls,1);assert.equal(resolverCalls,1);
  const positiveReply=replyIdFor(positiveRequest);
  const persisted=(await a.query('select body,status,provider_message_id from crm_replies where id=$1',[positiveReply])).rows[0];assert.equal(persisted.body,body);assert.equal(persisted.status,'sent');assert.equal(persisted.provider_message_id,'wamid.e2e');
  assert.equal((await a.query('select status from crm_commercial_case_send_attempts where reply_id=$1',[positiveReply])).rows[0].status,'sent');
  const replay=await send(positiveRequest);assert.equal(replay.status,'already_attempted');assert.equal(replay.acknowledged,false);assert.equal(providerCalls,1);assert.equal(resolverCalls,2);

  const revokeRequest=randomUUID();afterClaim=async()=>{await b.query('update whatsapp_tenant_channels set active=false where id=$1',[channel]);};
  const revoked=await send(revokeRequest);assert.equal(revoked.status,'cancelled');assert.equal(providerCalls,1);
  const revokedReply=replyIdFor(revokeRequest);assert.equal((await a.query('select status from crm_replies where id=$1',[revokedReply])).rows[0].status,'cancelled');
  assert.equal((await a.query('select status from crm_commercial_case_send_attempts where reply_id=$1',[revokedReply])).rows[0].status,'cancelled');
  await a.query('update whatsapp_tenant_channels set active=true where id=$1',[channel]);

  const consentRequest=randomUUID();afterClaim=async()=>{await b.query("update crm_commercial_followups set consent_revoked_at=now() where id=$1",[plan]);};
  const consent=await send(consentRequest);assert.equal(consent.status,'cancelled');assert.equal(providerCalls,1);
  await a.query('update crm_commercial_followups set consent_revoked_at=null where id=$1',[plan]);

  const inboundRequest=randomUUID();afterClaim=async()=>{await b.query('update crm_inbound_events set received_at=now() where id=$1',[inboundOld]);};
  const inbound=await send(inboundRequest);assert.equal(inbound.status,'cancelled');assert.equal(providerCalls,1);
  await a.query("update crm_inbound_events set received_at=now()-interval '25 hours' where id=$1",[inboundOld]);

  providerMode='missing';const ackRequest=randomUUID();const ack=await send(ackRequest);assert.equal(ack.status,'uncertain');assert.equal(ack.acknowledged,false);assert.equal(providerCalls,2);
  const ackReply=replyIdFor(ackRequest);assert.equal((await a.query('select status from crm_replies where id=$1',[ackReply])).rows[0].status,'pending');assert.equal((await a.query('select status from crm_commercial_case_send_attempts where reply_id=$1',[ackReply])).rows[0].status,'uncertain');
  const ackReplay=await send(ackRequest);assert.equal(ackReplay.status,'uncertain');assert.equal(ackReplay.acknowledged,false);assert.equal(providerCalls,2);
  await a.query("update crm_replies set status='cancelled' where id=$1",[ackReply]);await a.query("update crm_commercial_case_send_attempts set status='cancelled' where reply_id=$1",[ackReply]);

  providerMode='httpfalse';const httpRequest=randomUUID();const http=await send(httpRequest);assert.equal(http.status,'uncertain');assert.equal(http.acknowledged,false);assert.equal(providerCalls,3);
  const httpReply=replyIdFor(httpRequest);assert.equal((await a.query('select status from crm_commercial_case_send_attempts where reply_id=$1',[httpReply])).rows[0].status,'uncertain');
  const httpReplay=await send(httpRequest);assert.equal(httpReplay.status,'uncertain');assert.equal(providerCalls,3);
  await a.query("update crm_replies set status='cancelled' where id=$1",[httpReply]);await a.query("update crm_commercial_case_send_attempts set status='cancelled' where reply_id=$1",[httpReply]);

  let hookSends=0;
  for(const ok of ['true',1,false,null,undefined,{}]){
   const rid=randomUUID();await a.query('select public.crm_commercial_team_claim_reply($1,$2,false,$3,$4) r',[caseId,manager,rid,body]);
   const sender=createCommercialTeamSender({pool:realPool,revalidate:async()=>({ok}),send:async()=>{hookSends++;return {providerMessageId:'wamid.hook'};}});
   const result=await sender({caseId,actorId:manager,replyId:rid,superadmin:false});
   assert.equal(result.status,'cancelled');assert.equal(hookSends,0);
   const state=(await a.query('select r.status reply_status,s.status attempt_status from crm_replies r join crm_commercial_case_send_attempts s on s.reply_id=r.id where r.id=$1',[rid])).rows[0];
   assert.equal(state.reply_status,'cancelled');assert.equal(state.attempt_status,'cancelled');
  }
 }finally{if(realPool)await realPool.end().catch(()=>{});if(a)await a.end().catch(()=>{});if(b)await b.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
