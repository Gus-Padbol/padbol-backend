import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {mountFipaRankingClaimRoutes} from './fipaRankingClaims.js';

const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const users={owner:{id:owner,email:'owner@example.test',email_confirmed_at:'2026-10-01'},other:{id:other,email:'other@example.test',email_confirmed_at:'2026-10-01'}};
const playerFor=key=>({source_key:key,nombre_completo:'Official Player'});

test('FIPA QA cancel endpoint requires session, enforces ownership, cancels only pending and is idempotent',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create schema auth;create table auth.users(id uuid primary key);insert into auth.users values('${owner}'),('${other}');create role anon;create role authenticated;create role service_role;`);
  for(const file of ['20261029163000_fipa_ranking_claims.sql','20261029190000_fipa_selfservice.sql','candidates/20261217_fipa_request_cancel_qa.sql']){const sql=await readFile(new URL('../sql/'+file,import.meta.url),'utf8');await db.exec(sql);}
  const query=async(s,v)=>{const r=await db.query(s,v);return {...r,rowCount:r.rows.length||r.affectedRows||0}};const pool={query,connect:async()=>({query,release(){}})};
  const app=express();app.use(express.json());
  const store=mountFipaRankingClaimRoutes(app,{pgPool:pool,getAuthenticatedUser:async req=>{const key=req.headers['x-test-user'];return key?{user:users[key]}:{user:null,status:401,error:'No autorizado'};},fetchUserRoleRowForAuthUser:async()=>({role:'player'}),loadSource:async()=>({players:[playerFor('c'.repeat(64))]})});
  const srv=app.listen(0);await new Promise(resolve=>srv.once('listening',resolve));const base=`http://127.0.0.1:${srv.address().port}`;
  try{
   const first=await store.request(playerFor('c'.repeat(64)),users.owner,true);
   let response=await fetch(`${base}/api/fipa/solicitudes/${first.id}/cancelar`,{method:'POST'});assert.equal(response.status,401);
   response=await fetch(`${base}/api/fipa/solicitudes/${first.id}/cancelar`,{method:'POST',headers:{'x-test-user':'owner'}});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');let body=await response.json();assert.equal(body.ok,true);assert.equal(body.idempotent,false);assert.equal(body.solicitud.state,'cancelled');
   response=await fetch(`${base}/api/fipa/solicitudes/${first.id}/cancelar`,{method:'POST',headers:{'x-test-user':'owner'}});assert.equal(response.status,200);body=await response.json();assert.equal(body.idempotent,true);assert.equal(body.solicitud.id,first.id);

   const foreign=await store.request(playerFor('d'.repeat(64)),users.other,true);
   response=await fetch(`${base}/api/fipa/solicitudes/${foreign.id}/cancelar`,{method:'POST',headers:{'x-test-user':'owner'}});assert.equal(response.status,404);
   assert.equal((await db.query('select state from public.fipa_ranking_requests where id=$1',[foreign.id])).rows[0].state,'pending');
   response=await fetch(`${base}/api/fipa/solicitudes/${foreign.id}/cancelar`,{method:'POST',headers:{'x-test-user':'other'}});assert.equal(response.status,200);
   assert.equal((await db.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='cancelled' and request_id=$1",[first.id])).rows[0].n,1);
   assert.equal((await db.query("select count(*)::int n from public.fipa_ranking_claim_audit where action='cancelled' and request_id=$1",[foreign.id])).rows[0].n,1);
  }finally{await new Promise(resolve=>srv.close(resolve));}
 }finally{await db.close();}
});
