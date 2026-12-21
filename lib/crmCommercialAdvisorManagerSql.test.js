import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
const owner='8beebdbe-e1d7-4607-9bb0-9a7d64701408',manager='7225442b-defd-42c1-a5a2-b9c1c339fa69',qa1='d29ec7e5-f01e-4594-aa30-371ad3194851',advisor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',fresh='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',fresh2='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
test('Postgres manager/QA1 approval policy preserves QA1, owner and denies wrong identity/role',{timeout:90000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'advisor-manager-'));const port=30000+Math.floor(Math.random()*20000);let running=false,a;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  a=new pg.Client({host:dir,port,user:userInfo().username,database:'postgres'});await a.connect();
  // Narrow QA-only manager allowlist (exact applied QA evidence) plus base owner/advisor schema.
  await a.query(`create role postgres superuser;create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create table user_roles(user_id uuid,email text,role text);create table crm_commercial_advisors(user_id uuid primary key references auth.users(id),email text unique,active boolean default true);create table crm_commercial_team_audit(id bigint generated always as identity,actor_id uuid,action text,subject_id uuid,details jsonb);insert into auth.users values('${owner}','padbolinternacional@gmail.com',now()),('${manager}','sm@padbol.com',now()),('${qa1}','qa1@example.invalid',now()),('${advisor}','claire@example.com',now()),('${fresh}','fresh@example.com',now()),('${fresh2}','qa-fresh@example.com',now()),('dddddddd-dddd-4ddd-8ddd-dddddddddddd','third@example.com',now());insert into user_roles values('${owner}','padbolinternacional@gmail.com','super_admin');create function crm_commercial_team_manage(p_actor uuid,p_superadmin boolean) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$ select coalesce(p_superadmin,false) or exists(select 1 from auth.users where id=p_actor and ((id='${manager}'::uuid and lower(email)='sm@padbol.com') or id='${qa1}'::uuid) and email_confirmed_at is not null) $$;`);
  await a.query(await readFile(new URL('../sql/migrations/20261025223000_commercial_advisor_approval.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/migrations/20261026050000_commercial_advisor_owner_enrollment.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_manager_coherence.sql',import.meta.url),'utf8'));
  assert.equal((await a.query('select crm_commercial_team_manage($1,false) r',[qa1])).rows[0].r,true,'QA1 allowlist preserved');
  assert.equal((await a.query('select crm_commercial_team_manage($1,false) r',[advisor])).rows[0].r,false);
  // Manager and QA1 enable through the existing add/request contract.
  const mgr=await a.query('select crm_commercial_advisor_add($1,false,$2) r',[manager,'fresh@example.com']);assert.equal(mgr.rows[0].r.status,'approved');assert.equal(mgr.rows[0].r.advisorId,fresh);
  const qa=await a.query('select crm_commercial_advisor_add($1,false,$2) r',[qa1,'qa-fresh@example.com']);assert.equal(qa.rows[0].r.status,'approved');assert.equal(qa.rows[0].r.advisorId,fresh2);
  // Owner remains valid; wrong actor/wrong identity and unconfirmed identity remain denied.
  const req=await a.query("select crm_commercial_advisor_request($1,false,'third@example.com','Third','UK','terms') r",[manager]);assert.equal(req.rows[0].r.status,'approved');
  await assert.rejects(a.query('select crm_commercial_advisor_add($1,false,$2)',[advisor,'blocked@example.com']),/not authorized/);
  await assert.rejects(a.query('select crm_commercial_advisor_request_decide($1,false,$2,\'approved\',\'\')',[owner,req.rows[0].r.id]),/not authorized/);
  await assert.rejects(a.query('select crm_commercial_advisor_request_decide($1,false,$2,\'approved\',\'\')',[advisor,req.rows[0].r.id]),/not authorized/);
  await a.query('set role authenticated');
  await assert.rejects(a.query('select crm_commercial_advisor_add($1,true,$2)',[owner,'new@example.com']),/permission denied/);
  await assert.rejects(a.query('select * from crm_commercial_advisor_requests'),/permission denied/);
  await a.query('reset role');
 }finally{if(a)await a.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
