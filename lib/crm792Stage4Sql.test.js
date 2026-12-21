import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69',advisorA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',advisorB='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',conv1='11111111-1111-4111-8111-111111111111',case1='22222222-2222-4222-8222-222222222222',conv2='33333333-3333-4333-8333-333333333333',conv3='44444444-4444-4444-8444-444444444444',conv4='55555555-5555-4555-8555-555555555555';
test('Postgres stage4 locks assignment, rejects human hide, preserves history and validates analysis DTO',{timeout:120000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'crm792-stage4-'));const port=30000+Math.floor(Math.random()*20000);let running=false,a,b;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};a=new pg.Client(cfg);b=new pg.Client(cfg);await a.connect();await b.connect();
  await a.query(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create table crm_conversations(id uuid primary key,contact_id uuid not null,source_channel text not null,origin text not null,estado text not null default 'nuevo',derivado boolean not null default false,operador text,qualification_data jsonb not null default '{}'::jsonb);create table crm_activities(id uuid primary key default gen_random_uuid(),contact_id uuid not null,conversation_id uuid not null,activity_type text not null,summary text not null,outcome text,next_step text,author text not null,created_at timestamptz not null default now());create table crm_commercial_cases(id uuid primary key,conversation_id uuid not null references crm_conversations(id),assigned_user_id uuid not null,status text not null default 'open');create table crm_commercial_form_cases(conversation_id uuid primary key references crm_conversations(id),assigned_user_id uuid not null);create table crm_commercial_team_audit(id bigint generated always as identity primary key,actor_id uuid not null,action text not null,subject_id uuid not null,details jsonb not null default '{}'::jsonb,created_at timestamptz not null default now());create table crm_inbound_events(id uuid primary key default gen_random_uuid(),conversation_id uuid not null);create function crm_commercial_team_case_allowed(uuid,boolean,uuid) returns boolean language sql as $$ select $2 or $1=$3 $$;create function crm_commercial_form_is_allowed(uuid) returns boolean language sql as $$ select true $$;insert into auth.users values('${manager}','sm@padbol.com',now()),('${advisorA}','a@example.com',now()),('${advisorB}','b@example.com',now());insert into crm_conversations(id,contact_id,source_channel,origin) values('${conv1}','aaaaaaaa-0000-4000-8000-000000000001','whatsapp','whatsapp:1376102838911694'),('${conv2}','aaaaaaaa-0000-4000-8000-000000000002','email','web_form:solicitud_licencia'),('${conv3}','aaaaaaaa-0000-4000-8000-000000000003','email','web_form:solicitud_licencia'),('${conv4}','aaaaaaaa-0000-4000-8000-000000000004','email','web_form:solicitud_licencia');insert into crm_commercial_cases(id,conversation_id,assigned_user_id) values('${case1}','${conv1}','${advisorA}');insert into crm_commercial_form_cases values('${conv2}','${advisorA}'),('${conv3}','${advisorA}'),('${conv4}','${advisorA}');insert into crm_activities(contact_id,conversation_id,activity_type,summary,author) values('aaaaaaaa-0000-4000-8000-000000000002','${conv2}','note','Historial previo','${advisorA}');`);
  await a.query(await readFile(new URL('../sql/20261022170000_crm_test_visibility.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_stage4_actions.sql',import.meta.url),'utf8'));
  // Two connections: B holds conversation lock and reassigns; advisor A must wait and then be denied.
  await a.query('begin');await b.query('begin');await a.query('select id from crm_conversations where id=$1 for update',[conv1]);await a.query('update crm_commercial_cases set assigned_user_id=$1 where id=$2',[advisorB,case1]);
  let settled=false;const refer=b.query("select crm_commercial_team_refer($1,false,'whatsapp',$2,'Ventas','Consulta comercial','Nota') r",[advisorA,case1]).finally(()=>{settled=true;});
  await new Promise(r=>setTimeout(r,80));assert.equal(settled,false,'refer must wait for the conversation lock');
  await a.query('commit');await assert.rejects(refer,/case unavailable/);
  assert.equal((await a.query("select count(*) n from crm_commercial_team_audit where action='case_referred'")).rows[0].n,'0');
  // Human hide denied; persisted test mark required, CAS checked, history preserved.
  await assert.rejects(a.query("select crm_commercial_team_hide_test($1,true,'form',$2,true,0)",[manager,conv2]),/not a test conversation/);
  assert.equal((await a.query("select count(*) n from crm_commercial_team_audit where action='hide' or action='restore'")).rows[0].n,'0');
  await a.query("update crm_conversations set qualification_data='{\"is_test\":true}'::jsonb where id=$1",[conv2]);
  const v=(await a.query('select test_visibility_version v from crm_conversations where id=$1',[conv2])).rows[0].v;await assert.rejects(a.query("select crm_commercial_team_hide_test($1,true,'form',$2,true,$3)",[manager,conv2,v+1]),/visibility conflict/);
  await assert.rejects(a.query("select crm_commercial_team_hide_test($1,false,'form',$2,true,0)",[advisorB,conv2]),/case unavailable/);
  const hidden=await a.query("select crm_commercial_team_hide_test($1,true,'form',$2,true,$3) r",[manager,conv2,v]);assert.equal(hidden.rows[0].r.changed,true);assert.ok(hidden.rows[0].r.testHiddenAt);
  assert.equal((await a.query('select count(*) n from crm_activities where conversation_id=$1',[conv2])).rows[0].n,'1');
  // Analysis request validates the real DTO; pending is idempotent and requires a request ID.
  const pending=await a.query("select crm_commercial_team_request_analysis($1,true,$2,'66666666-6666-4666-8666-666666666666') r",[manager,conv3]);assert.equal(pending.rows[0].r.status,'pending');
  const pendingAgain=await a.query("select crm_commercial_team_request_analysis($1,true,$2,'66666666-6666-4666-8666-666666666666') r",[manager,conv3]);assert.equal(pendingAgain.rows[0].r.status,'pending');
  await assert.rejects(a.query("select crm_commercial_team_request_analysis($1,true,$2,'77777777-7777-4777-8777-777777777777')",[manager,conv3]),/analysis request conflict/);
  await a.query("update crm_conversations set qualification_data=jsonb_build_object('lead_analysis',jsonb_build_object('score',120,'priority','A','verdict','Válido')) where id=$1",[conv4]);
  const invalid=await a.query("select crm_commercial_team_request_analysis($1,true,$2,'88888888-8888-4888-8888-888888888888') r",[manager,conv4]);assert.equal(invalid.rows[0].r.status,'pending');
  await a.query("update crm_conversations set qualification_data=jsonb_build_object('lead_analysis',jsonb_build_object('score',77,'priority','B','verdict','Válido')) where id=$1",[conv4]);
  const ready=await a.query("select crm_commercial_team_request_analysis($1,true,$2,'99999999-9999-4999-8999-999999999999') r",[manager,conv4]);assert.equal(ready.rows[0].r.status,'ready');assert.equal(ready.rows[0].r.analysis.priority,'B');
 }finally{if(a)await a.end().catch(()=>{});if(b)await b.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
