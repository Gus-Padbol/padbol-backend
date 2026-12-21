import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createHash} from 'node:crypto';
import {createQaAttentionStore,normalizeAttention} from './crmQaAttention.js';
const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69',conv='11111111-1111-4111-8111-111111111111',contact='22222222-2222-4222-8222-222222222222',op='33333333-3333-4333-8333-333333333333';
test('real base + stages3-8 chain supports 8→9 complete and createQaAttentionStore receipt/readback',{timeout:180000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'crm792-full-chain-'));const port=37000+Math.floor(Math.random()*10000);let running=false;let client;let pool;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};client=new pg.Client(cfg);await client.connect();
  await client.query(`create role anon;create role authenticated;create role service_role;create role postgres superuser;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;create function auth.role() returns text language sql stable as $f$ select current_setting('role',true) $f$;create extension if not exists "uuid-ossp";create extension if not exists pgcrypto;`);
  await client.query(await readFile(new URL('../sql/migrations/rpc_schema_real.sql',import.meta.url),'utf8'));
  await client.query("create sequence public.crm_commercial_team_audit_id_seq;alter table public.crm_commercial_team_audit alter column id set default nextval('public.crm_commercial_team_audit_id_seq');");
  for(const path of ['../supabase/migrations/20261214161721_crm_competition_requests_qa.sql','../supabase/migrations/20261214175938_crm_core_qa_bootstrap.sql','../supabase/migrations/20261214222609_crm_attention_receipts_qa.sql','../sql/candidates/20261221_crm792_team_lifecycle.sql','../sql/candidates/20261221_crm792_manager_coherence.sql','../sql/candidates/20261221_crm792_advisory_locking.sql','../sql/candidates/20261221_crm792_stage4_actions.sql','../sql/candidates/20261221_crm792_stage5_agenda.sql','../sql/candidates/20261221_crm792_stage6_delivery.sql','../sql/candidates/20261221_crm792_stage7_management_type.sql','../sql/candidates/20261221_crm792_stage8_retry.sql'])await client.query(await readFile(new URL(path,import.meta.url),'utf8'));
  assert.equal((await client.query("select count(*)::int n from pg_proc where proname='crm_commercial_team_call_complete'")).rows[0].n,1);
  assert.equal((await client.query("select to_regclass('public.crm_qa_attention_receipts') is not null ready")).rows[0].ready,true);
  await client.query(`insert into auth.users values('${manager}','sm@padbol.com',now());insert into crm_contacts(id,nombre,email_normalized) values('${contact}','Cliente QA','qa@example.invalid');insert into crm_conversations(id,contact_id,source_channel,source_ref,attempt_id,origin,qualification_data,received_at,ticket_number) values('${conv}','${contact}','email','qa-source','qa-attempt','web_form:solicitud_licencia','{"routing":{"workflow":"commercial_lead"},"form_submission":{"fields":{"workflow":"commercial_lead"}}}'::jsonb,now(),100001);insert into crm_commercial_form_cases(conversation_id,assigned_user_id,progress_state) values('${conv}','${manager}','nuevo');`);
  pool=new pg.Pool(cfg);const store=createQaAttentionStore(pool);
  const ctx={actorId:manager,superadmin:false,channel:'form',caseId:conv};
  const nextContactAt=new Date(Date.now()+86400000).toISOString();
  const baseInput={expectedVersion:0,state:'en_atencion',nextStep:'Contactar mañana',discussed:'Resumen válido',situation:'Texto humano sin prefijo',distinguishing:'Detalle válido',nextContactAt,reminderHours:[24,8]};
  const input={...baseInput,managementType:'Videollamada'};
  const result=await store.record(ctx,op,input);
  assert.equal(result.outcome,'committed');assert.equal(result.managementType,'Videollamada');
  const beforeReplay=(await client.query("select (select count(*) from crm_commercial_team_calls where conversation_id=$1)::int calls,(select count(*) from crm_commercial_team_audit where subject_id=$1 or subject_id=$2)::int audits",[conv,op])).rows[0];
  const replay=await store.record(ctx,op,input);
  assert.deepEqual(replay,result);
  const afterReplay=(await client.query("select (select count(*) from crm_commercial_team_calls where conversation_id=$1)::int calls,(select count(*) from crm_commercial_team_audit where subject_id=$1 or subject_id=$2)::int audits",[conv,op])).rows[0];assert.deepEqual(afterReplay,beforeReplay);
  const row=(await client.query('select result from public.crm_qa_attention_receipts where actor_id=$1 and case_id=$2 and operation_id=$3',[manager,conv,op])).rows[0];assert.equal(row.result.managementType,'Videollamada');
  const call=(await client.query('select situation,management_type,completed_by from public.crm_commercial_team_calls where conversation_id=$1 and status=$2',[conv,'completed'])).rows[0];assert.equal(call.situation,'Texto humano sin prefijo');assert.equal(call.management_type,'Videollamada');assert.equal(call.completed_by,manager);
  // Existing legacy receipt without managementType: exact legacy hash recovers; type/field changes conflict without new writes.
  const opLegacy='44444444-4444-4444-8444-444444444444';const legacyPayload=normalizeAttention(baseInput);const {managementType:_ignored,...legacy}=legacyPayload;const legacyHash=createHash('sha256').update(JSON.stringify(legacy)).digest('hex');const legacyResult={operationId:opLegacy,outcome:'committed',legacy:true};
  await client.query('insert into public.crm_qa_attention_receipts(actor_id,case_type,case_id,operation_id,request_hash,outcome,result) values($1,$2,$3,$4,$5,$6,$7::jsonb)',[manager,'form',conv,opLegacy,legacyHash,'committed',JSON.stringify(legacyResult)]);
  const beforeLegacy=(await client.query("select (select count(*) from crm_commercial_team_calls where conversation_id=$1)::int calls,(select count(*) from crm_commercial_team_audit where subject_id=$1 or subject_id=$2)::int audits",[conv,opLegacy])).rows[0];
  const recovered=await store.record(ctx,opLegacy,baseInput);assert.deepEqual(recovered,legacyResult);
  const afterLegacy=(await client.query("select (select count(*) from crm_commercial_team_calls where conversation_id=$1)::int calls,(select count(*) from crm_commercial_team_audit where subject_id=$1 or subject_id=$2)::int audits",[conv,opLegacy])).rows[0];assert.deepEqual(afterLegacy,beforeLegacy);
  const receiptAfter=(await client.query('select request_hash,result from public.crm_qa_attention_receipts where actor_id=$1 and case_id=$2 and operation_id=$3',[manager,conv,opLegacy])).rows[0];assert.equal(receiptAfter.request_hash,legacyHash);assert.deepEqual(receiptAfter.result,legacyResult);
  await assert.rejects(store.record(ctx,opLegacy,{...baseInput,managementType:'Llamada'}),{status:409,code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(store.record(ctx,opLegacy,{...baseInput,nextStep:'Otro paso'}),{status:409,code:'IDEMPOTENCY_CONFLICT'});
  const afterConflict=(await client.query("select (select count(*) from crm_commercial_team_calls where conversation_id=$1)::int calls,(select count(*) from crm_commercial_team_audit where subject_id=$1 or subject_id=$2)::int audits",[conv,opLegacy])).rows[0];assert.deepEqual(afterConflict,beforeLegacy);
  // legacy 8-arg caller still resolves to the single 9-arg function (default null)
  const opened=await client.query("select crm_commercial_team_call_open($1,true,'form',$2) r",[manager,conv]);const callId=opened.rows[0].r.id;
  const legacyCall=await client.query("select crm_commercial_team_call_complete($1,true,'form',$2,$3,'Legacy','Discutido','Detalle') r",[manager,conv,callId]);assert.equal(legacyCall.rows[0].r.managementType,null);
 }finally{if(pool)await pool.end().catch(()=>{});if(client)await client.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
