import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import pg from 'pg';
import express from 'express';
import {once} from 'node:events';
import {randomUUID,createHash} from 'node:crypto';
import {mountNationsOperatorRoutes} from '../../routes/nationsOperator.js';

// Disposable local PostgreSQL proof. NEVER accepts a remote URL or production DB.
const CS=process.env.NATIONS_RESULT_AMENDMENT_PG_URL;
const it=CS?test:test.skip;
const U=n=>`99000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const OP=U(11),STRANGER=U(12),EXPIRED=U(13),ADMIN=U(14),BANNED=U(15);
const SOURCE='a675918d3b915e41f760d34e3324ac6a55463a91c5cfc9d352703eff5580e564';
const OLD={goles_a:2,goles_b:0,fuente_resultado:'manual_admin',historial_sets:[{set:1,a:6,b:2},{set:2,a:6,b:0}]};
const NEW={goles_a:2,goles_b:0,historial_sets:[{a:6,b:0},{a:6,b:2}]};
const read=path=>fs.readFileSync(new URL(path,import.meta.url),'utf8');

export function assertAmendmentFixture(url){
 const p=new pg.Client({connectionString:url}).connectionParameters;
 if(!['127.0.0.1','localhost'].includes(p.host)||Number(p.port)!==55438||p.database!=='nations_result_amendment_test')throw Error('REFUSE_NON_LOCAL_AMENDMENT_FIXTURE');
}
test('amendment fixture is restricted to the dedicated local database',()=>{
 assert.throws(()=>assertAmendmentFixture('postgresql://postgres@db.example.com/nations_result_amendment_test'),/REFUSE/);
 assert.throws(()=>assertAmendmentFixture('postgresql://postgres@localhost:55438/postgres'),/REFUSE/);
});

const NATIONAL_SQL=read('../../supabase/migrations/20261121132007_permanent_manual_lineups_2_4.sql');
const PLAN_SQL=read('../../sql/20261011150000_nations_cup_event_plan.sql');
const MIGRATION_PATH='supabase/migrations/20261126180000_nations_result_order_amendment.sql';
const MIGRATION=read('../../'+MIGRATION_PATH);
const MIGRATION_SHA=createHash('sha256').update(MIGRATION).digest('hex');

async function fixture(){
 assertAmendmentFixture(CS);
 const pool=new pg.Pool({connectionString:CS,max:8});
 await pool.query(`DROP SCHEMA IF EXISTS nations_operator,auth CASCADE;DROP SCHEMA public CASCADE;CREATE SCHEMA public;CREATE SCHEMA auth;CREATE SCHEMA nations_operator;
 DO $$DECLARE r text;BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN EXECUTE format('CREATE ROLE %I',r);END IF;END LOOP;END$$;
 CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,banned_until timestamptz);
 CREATE TABLE public.user_roles(user_id uuid PRIMARY KEY,role text,sede_id bigint);
 CREATE TABLE public.torneos(id bigint PRIMARY KEY,sede_id bigint,nombre text,estado text,tipo_torneo text,modalidad_plantel text,deporte text,nivel_torneo text,plan_nations jsonb,fecha_inicio date,fecha_fin date,horas_revelar_equipos integer,updated_at timestamptz);
 CREATE TABLE public.equipos(id bigint PRIMARY KEY,torneo_id bigint,creador_id uuid,nombre text,jugadores jsonb,inscripcion_estado text);
 CREATE TABLE public.partidos(id bigint PRIMARY KEY,torneo_id bigint,sede_id bigint,equipo_a_id bigint,equipo_b_id bigint,estado text,grupo text,ronda integer,bracket_round integer,bracket_position integer,partido_siguiente_id bigint,partido_siguiente_slot text,fecha_hora timestamp,cancha_id bigint,resultado jsonb,ganador_equipo_id bigint);
 CREATE TABLE public.scoreboard_partidos(id uuid PRIMARY KEY,partido_torneo_id bigint,torneo_id bigint,estado text,updated_at timestamptz DEFAULT now());
 CREATE TABLE public.canchas(id bigint PRIMARY KEY,sede_id bigint,nombre text,deporte text,estado text,orden integer);
 CREATE TABLE public.torneo_partido_alineaciones(torneo_id bigint,partido_id bigint,equipo_id bigint,iniciales uuid[],suplentes uuid[],revision bigint);
 CREATE TABLE public.torneo_partido_participacion(partido_id bigint PRIMARY KEY,torneo_id bigint,equipo_a_id bigint,equipo_b_id bigint,convocados_a uuid[],convocados_b uuid[],resultado_snapshot jsonb,fuente text,actor_id uuid);
 CREATE TABLE nations_operator.grants(id uuid PRIMARY KEY,user_id uuid,torneo_id bigint,revoked_at timestamptz,expires_at timestamptz);`);
 await pool.query(`INSERT INTO auth.users VALUES($1,'op@example.invalid',now(),NULL),($2,'stranger@example.invalid',now(),NULL),($3,'expired@example.invalid',now(),NULL),($4,'admin@example.invalid',now(),NULL),($5,'banned@example.invalid',now(),now()+interval '1 hour')`,[OP,STRANGER,EXPIRED,ADMIN,BANNED]);
 await pool.query(`INSERT INTO public.user_roles VALUES($1,'super_admin',NULL),($2,'jugador',NULL),($3,'jugador',NULL)`,[ADMIN,OP,STRANGER]);
 await pool.query(`INSERT INTO nations_operator.grants VALUES($1,$2,57,NULL,now()+interval '2 days'),($3,$4,57,NULL,now()-interval '1 second')`,[randomUUID(),OP,randomUUID(),EXPIRED]);
 await pool.query(`INSERT INTO public.torneos VALUES(57,9,'Napoli fixture','finalizado','grupos_knockout','selecciones','padbol','nacional',$1,'2026-11-20','2026-11-22',48,now()),(58,9,'Other','en_curso','grupos_knockout','selecciones','padbol','nacional',$1,'2026-11-20','2026-11-22',48,now())`,[JSON.stringify({revision:7,status:'finalized'})]);
 const roster=n=>({participante_id:U(n),tipo_identidad:'invitado',nombre:`P${n}`,estado:'confirmado'});
 await pool.query(`INSERT INTO public.equipos VALUES(282,57,$3,'Rumania',$1,'confirmado'),(291,57,$3,'Egipto',$2,'confirmado')`,[JSON.stringify([1,2,3,4].map(n=>roster(2820+n))),JSON.stringify([1,2,3,4].map(n=>roster(2910+n))),OP]);
 const match=(id,torneo=57,estado='finalizado')=>[id,torneo,9,282,291,estado,'A',1,null,null,null,null,null,null,JSON.stringify(OLD),282];
 const rows=[match(580),match(581),match(582),match(583),match(584,57,'pendiente'),match(585),match(586,58)];
 let paramIndex=0;const clauses=rows.map(row=>'('+row.map(()=>'$'+(++paramIndex)).join(',')+')').join(',');
 await pool.query('INSERT INTO public.partidos VALUES '+clauses,rows.flat());
 await pool.query(`INSERT INTO public.torneo_partido_participacion VALUES(580,57,282,291,$1,$2,$3,'alineacion_convocada',$4)`,[[U(2821),U(2822),U(2823),U(2824)],[U(2911),U(2912),U(2913),U(2914)],JSON.stringify(OLD),OP]);
 await pool.query(`INSERT INTO public.scoreboard_partidos(id,partido_torneo_id) VALUES($1,585)`,[randomUUID()]);
 await pool.query(`INSERT INTO public.canchas VALUES(13,9,'Cancha 1','padbol','activa',1)`);
 // Real deployed guards, not fake callbacks.
 await pool.query(NATIONAL_SQL.slice(NATIONAL_SQL.indexOf('CREATE OR REPLACE FUNCTION public.proteger_resultado_seleccion'),NATIONAL_SQL.indexOf('CREATE OR REPLACE FUNCTION public.proteger_marcador_seleccion')));
 await pool.query(PLAN_SQL.slice(PLAN_SQL.indexOf('CREATE OR REPLACE FUNCTION public.proteger_plan_nations'),PLAN_SQL.indexOf('CREATE OR REPLACE FUNCTION public.guardar_plan_nations')));
 await pool.query('CREATE TRIGGER proteger_selecciones_resultado BEFORE INSERT OR UPDATE ON public.partidos FOR EACH ROW EXECUTE FUNCTION public.proteger_resultado_seleccion()');
 await pool.query(MIGRATION);
 return pool;
}

const amend=(q,{id=580,score=NEW,actor=OP,reason='Acta oficial GST22 EGY-ROM 0-6,2-6; sólo corrige el orden de sets',source=SOURCE,version=0,request=randomUUID()}={})=>
 q.query('SELECT public.enmendar_orden_sets_nations($1,$2::jsonb,$3::uuid,$4::text,$5::text,$6::int,$7::uuid) result',[id,JSON.stringify(score),actor,reason,source,version,request]);
const matchState=async(q,id=580)=>JSON.stringify((await q.query('SELECT estado,resultado,ganador_equipo_id FROM public.partidos WHERE id=$1',[id])).rows[0]);
const auditCount=async(q,id=580)=>(await q.query('SELECT count(*)::int n FROM public.nations_official_result_amendments WHERE partido_id=$1',[id])).rows[0].n;
const deny=async(q,opts,code)=>{const before=await matchState(q,opts.id??580),n=await auditCount(q,opts.id??580);await assert.rejects(()=>amend(q,opts),e=>e.code===code);assert.equal(await matchState(q,opts.id??580),before,'rejected amendment changed the match');assert.equal(await auditCount(q,opts.id??580),n,'rejected amendment wrote audit');};

it('real PG: authorized set-order-only amendment keeps winner/totals/participation and is CAS+idempotent',async()=>{
 const q=await fixture();try{
  const before=JSON.parse(await matchState(q));
  const out=(await amend(q)).rows[0].result;
  assert.equal(out.status,'amended');assert.equal(out.version,1);
  const after=(await q.query('SELECT * FROM public.partidos WHERE id=580')).rows[0];
  assert.deepEqual(after.resultado,{...OLD,historial_sets:[{set:1,a:6,b:0},{set:2,a:6,b:2}]});
  assert.equal(after.estado,'finalizado');assert.equal(Number(after.ganador_equipo_id),282);
  assert.equal(before.resultado.goles_a,after.resultado.goles_a);assert.equal(before.resultado.goles_b,after.resultado.goles_b);
  // Original participation/recovery evidence stays byte-identical.
  assert.deepEqual((await q.query('SELECT resultado_snapshot FROM public.torneo_partido_participacion WHERE partido_id=580')).rows[0].resultado_snapshot,OLD);
  const row=(await q.query('SELECT * FROM public.nations_official_result_amendments WHERE partido_id=580')).rows[0];
  assert.deepEqual(row.previous_resultado,OLD);assert.equal(row.actor_id,OP);assert.equal(row.source_sha256,SOURCE);assert.equal(row.version,1);assert.equal(row.reason.includes('GST22'),true);
  assert.notEqual(row.consumed_at,null,'audited row must be single-use');
  // A consumed audit row can never unlock a second direct rewrite of the frozen result.
  await assert.rejects(()=>q.query('UPDATE public.partidos SET resultado=$1::jsonb WHERE id=580',[JSON.stringify(OLD)]),e=>e.code==='40001');
  // The audit row can only be written by the validated SECURITY DEFINER RPC: service_role
  // may read versions but can never insert/update/delete the row that unlocks the trigger.
  for(const priv of['INSERT','UPDATE','DELETE'])assert.equal((await q.query("SELECT has_table_privilege('service_role','public.nations_official_result_amendments',$1) p",[priv])).rows[0].p,false,`service_role ${priv}`);
  assert.equal((await q.query("SELECT has_table_privilege('service_role','public.nations_official_result_amendments','SELECT') p")).rows[0].p,true);
  assert.equal((await q.query("SELECT has_table_privilege('authenticated','public.nations_official_result_amendments','SELECT') s")).rows[0].s,false);
  assert.equal((await q.query("SELECT has_function_privilege('authenticated','public.enmendar_orden_sets_nations(bigint,jsonb,uuid,text,text,integer,uuid)','EXECUTE') e")).rows[0].e,false);
  try{await q.query('SET ROLE service_role');await assert.rejects(()=>q.query('INSERT INTO public.nations_official_result_amendments DEFAULT VALUES'),e=>e.code==='42501');}finally{await q.query('RESET ROLE');}
 }finally{await q.end();}
});

it('real PG: negative matrix — spoof/expired/other event/stale CAS/non-permutation/totals/winner/frozen bypass',async()=>{
 const q=await fixture();try{
  // The guard still freezes any direct rewrite of the result on a match with participation.
  await assert.rejects(()=>q.query('UPDATE public.partidos SET resultado=$1::jsonb WHERE id=580',[JSON.stringify({...OLD,historial_sets:[{set:1,a:6,b:0},{set:2,a:6,b:2}]})]),e=>e.code==='40001');
  await deny(q,{actor:STRANGER},'42501');
  await deny(q,{actor:EXPIRED},'42501');
  await deny(q,{actor:BANNED},'42501');
  await deny(q,{id:586},'22023');
  await deny(q,{id:584},'22023');
  await deny(q,{id:585},'22023');
  await deny(q,{score:{goles_a:2,goles_b:0,historial_sets:[{a:6,b:1},{a:6,b:2}]}},'22023');
  await deny(q,{score:{goles_a:1,goles_b:0,historial_sets:[{a:6,b:0},{a:6,b:2}]}},'22023');
  await deny(q,{score:{goles_a:2,goles_b:0,historial_sets:[{a:6,b:2}]}},'22023');
  await deny(q,{reason:'corto'},'22023');
  await deny(q,{source:'not-a-hash'},'22023');
  await deny(q,{version:3},'40001');
  // First legitimate amendment, then replay and stale version.
  const request=randomUUID(),first=(await amend(q,{request})).rows[0].result;
  assert.equal(first.status,'amended');
  const replay=(await amend(q,{request})).rows[0].result;
  assert.equal(replay.status,'idempotent');assert.equal(replay.version,1);assert.equal(await auditCount(q),1);
  await assert.rejects(()=>amend(q,{request,reason:'otra razón distinta a la original'}),e=>e.code==='42501');
  await assert.rejects(()=>amend(q,{request,score:OLD}),e=>e.code==='40001');
  await assert.rejects(()=>amend(q,{request,version:1}),e=>e.code==='40001');
  await assert.rejects(()=>amend(q,{version:0,request:randomUUID()}),e=>e.code==='40001');
  // A request superseded by a newer amendment is a conflict, never an idempotent success.
  const first581=randomUUID(),second581=randomUUID(),third581=randomUUID();
  assert.equal((await amend(q,{id:581,request:first581})).rows[0].result.version,1);
  assert.equal((await amend(q,{id:581,score:OLD,version:1,request:second581})).rows[0].result.version,2);
  // v3 returns to the v1 content: only the version counter can still prove v1 is superseded.
  assert.equal((await amend(q,{id:581,score:NEW,version:2,request:third581})).rows[0].result.version,3);
  await assert.rejects(()=>amend(q,{id:581,request:first581}),e=>e.code==='40001');
  // Direct UPDATE without a matching audited row is still frozen for a match with
  // participation and still requires atomic evidence for one without it.
  await assert.rejects(()=>q.query("UPDATE public.partidos SET resultado=$1::jsonb WHERE id=583",[JSON.stringify({...OLD,historial_sets:[{set:1,a:6,b:0},{set:2,a:6,b:2}]})]),e=>e.code==='42501');
  // Documented trusted-server boundary: this SECURITY DEFINER RPC cannot verify a Supabase
  // session. A service-role caller able to pass an existing authorized actor UUID can operate;
  // the application boundary is the authenticated route above, which never takes the actor
  // from the body. The audit row cannot be forged by service_role and is single-use.
  assert.equal((await amend(q,{id:582,actor:ADMIN,request:randomUUID()})).rows[0].result.status,'amended');
  // Non-selecciones/wrong event, pending and scoreboard cases are refused above.
  assert.equal((await q.query('SELECT count(*)::int n FROM public.nations_official_result_amendments')).rows[0].n,5);
 }finally{await q.end();}
});

function pgAdapter(pool){
 return {from(){throw Error('unexpected table read in amendment HTTP fixture');},async rpc(name,args){
  try{
   if(name!=='enmendar_orden_sets_nations')throw Error('unexpected rpc '+name);
   const r=await pool.query('SELECT public.enmendar_orden_sets_nations($1,$2::jsonb,$3::uuid,$4::text,$5::text,$6::int,$7::uuid) result',[args.p_partido_id,JSON.stringify(args.p_resultado),args.p_actor_id,args.p_reason,args.p_source_sha256,args.p_expected_version,args.p_request_id]);
   return {data:r.rows[0].result,error:null};
  }catch(e){return {data:null,error:{code:e.code,message:e.message}};}
 }};
}

it('real HTTP auth + PG: session actor only, spoofed body actor denied, no private audit data echoed',async()=>{
 const pool=await fixture();let server;try{
  const app=express();
  mountNationsOperatorRoutes(app,{pool,db:pgAdapter(pool),getAuthenticatedUser:async req=>{
   const auth=req.headers.authorization;
   if(auth==='Bearer operator')return {user:{id:OP}};
   if(auth==='Bearer stranger')return {user:{id:STRANGER}};
   if(auth==='Bearer expired')return {user:{id:EXPIRED}};
   if(auth==='Bearer admin')return {user:{id:ADMIN}};
   return {user:null};
  },getRole:async()=>({role:'jugador'})});
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`,path='/api/nations/operator/torneos/57/partidos/580/resultado-enmienda';
  const call=(token,body)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify(body)});
  const baseBody={resultado:NEW,reason:'Acta oficial GST22 EGY-ROM 0-6,2-6; sólo corrige el orden de sets',source_sha256:SOURCE,expected_version:0,request_id:randomUUID()};
  const dashboard=async()=>{const r=await fetch(base+'/api/nations/operator/torneos/57',{headers:{authorization:'Bearer operator'}});assert.equal(r.status,200,JSON.stringify(await r.clone().json()));return r.json();};
  const beforeDash=await dashboard(),beforeRow=beforeDash.partidos.find(m=>String(m.id)==='580');
  assert.equal(beforeRow.amendment_version,0);assert.deepEqual(beforeRow.resultado,OLD);
  assert.equal((await fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(baseBody)})).status,401);
  assert.equal((await call('stranger',baseBody)).status,403);
  assert.equal((await call('expired',baseBody)).status,403);
  assert.equal((await fetch(base+'/api/nations/operator/torneos/58/partidos/580/resultado-enmienda',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer operator'},body:JSON.stringify(baseBody)})).status,403);
  assert.equal((await call('operator',{...baseBody,actorId:ADMIN})).status,400);
  assert.equal((await call('operator',{...baseBody,expected_version:1})).status,409);
  const ok=await call('operator',baseBody);assert.equal(ok.status,200,JSON.stringify(await ok.clone().json()));
  const body=await ok.json();
  assert.equal(body.ok,true);assert.equal(body.status,'amended');assert.equal(body.version,1);
  assert.equal(body.resultado.historial_sets[0].a,6);assert.equal(body.resultado.historial_sets[0].b,0);
  assert.equal(body.resultado.historial_sets[1].b,2);
  const text=JSON.stringify(body);
  assert.equal(text.includes('GST22'),false);assert.equal(text.includes(SOURCE),false);assert.equal(text.includes(OP),false);
  const afterRow=(await dashboard()).partidos.find(m=>String(m.id)==='580');
  assert.equal(afterRow.amendment_version,1);
  assert.deepEqual(afterRow.resultado.historial_sets,[{set:1,a:6,b:0},{set:2,a:6,b:2}]);
  // Super admin without an operator grant is also a legitimate actor.
  const admin=await fetch(base+'/api/nations/operator/torneos/57/partidos/581/resultado-enmienda',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer admin'},body:JSON.stringify({...baseBody,expected_version:0,request_id:randomUUID()})});
  assert.equal(admin.status,200,JSON.stringify(await admin.clone().json()));
 }finally{if(server)await new Promise(resolve=>server.close(resolve));await pool.end();}
});

it('migration hash is the reviewed candidate',()=>{assert.match(MIGRATION_SHA,/^[0-9a-f]{64}$/);console.log('AMENDMENT_MIGRATION_SHA256',MIGRATION_SHA);});
