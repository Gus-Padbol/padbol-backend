import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createFipaClaimStore} from './fipaRankingClaims.js';

const owner='11111111-1111-4111-8111-111111111111',operator='22222222-2222-4222-8222-222222222222',key='f'.repeat(64);
const user={id:owner,email:'owner@example.test',email_confirmed_at:'2026-10-01'};

test('FIPA QA: concurrent withdrawal and approval resolve to exactly one authorized state',{timeout:60000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'fipa-cancel-race-'));const port=30000+Math.floor(Math.random()*20000);let running=false,client,pool;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};client=new pg.Client(cfg);await client.connect();
  await client.query(`create role postgres superuser;create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values('${owner}'),('${operator}');`);
  for(const file of ['20261029163000_fipa_ranking_claims.sql','20261029190000_fipa_selfservice.sql','candidates/20261217_fipa_request_cancel_qa.sql']){await client.query(await readFile(new URL('../sql/'+file,import.meta.url),'utf8'));}
  pool=new pg.Pool(cfg);const store=createFipaClaimStore(pool);
  const request=await store.request({source_key:key,nombre_completo:'Official Player'},user,true);
  const results=await Promise.allSettled([store.cancelOwn(request.id,user),store.review(request.id,{id:operator},'approved','Identidad verificada por coordinación FIPA.')]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1,JSON.stringify(results.map(result=>result.status==='fulfilled'?'ok':String(result.reason?.message))));
  const current=(await client.query('select state from public.fipa_ranking_requests where id=$1',[request.id])).rows[0].state;
  const cancelled=(await client.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='cancelled' and request_id=$1",[request.id])).rows[0].n;
  const approved=(await client.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='approved' and request_id=$1",[request.id])).rows[0].n;
  const links=(await client.query('select count(*)::int n from public.fipa_ranking_links')).rows[0].n;
  if(results[0].status==='fulfilled'){assert.equal(current,'cancelled');assert.equal(cancelled,1);assert.equal(approved,0);assert.equal(links,0);assert.equal(results[1].reason.status,409);}
  else{assert.equal(current,'approved');assert.equal(cancelled,0);assert.equal(approved,1);assert.equal(links,1);assert.equal(results[0].reason.status,409);}
  assert.equal(cancelled+approved,1);
 }finally{
  if(pool)await pool.end().catch(()=>{});
  if(client)await client.end().catch(()=>{});
  if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});
  await rm(dir,{recursive:true,force:true});
 }
});
