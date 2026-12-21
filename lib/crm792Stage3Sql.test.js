import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69',qa1='d29ec7e5-f01e-4594-aa30-371ad3194851',A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',C='cccccccc-cccc-4ccc-8ccc-cccccccccccc',D='dddddddd-dddd-4ddd-8ddd-dddddddddddd',conv='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',caseId='ffffffff-ffff-4fff-8fff-ffffffffffff';
test('Postgres stage3 serialize assign/disable, reject disabled destination and pending-send rollback',{timeout:120000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'crm792-stage3-'));const port=30000+Math.floor(Math.random()*20000);let running=false,a,b;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};a=new pg.Client(cfg);b=new pg.Client(cfg);await a.connect();await b.connect();
  await a.query(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create table crm_commercial_advisors(user_id uuid primary key references auth.users(id),email text unique,active boolean not null default true);create table crm_commercial_team_audit(id bigint generated always as identity primary key,actor_id uuid not null,action text not null,subject_id uuid not null,details jsonb not null default '{}'::jsonb,created_at timestamptz not null default now());create table crm_conversations(id uuid primary key,source_channel text not null,origin text not null,test_hidden_at timestamptz,estado text not null default 'nuevo');create table crm_commercial_cases(id uuid primary key,conversation_id uuid not null references crm_conversations(id),assigned_user_id uuid not null,status text not null default 'open',assignment_version bigint not null default 0,next_contact_at timestamptz,commercial_next_step text,reminder_hours integer[] not null default array[24,8],closure_outcome text,progress_state text not null default 'nuevo');create table crm_commercial_form_cases(conversation_id uuid primary key references crm_conversations(id),assigned_user_id uuid not null,assignment_version bigint not null default 0,next_contact_at timestamptz,commercial_next_step text,reminder_hours integer[] not null default array[24,8],closure_outcome text,progress_state text not null default 'nuevo');create table crm_commercial_case_send_attempts(case_id uuid,reply_id uuid,status text);create table crm_replies(conversation_id uuid,status text);create function crm_commercial_team_manage(uuid,boolean) returns boolean language sql stable as $$ select coalesce($2,false) or $1 in ('${manager}'::uuid,'${qa1}'::uuid) $$;create function crm_commercial_team_case_allowed(uuid,boolean,uuid) returns boolean language sql stable as $$ select $2 or $1=$3 $$;create function crm_commercial_form_is_allowed(uuid) returns boolean language sql stable as $$ select true $$;insert into auth.users values('${manager}','sm@padbol.com',now()),('${qa1}','qa1@example.invalid',now()),('${A}','a@example.com',now()),('${B}','b@example.com',now()),('${C}','c@example.com',now()),('${D}','d@example.com',now());insert into crm_commercial_advisors(user_id,email,active) values('${A}','a@example.com',true),('${B}','b@example.com',true),('${C}','c@example.com',false),('${D}','d@example.com',true);insert into crm_conversations values('${conv}','whatsapp','whatsapp:1376102838911694',null,'nuevo');insert into crm_commercial_cases(id,conversation_id,assigned_user_id,assignment_version) values('${caseId}','${conv}','${A}',0);`);
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_team_lifecycle.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_advisory_locking.sql',import.meta.url),'utf8'));
  // B holds the assignment/advisor locks in an open disable+reassign transaction; A's assign to the old advisor must wait.
  await a.query('begin');const start=await a.query("select crm_commercial_advisor_disable_reassign($1,true,$2,$3) r",[manager,A,B]);assert.equal(start.rows[0].r.active,false);
  let settled=false;const assign=b.query("select crm_commercial_case_assign($1,true,$2,$3,0) r",[manager,caseId,A]).finally(()=>{settled=true;});
  await new Promise(r=>setTimeout(r,80));assert.equal(settled,false,'assignment must wait for the advisory lock');
  await a.query('commit');await assert.rejects(assign,/advisor unavailable/);
  const after=await a.query('select assigned_user_id from crm_commercial_cases where id=$1',[caseId]);assert.equal(after.rows[0].assigned_user_id,B);
  const audits=await a.query("select action,count(*)::int n from crm_commercial_team_audit where action in ('advisor_cases_reassigned','advisor_disabled','case_assigned') group by action order by action");assert.deepEqual(audits.rows,[{action:'advisor_cases_reassigned',n:1},{action:'advisor_disabled',n:1}]);
  // Disabled destination fails closed with no additional audit.
  await assert.rejects(a.query('select crm_commercial_advisor_disable_reassign($1,true,$2,$3)',[manager,B,C]),/advisor unavailable/);
  assert.equal((await a.query('select active from crm_commercial_advisors where user_id=$1',[B])).rows[0].active,true);
  // Pending send rolls back the whole disable/reassignment and writes no audit.
  await a.query("insert into crm_commercial_case_send_attempts(case_id,reply_id,status) values($1,gen_random_uuid(),'reserved')",[caseId]);
  const before=(await a.query('select count(*)::int n from crm_commercial_team_audit')).rows[0].n;
  await assert.rejects(a.query('select crm_commercial_advisor_disable_reassign($1,true,$2,$3)',[manager,B,D]),/pending send/);
  assert.equal((await a.query('select active from crm_commercial_advisors where user_id=$1',[B])).rows[0].active,true);
  assert.equal((await a.query('select assigned_user_id from crm_commercial_cases where id=$1',[caseId])).rows[0].assigned_user_id,B);
  assert.equal((await a.query('select count(*)::int n from crm_commercial_team_audit')).rows[0].n,before);
 }finally{if(a)await a.end().catch(()=>{});if(b)await b.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
