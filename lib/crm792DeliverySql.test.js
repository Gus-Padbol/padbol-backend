import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69',caseId='cccccccc-cccc-4ccc-8ccc-cccccccccccc',conv='dddddddd-dddd-4ddd-8ddd-dddddddddddd',form='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',reply='ffffffff-ffff-4fff-8fff-ffffffffffff';
test('Postgres delivery status maps WhatsApp failure reason and email receipt states',{timeout:90000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'crm792-delivery-'));const port=30000+Math.floor(Math.random()*20000);let running=false,a;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  a=new pg.Client({host:dir,port,user:userInfo().username,database:'postgres'});await a.connect();
  await a.query(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create table crm_conversations(id uuid primary key,test_hidden_at timestamptz);create table crm_commercial_cases(id uuid primary key,conversation_id uuid not null references crm_conversations(id),assigned_user_id uuid not null,status text not null default 'open');create table crm_commercial_form_cases(conversation_id uuid primary key references crm_conversations(id),assigned_user_id uuid not null);create table crm_replies(id uuid primary key default gen_random_uuid(),conversation_id uuid not null references crm_conversations(id),body text not null,status text not null default 'sent',created_at timestamptz not null default now());create table crm_email_provider_receipts(reply_id uuid primary key references crm_replies(id),provider_message_id text,rfc_message_id text,sent_at timestamptz,delivered_at timestamptz,bounced_at timestamptz,failed_at timestamptz,complained_at timestamptz,created_at timestamptz default now());create function crm_commercial_team_case_allowed(uuid,boolean,uuid) returns boolean language sql as $$ select true $$;create function crm_commercial_form_is_allowed(uuid) returns boolean language sql as $$ select true $$;create function crm_whatsapp_delivery_summary(uuid) returns jsonb language sql as $$ select '[{"replyId":"ffffffff-ffff-4fff-8fff-ffffffffffff","deliveryStatus":"failed","deliveryErrorCode":131047}]'::jsonb $$;insert into crm_conversations values('${conv}'),('${form}');insert into crm_commercial_cases values('${caseId}','${conv}','${manager}');insert into crm_commercial_form_cases values('${form}','${manager}');insert into crm_replies(id,conversation_id,body) values('${reply}','${form}','Hola');insert into crm_email_provider_receipts(reply_id,provider_message_id,rfc_message_id,failed_at) values('${reply}','p','r',now());`);
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_stage6_delivery.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_stage8_retry.sql',import.meta.url),'utf8'));
  const wa=await a.query("select crm_commercial_team_delivery_status($1,true,'whatsapp',$2) r",[manager,caseId]);assert.equal(wa.rows[0].r.replies[0].deliveryStatus,'failed');
  const em=await a.query("select crm_commercial_team_delivery_status($1,true,'form',$2) r",[manager,form]);assert.equal(em.rows[0].r.replies[0].deliveryStatus,'failed');assert.equal(em.rows[0].r.replies[0].deliveryErrorCode,'failed');
  const req='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',retry='99999999-9999-4999-8999-999999999999';const first=await a.query("select crm_commercial_team_retry_begin($1,true,'form',$2,$3,$4,$5) r",[manager,form,reply,req,retry]);assert.equal(first.rows[0].r.created,true);assert.equal(first.rows[0].r.body,'Hola');
  const again=await a.query("select crm_commercial_team_retry_begin($1,true,'form',$2,$3,$4,$5) r",[manager,form,reply,req,retry]);assert.equal(again.rows[0].r.created,false);
  await assert.rejects(a.query("select crm_commercial_team_retry_begin($1,true,'form',$2,$3,$4,$5)",['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',form,reply,req,retry]),/retry request conflict/);
 }finally{if(a)await a.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
