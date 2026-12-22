import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';
import {commercialMetadataMap} from './crmCommercialMetadata.js';

const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69';
const owner='8beebdbe-e1d7-4607-9bb0-9a7d64701408';
const confirmed='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const reactivate='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const pendingUser='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const conv='11111111-1111-4111-8111-111111111111';
const formCase=conv;

async function tempPostgres(label){
 const dir=await mkdtemp(join(tmpdir(),label));const port=43000+Math.floor(Math.random()*6000);let running=false;let a,b;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};a=new pg.Client(cfg);b=new pg.Client(cfg);await a.connect();await b.connect();
  return {dir,cfg,a,b,async close(){if(a)await a.end().catch(()=>{});if(b)await b.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}};
 }catch(error){if(a)await a.end().catch(()=>{});if(b)await b.end().catch(()=>{});if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});throw error;}
}
function pgRpc(a,over={}){
 const calls=[];
 const db={async rpc(name,args){calls.push({name,args});
  const q=async(sql,values)=>(await a.query(sql,values)).rows[0].r;
  if(name==='crm_commercial_team_role')return {data:await q('select public.crm_commercial_team_role($1,$2) r',[args.p_actor,args.p_superadmin])};
  if(name==='crm_commercial_team_advisors_list')return {data:await q('select public.crm_commercial_team_advisors_list($1,$2) r',[args.p_actor,args.p_superadmin])};
  if(name==='crm_commercial_advisor_request')return {data:await q('select public.crm_commercial_advisor_request($1,$2,$3,$4,$5,$6) r',[args.p_actor,args.p_superadmin,args.p_email,args.p_name,args.p_territory,args.p_agreed_conditions])};
  if(name==='crm_commercial_advisor_add')return {data:await q('select public.crm_commercial_advisor_add($1,$2,$3) r',[args.p_actor,args.p_superadmin,args.p_email])};
  if(name==='crm_commercial_advisor_request_decide')return {data:await q('select public.crm_commercial_advisor_request_decide($1,$2,$3,$4,$5) r',[args.p_actor,args.p_superadmin,args.p_request,args.p_decision,args.p_note??''] )};
  return {data:[]};
 }};
 return {db,calls};
}
test('Postgres 112 advisor API uses the real 6-arg coherence request, decides/readbacks confirmed accounts and never activates pending',{timeout:120000},async()=>{
 const g=await tempPostgres('crm792-b112-advisor-');
 try{
  const {a}=g;
  await a.query(`create role postgres superuser;create role anon;create role authenticated;create role service_role;create schema auth;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
   create table user_roles(user_id uuid,email text,role text);
   create table crm_commercial_advisors(user_id uuid primary key references auth.users(id),email text unique,active boolean default true);
   create table crm_commercial_team_audit(id bigint generated always as identity,actor_id uuid,action text,subject_id uuid,details jsonb);
   insert into auth.users values('${manager}','sm@padbol.com',now()),('${owner}','padbolinternacional@gmail.com',now()),('${confirmed}','confirmed@example.com',now()),('${reactivate}','reactivate@example.com',now()),('${pendingUser}','pending@example.com',null);
   insert into user_roles values('${owner}','padbolinternacional@gmail.com','super_admin');`);
  await a.query(await readFile(new URL('../sql/migrations/20261025223000_commercial_advisor_approval.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/migrations/20261026050000_commercial_advisor_owner_enrollment.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_manager_coherence.sql',import.meta.url),'utf8'));
  await a.query(`create function public.crm_commercial_team_manage(p_actor uuid,p_superadmin boolean) returns boolean language sql stable set search_path=pg_catalog,public as $$ select coalesce(p_superadmin,false) or exists(select 1 from auth.users where id=p_actor and lower(email) in ('sm@padbol.com','padbolinternacional@gmail.com') and email_confirmed_at is not null) $$;
   create function public.crm_commercial_team_role(p_actor uuid,p_superadmin boolean) returns text language sql stable set search_path=pg_catalog,public as $$ select case when p_actor is null then 'none' when public.crm_commercial_team_manage(p_actor,p_superadmin) then 'manager' else 'none' end $$;
   create function public.crm_commercial_team_advisors_list(p_actor uuid,p_superadmin boolean) returns jsonb language sql stable set search_path=pg_catalog,public as $$ select coalesce((select jsonb_agg(jsonb_build_object('id',x.user_id,'name',x.name,'email',x.email,'active',x.active,'status',x.status,'role',x.role) order by x.email) from (select a.user_id,a.email as name,a.email,a.active,case when a.active then 'active' else 'inactive' end as status,'advisor' as role from public.crm_commercial_advisors a) x),'[]'::jsonb) $$;`);
  // Existing inactive advisor for reactivation.
  await a.query("insert into crm_commercial_advisors(user_id,email,active) values($1,'reactivate@example.com',false)",[reactivate]);
  const {db,calls}=pgRpc(a);const api=createCommercialTeamApi({db,sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async()=>false});
  const admin={id:manager,email:'sm@padbol.com'};
  const added=await api.addAdvisor(admin,'confirmed@example.com','Confirmada','Sur','Acuerdo');
  assert.equal(added.status,'approved');assert.equal(added.advisor.id,confirmed);assert.equal(added.advisor.active,true);assert.equal(added.advisor.email,'confirmed@example.com');
  assert.equal((await a.query('select active from crm_commercial_advisors where user_id=$1',[confirmed])).rows[0].active,true);
  const enabled=await api.enableAdvisor(admin,reactivate);
  assert.equal(enabled.active,true);assert.equal(enabled.changed,true);assert.equal(enabled.advisor.id,reactivate);assert.equal(enabled.advisor.email,'reactivate@example.com');
  assert.equal((await a.query('select active from crm_commercial_advisors where user_id=$1',[reactivate])).rows[0].active,true);
  assert.ok(calls.some(c=>c.name==='crm_commercial_advisor_request'));assert.equal(calls.some(c=>c.name==='crm_commercial_advisor_add'),false);
  const waiting=await api.addAdvisor(admin,'pending@example.com','Pendiente','Sur','Pendiente');
  assert.equal(waiting.status,'pending_verification');assert.equal(waiting.advisor,undefined);
  assert.equal((await a.query('select count(*)::int n from crm_commercial_advisors where email=$1',['pending@example.com'])).rows[0].n,0);
 }finally{await g.close();}
});
test('Postgres 112 F07: real assignment_version 7 / test_visibility_version 0 DTO projects 0 and hide RPC uses 0, not 7',{timeout:120000},async()=>{
 const g=await tempPostgres('crm792-b112-f07-');
 try{
  const {a}=g;
  await a.query(`create role anon;create role authenticated;create role service_role;create schema auth;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
   create table crm_conversations(id uuid primary key,contact_id uuid not null,source_channel text not null,origin text not null,estado text not null default 'nuevo',derivado boolean not null default false,operador text,qualification_data jsonb not null default '{}'::jsonb,ticket_number bigint);
   create table crm_activities(id uuid primary key default gen_random_uuid(),contact_id uuid not null,conversation_id uuid not null,activity_type text not null,summary text not null,outcome text,next_step text,author text not null,created_at timestamptz not null default now());
   create table crm_commercial_form_cases(conversation_id uuid primary key,assigned_user_id uuid not null,assignment_version bigint not null default 0);
   create table crm_commercial_cases(id uuid primary key,conversation_id uuid not null,assigned_user_id uuid not null,status text not null default 'open');
   create table crm_commercial_team_audit(id bigint generated always as identity primary key,actor_id uuid not null,action text not null,subject_id uuid not null,details jsonb not null default '{}'::jsonb,created_at timestamptz not null default now());
   create table crm_inbound_events(id uuid primary key default gen_random_uuid(),conversation_id uuid not null);
   create function crm_commercial_team_case_allowed(uuid,boolean,uuid) returns boolean language sql as $$ select $2 or $1=$3 $$;
   create function crm_commercial_form_is_allowed(uuid) returns boolean language sql as $$ select true $$;
   insert into auth.users values('${manager}','sm@padbol.com',now());
   insert into crm_conversations(id,contact_id,source_channel,origin,qualification_data,ticket_number) values('${conv}','aaaaaaaa-0000-4000-8000-000000000001','email','web_form:solicitud_licencia','{"is_test":true}'::jsonb,100001);
   insert into crm_commercial_form_cases(conversation_id,assigned_user_id,assignment_version) values('${conv}','${manager}',7);`);
  await a.query(await readFile(new URL('../sql/20261022170000_crm_test_visibility.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_stage4_actions.sql',import.meta.url),'utf8'));
  const db={from(table){if(table==='crm_conversations')return {select(){return this;},in(key,ids){return a.query('select id,ticket_number,qualification_data,test_visibility_version from crm_conversations where id=any($1::uuid[])',[ids]).then(result=>({data:result.rows,error:null}));}};if(table==='crm_form_welcome_dispatches')return {select(){return this;},in(){return Promise.resolve({data:[],error:null});}};throw Error('unexpected table '+table);}};
  const dto=(await commercialMetadataMap(db,{conversationIds:[conv]})).get(conv);
  assert.equal(dto.testVisibilityVersion,0);assert.equal(dto.isTest,true);
  const caseVersion=(await a.query('select assignment_version v from crm_commercial_form_cases where conversation_id=$1',[conv])).rows[0].v;
  assert.equal(caseVersion,'7');
  await assert.rejects(a.query("select crm_commercial_team_hide_test($1,true,'form',$2,true,$3)",[manager,conv,caseVersion]),/visibility conflict/);
  const hidden=await a.query("select crm_commercial_team_hide_test($1,true,'form',$2,true,$3) r",[manager,conv,dto.testVisibilityVersion]);
  assert.equal(hidden.rows[0].r.changed,true);assert.equal(hidden.rows[0].r.testVisibilityVersion,1);assert.ok(hidden.rows[0].r.testHiddenAt);
  const kept=(await a.query('select assignment_version v from crm_commercial_form_cases where conversation_id=$1',[conv])).rows[0].v;assert.equal(kept,'7');
 }finally{await g.close();}
});
test('Postgres 112 F10: real referral writes audit; exact activity read survives many newer rows, new API instance and another authorized actor; unauthorized actor gets no history',{timeout:120000},async()=>{
 const g=await tempPostgres('crm792-b112-f10-');
 try{
  const {a}=g;const outsider='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  await a.query(`create role anon;create role authenticated;create role service_role;create schema auth;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
   create table crm_conversations(id uuid primary key,contact_id uuid not null,source_channel text not null,origin text not null,estado text not null default 'nuevo',derivado boolean not null default false,operador text,qualification_data jsonb not null default '{}'::jsonb);
   create table crm_activities(id uuid primary key default gen_random_uuid(),contact_id uuid not null,conversation_id uuid not null,activity_type text not null,summary text not null,outcome text,next_step text,author text not null,created_at timestamptz not null default now());
   create table crm_commercial_form_cases(conversation_id uuid primary key,assigned_user_id uuid not null,assignment_version bigint not null default 0);
   create table crm_commercial_cases(id uuid primary key,conversation_id uuid not null,assigned_user_id uuid not null,status text not null default 'open');
   create table crm_commercial_team_audit(id bigint generated always as identity primary key,actor_id uuid not null,action text not null,subject_id uuid not null,details jsonb not null default '{}'::jsonb,created_at timestamptz not null default now());
   create table crm_inbound_events(id uuid primary key default gen_random_uuid(),conversation_id uuid not null);
   create function crm_commercial_team_case_allowed(uuid,boolean,uuid) returns boolean language sql as $$ select $2 or $1=$3 $$;
   create function crm_commercial_form_is_allowed(uuid) returns boolean language sql as $$ select true $$;
   insert into auth.users values('${manager}','sm@padbol.com',now()),('${owner}','padbolinternacional@gmail.com',now()),('${outsider}','outsider@example.com',now());
   insert into crm_conversations(id,contact_id,source_channel,origin,qualification_data) values('${conv}','aaaaaaaa-0000-4000-8000-000000000001','email','web_form:solicitud_licencia','{}'::jsonb);
   insert into crm_commercial_form_cases(conversation_id,assigned_user_id,assignment_version) values('${conv}','${manager}',1);`);
  await a.query(await readFile(new URL('../sql/20261022170000_crm_test_visibility.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../sql/candidates/20261221_crm792_stage4_actions.sql',import.meta.url),'utf8'));
  const auditQueries={count:0};
  function dbFor(actor){return {from(table){if(table!=='crm_commercial_team_audit')throw Error('unexpected table '+table);let filters=[],order=null,limit=null;const q={select(){return q},eq(k,v){filters.push([k,v]);return q},filter(k,op,v){filters.push([k,v]);return q},order(k,o){order={k,o};return q},limit(n){limit=n;return q},then(resolve,reject){auditQueries.count++;const params=[],where=[];for(const [k,v] of filters){if(k.startsWith('details->>')){const field=k.slice(10);params.push(String(v));where.push(`details->>'${field}'=$${params.length}`);}else{params.push(v);where.push(`${k}=$${params.length}`);}}let sql='select id,actor_id,action,subject_id,details,created_at from crm_commercial_team_audit'+(where.length?' where '+where.join(' and '):'');if(order)sql+=` order by ${order.k} ${order.o?.ascending===false?'desc':'asc'}`;if(limit)sql+=` limit ${Number(limit)}`;return a.query(sql,params).then(r=>resolve({data:r.rows,error:null}),reject);}};return q;},async rpc(name,args){
   if(name==='crm_commercial_team_role')return {data:(actor===manager||actor===owner)&&args.p_actor===actor?'manager':(actor===outsider?'advisor':'none')};
   if(name==='crm_commercial_team_form_read')return {data:(actor===manager||actor===owner)&&args.p_id===conv?{id:conv,status:'nuevo',version:1,progressState:'nuevo',nextStep:'',inbound:[],replies:[]}:null};
   if(name==='crm_commercial_team_schedule_read')return {data:{nextContactAt:null,reminderHours:[24,8],closureOutcome:null}};
   if(name==='crm_commercial_team_calls_list')return {data:[]};
   if(name==='crm_commercial_team_refer'){const r=(await a.query('select public.crm_commercial_team_refer($1,$2,$3,$4,$5,$6,$7) r',[args.p_actor,args.p_superadmin,args.p_type,args.p_case,args.p_to,args.p_why,args.p_note])).rows[0].r;return {data:r};}
   return {data:null};
  }};}
  const managerApi=createCommercialTeamApi({db:dbFor(manager),sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async()=>false});
  const write=await managerApi.refer({id:manager,email:'sm@padbol.com'},'form',conv,{to:'direction',why:'Otro',note:'Nota histórica'});
  assert.equal(write.state,'derivado');assert.equal(write.conversationId,conv);assert.ok(write.activityId);
  const audit=(await a.query("select count(*)::int n from crm_commercial_team_audit where action='case_referred' and subject_id=$1",[conv])).rows[0].n;assert.equal(audit,1);
  // Newer referrals must not hide the exact old event on readback.
  for(const [why,note] of [['Facturación o pagos','Nota nueva 1'],['Torneos y FIPA','Nota nueva 2']])await a.query("select public.crm_commercial_team_refer($1,false,'form',$2,'direction',$3,$4)",[manager,conv,why,note]);
  const ownerApi=createCommercialTeamApi({db:dbFor(owner),sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async u=>u.id===owner&&u.email==='padbolinternacional@gmail.com'});
  const readByOwner=await ownerApi.referralReadback({id:owner,email:'padbolinternacional@gmail.com'},'form',conv,write.activityId);
  assert.equal(readByOwner.to,'direction');assert.equal(readByOwner.why,'Otro');assert.equal(readByOwner.note,'Nota histórica');assert.equal(readByOwner.activityId,write.activityId);assert.equal(readByOwner.actorId,manager);assert.equal(readByOwner.caseId,conv);assert.equal(readByOwner.conversationId,conv);
  const managerAgain=createCommercialTeamApi({db:dbFor(manager),sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async()=>false});
  const readAgain=await managerAgain.referralReadback({id:manager,email:'sm@padbol.com'},'form',conv,write.activityId);
  assert.deepEqual(readAgain,readByOwner);
  const latest=await managerAgain.referralReadback({id:manager,email:'sm@padbol.com'},'form',conv);assert.equal(latest.note,'Nota nueva 2');assert.equal(latest.why,'Torneos y FIPA');
  const outsiderDb=dbFor(outsider);const outsiderBefore=auditQueries.count;const outsiderApi=createCommercialTeamApi({db:outsiderDb,sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async()=>false});
  await assert.rejects(outsiderApi.referralReadback({id:outsider,email:'outsider@example.com'},'form',conv,write.activityId),e=>e.status===404);
  assert.equal(auditQueries.count,outsiderBefore);
 }finally{await g.close();}
});
