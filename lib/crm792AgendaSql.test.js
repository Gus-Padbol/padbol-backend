import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69',caseId='cccccccc-cccc-4ccc-8ccc-cccccccccccc',conv='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
test('Postgres agenda complete/reschedule persists audit snapshot and schedule readback',{timeout:90000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'crm792-agenda-'));const port=30000+Math.floor(Math.random()*20000);let running=false,a;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  a=new pg.Client({host:dir,port,user:userInfo().username,database:'postgres'});await a.connect();
  await a.query(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create table crm_commercial_team_audit(id bigint generated always as identity primary key,actor_id uuid not null,action text not null,subject_id uuid not null,details jsonb not null default '{}'::jsonb,created_at timestamptz not null default now());create table crm_conversations(id uuid primary key,test_hidden_at timestamptz);create table crm_commercial_cases(id uuid primary key,conversation_id uuid not null references crm_conversations(id),assigned_user_id uuid not null,status text not null default 'open',next_contact_at timestamptz,commercial_next_step text,reminder_hours integer[] not null default array[24,8],closure_outcome text,progress_state text not null default 'nuevo');create table crm_commercial_form_cases(conversation_id uuid primary key references crm_conversations(id),assigned_user_id uuid not null,next_contact_at timestamptz,commercial_next_step text,reminder_hours integer[] not null default array[24,8],closure_outcome text,progress_state text not null default 'nuevo');create function crm_commercial_team_case_allowed(uuid,boolean,uuid) returns boolean language sql as $$ select true $$;create function crm_commercial_form_is_allowed(uuid) returns boolean language sql as $$ select true $$;insert into auth.users values('${manager}','sm@padbol.com',now());insert into crm_conversations values('${conv}',null);insert into crm_commercial_form_cases(conversation_id,assigned_user_id,next_contact_at,commercial_next_step) values('${conv}','${manager}','2026-12-20T12:00:00Z','Llamar');insert into crm_commercial_cases(id,conversation_id,assigned_user_id,next_contact_at,commercial_next_step) values('${caseId}','${conv}','${manager}','2026-12-20T12:00:00Z','Llamar');`);
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_stage5_agenda.sql',import.meta.url),'utf8'));
  const done=await a.query('select crm_commercial_team_agenda_complete($1,false,$2,$3,$4,$5) r',[manager,'form',conv,null,[24,8]]);assert.equal(done.rows[0].r.completedAt!=null,true);assert.equal(done.rows[0].r.nextContactAt,null);
  const audit=await a.query("select count(*) n from crm_commercial_team_audit where action='agenda_completed'");assert.equal(audit.rows[0].n,'1');
  const sched=await a.query('select next_contact_at from crm_commercial_form_cases where conversation_id=$1',[conv]);assert.equal(sched.rows[0].next_contact_at,null);
  const next='2099-01-01T12:00:00Z';const res=await a.query('select crm_commercial_team_agenda_reschedule($1,false,$2,$3,$4,$5) r',[manager,'form',conv,next,[12]]);assert.equal(res.rows[0].r.nextContactAt.startsWith('2099-01-01'),true);
  const sched2=await a.query('select next_contact_at,reminder_hours from crm_commercial_form_cases where conversation_id=$1',[conv]);assert.equal(sched2.rows[0].next_contact_at.toISOString(),'2099-01-01T12:00:00.000Z');assert.deepEqual(sched2.rows[0].reminder_hours,[12]);
  const list=await a.query('select crm_commercial_team_agenda_completed_list($1,false) r',[manager]);assert.equal(Array.isArray(list.rows[0].r),true);assert.equal(list.rows[0].r.length,1);
  await assert.rejects(a.query('select crm_commercial_team_agenda_reschedule($1,false,$2,$3,$4,$5)',[manager,'form',conv,'2000-01-01T00:00:00Z',[12]]),/invalid schedule/);
 }finally{if(a)await a.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
