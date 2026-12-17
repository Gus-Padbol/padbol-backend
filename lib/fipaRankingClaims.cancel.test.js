import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {createFipaClaimStore} from './fipaRankingClaims.js';

const uid='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',key='c'.repeat(64);
const user={id:uid,email:'owner@example.test',email_confirmed_at:'2026-10-01'};
const player={source_key:key,nombre_completo:'Official Owner'};
const base=async()=>{
 const db=new PGlite();
 await db.exec(`create schema auth;create table auth.users(id uuid primary key);insert into auth.users values('${uid}'),('${other}');create role anon;create role authenticated;create role service_role;`);
 for(const file of ['20261029163000_fipa_ranking_claims.sql','20261029190000_fipa_selfservice.sql','candidates/20261217_fipa_request_cancel_qa.sql']){
  const sql=await readFile(new URL('../sql/'+file,import.meta.url),'utf8');await db.exec(sql);
 }
 const query=async(s,v)=>{const r=await db.query(s,v);return {...r,rowCount:r.rows.length||r.affectedRows||0}};
 return {db,store:createFipaClaimStore({query,connect:async()=>({query,release(){}})})};
};

test('FIPA QA: own pending withdrawal uses cancelled state/audit, keeps history, is idempotent and allows a fresh request',async()=>{
 const {db,store}=await base();try{
  const first=await store.request(player,user,true);
  const cancel=await store.cancelOwn(first.id,user);assert.equal(cancel.idempotent,false);assert.equal(cancel.solicitud.state,'cancelled');
  const retry=await store.cancelOwn(first.id,user);assert.equal(retry.idempotent,true);assert.equal(retry.solicitud.id,first.id);
  const audit=(await db.query("select action,actor_id,request_id from public.fipa_ranking_claim_audit where request_id=$1 order by id",[first.id])).rows;
  assert.deepEqual(audit.map(row=>row.action),['request','cancelled']);assert.equal(audit[1].actor_id,uid);assert.equal((await db.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='rejected'")).rows[0].n,0);
  assert.equal((await store.links()).length,0);
  assert.equal((await db.query('select count(*)::int n from public.fipa_ranking_requests where id=$1',[first.id])).rows[0].n,1);
  const second=await store.request(player,user,true);assert.notEqual(second.id,first.id);assert.equal(second.state,'pending');
  const rows=(await store.requests(uid));assert.equal(rows.length,2);assert.equal(rows.find(row=>row.id===first.id).state,'cancelled');assert.equal(rows.find(row=>row.id===second.id).state,'pending');
  assert.equal((await db.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='request'")).rows[0].n,2);
 }finally{await db.close()}
});

test('FIPA QA: another account cannot cancel the owner request and approved/rejected requests stay immutable',async()=>{
 const {db,store}=await base();try{
  const request=await store.request(player,user,true);
  await assert.rejects(store.cancelOwn(request.id,{id:other}),{status:404});
  assert.equal((await db.query('select state from public.fipa_ranking_requests where id=$1',[request.id])).rows[0].state,'pending');
  assert.equal((await db.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='cancelled'")).rows[0].n,0);

  await store.review(request.id,{id:other},'approved','Identidad verificada por coordinación FIPA.');
  await assert.rejects(store.cancelOwn(request.id,user),{status:409});
  assert.equal((await db.query('select state from public.fipa_ranking_requests where id=$1',[request.id])).rows[0].state,'approved');
  assert.equal((await store.links()).length,1);

  const otherUser={id:other,email:'other@example.test',email_confirmed_at:'2026-10-01'};
  const rejectedKey='e'.repeat(64),rejectedPlayer={source_key:rejectedKey,nombre_completo:'Rejected Player'};
  const rejected=await store.request(rejectedPlayer,otherUser,true);
  await store.review(rejected.id,{id:uid},'rejected','El perfil no corresponde a la cuenta.');
  await assert.rejects(store.cancelOwn(rejected.id,otherUser),{status:409});
  assert.equal((await db.query('select state from public.fipa_ranking_requests where id=$1',[rejected.id])).rows[0].state,'rejected');
  assert.equal((await db.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='cancelled'")).rows[0].n,0);
 }finally{await db.close()}
});

test('FIPA QA rollback candidate refuses cancelled history and restores the old check only without it',async()=>{
 const rollback=await readFile(new URL('../sql/candidates/20261217_fipa_request_cancel_qa.rollback.sql',import.meta.url),'utf8');
 const blocked=await base();
 try{
  const request=await blocked.store.request(player,user,true);await blocked.store.cancelOwn(request.id,user);
  await assert.rejects(blocked.db.exec(rollback),/ROLLBACK_BLOCKED_CANCELLED_HISTORY/);
  assert.equal((await blocked.db.query('select state from public.fipa_ranking_requests where id=$1',[request.id])).rows[0].state,'cancelled');
 }finally{await blocked.db.close()}
 const clean=await base();
 try{
  const request=await clean.store.request(player,user,true);
  await clean.db.exec(rollback);
  await assert.rejects(clean.db.query("update public.fipa_ranking_requests set state='cancelled' where id=$1",[request.id]),/state_check/);
  assert.equal((await clean.db.query("select to_regclass('public.fipa_ranking_requests_one_active_pair') name")).rows[0].name,null);
 }finally{await clean.db.close()}
});
