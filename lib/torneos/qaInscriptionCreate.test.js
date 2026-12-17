import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createQaInscriptionCreateStore,normalizeQaTeamCreate,normalizeQaManualState} from './qaInscriptionCreate.js';
import {confirmarInscripcionGratuitaAtomica} from './inscripcionGratuita.js';

const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const req=(n)=>`cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12,'0')}`;
const T=36;
async function fixture(){
 const db=new PGlite();
 await db.exec(`
  create table public.torneos(id bigint primary key,sede_id bigint,estado text,es_prueba boolean,nivel_torneo text,cupos_maximos integer,inscripcion_monto numeric,costo_inscripcion numeric);
  create table public.equipos(id bigserial primary key,torneo_id bigint,sede_id bigint,nombre text,creador_id uuid,jugadores jsonb,solicitudes jsonb default '[]'::jsonb,cupo_maximo integer,equipo_abierto boolean,tipo_equipo text,inscripcion_estado text,cancelado_at timestamptz);
  create table public.jugadores_perfil(user_id uuid primary key,nombre text,apellido text);
  create table public.torneo_participante_operaciones(torneo_id bigint,request_id uuid,actor_id uuid,accion text,payload jsonb,receipt jsonb,primary key(torneo_id,request_id));
  create table public.torneo_participantes(id uuid primary key default gen_random_uuid(),torneo_id bigint,sede_id bigint,nombre text,tipo_identidad text,origen text,creado_por uuid,linked_user_id uuid,estado_vinculacion text,unique(torneo_id,linked_user_id));
  create table public.torneo_participante_equipos(torneo_id bigint,participante_id uuid,equipo_id bigint,cuenta_user_id uuid,primary key(torneo_id,participante_id));
  create function public.qa_refresh_registration_window(bigint) returns jsonb language sql as $$ select null::jsonb $$;
  insert into public.torneos values(${T},4,'inscripcion',true,'club_no_oficial',8,0,null);
  insert into public.jugadores_perfil values('${actor}','Ana','Pérez'),('${other}','Beto','Sosa');
 `);
 const client={query:(sql,args)=>db.query(sql,args),release:()=>{}};
 const store=createQaInscriptionCreateStore({connect:async()=>client});
 return {db,store};
}
const body=(n=1)=>({request_id:req(n),nombre:'Pérez / Inivitado',jugadores:[{id:actor,nombre:'Ana',apellido:'Pérez',estado:'confirmado'},{nombre:'Invitado',estado:'pendiente'}],cupo_maximo:2,equipo_abierto:true});

test('normalizers reject body actor/creator injection',()=>{
 assert.throws(()=>normalizeQaTeamCreate({...body(),actor_id:other}),e=>e.status===400&&e.code==='TEAM_CREATE_INVALID');
 assert.throws(()=>normalizeQaTeamCreate({...body(),creador_id:other}),e=>e.status===400&&e.code==='TEAM_CREATE_INVALID');
 assert.throws(()=>normalizeQaTeamCreate({...body(),jugadores:[]}),e=>e.status===400&&e.code==='TEAM_CREATE_INVALID');
 assert.throws(()=>normalizeQaManualState({request_id:req(1),equipo_id:1}),e=>e.status===400&&e.code==='TEAM_MANUAL_REQUEST_INVALID');
});

test('create persists own team pending, includes guest, replays same request, and rejects a second team',async()=>{
 const f=await fixture();
 try{
  const first=await f.store.createTeam({actorId:actor,torneoId:T,body:body(1)});
  assert.equal(first.ok,true);assert.equal(first.status,'created');assert.equal(first.equipo.inscripcion_estado,'pendiente');
  const row=(await f.db.query('select creador_id,jugadores,inscripcion_estado,equipo_abierto from public.equipos where id=$1',[first.equipo.id])).rows[0];
  assert.equal(row.creador_id,actor);assert.equal(row.inscripcion_estado,'pendiente');assert.equal(row.equipo_abierto,true);assert.equal(row.jugadores.length,2);assert.equal(row.jugadores[1].nombre,'Invitado');
  assert.equal(row.jugadores[0].tipo_identidad,'cuenta');assert.equal(row.jugadores[1].tipo_identidad,'generico');assert.equal(row.jugadores[1].estado_vinculacion,'sin_cuenta');assert.equal(row.jugadores[1].user_id,null);
  assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_equipos where torneo_id=$1 and cuenta_user_id=$2',[T,actor])).rows[0].n,1);
  const guest=(await f.db.query("select tipo_identidad,origen,linked_user_id,estado_vinculacion from public.torneo_participantes where torneo_id=$1 and tipo_identidad='generico'",[T])).rows[0];
  assert.deepEqual(guest,{tipo_identidad:'generico',origen:'capitan',linked_user_id:null,estado_vinculacion:'sin_cuenta'});
  const replay=await f.store.createTeam({actorId:actor,torneoId:T,body:body(1)});
  assert.equal(replay.idempotent,true);assert.equal(replay.equipo.id,first.equipo.id);
  await assert.rejects(()=>f.store.createTeam({actorId:actor,torneoId:T,body:body(2)}),e=>e.status===409&&e.code==='TEAM_ALREADY_EXISTS');
  assert.equal((await f.db.query('select count(*)::int n from public.equipos where torneo_id=$1',[T])).rows[0].n,1);
  assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones where torneo_id=$1',[T])).rows[0].n,1);
 }finally{await f.db.close();}
});

test('same request with another actor/payload conflicts and another actor can create own team',async()=>{
 const f=await fixture();
 try{
  await f.store.createTeam({actorId:actor,torneoId:T,body:body(10)});
  await assert.rejects(()=>f.store.createTeam({actorId:other,torneoId:T,body:body(10)}),e=>e.status===409&&e.code==='TEAM_OPERATION_CONFLICT');
  const otherTeam=await f.store.createTeam({actorId:other,torneoId:T,body:{...body(11),jugadores:[{id:other,nombre:'Beto',estado:'confirmado'},{nombre:'Invitado 2',estado:'pendiente'}]}});
  assert.equal(otherTeam.equipo.creador_id,other);
  assert.equal((await f.db.query('select count(*)::int n from public.equipos where torneo_id=$1',[T])).rows[0].n,2);
 }finally{await f.db.close();}
});

test('manual state is persisted with creator/team scope, idempotent, and cannot downgrade a confirmed team',async()=>{
 const f=await fixture();
 try{
  await f.db.query('update public.torneos set inscripcion_monto=1000 where id=$1',[T]);
  const made=await f.store.createTeam({actorId:actor,torneoId:T,body:body(20)});
  await assert.rejects(()=>f.store.markManual({actorId:other,torneoId:T,equipoId:made.equipo.id,body:{request_id:req(21)}}),e=>e.status===403&&e.code==='TEAM_CREATOR_ONLY');
  const manual=await f.store.markManual({actorId:actor,torneoId:T,equipoId:made.equipo.id,body:{request_id:req(22)}});
  assert.equal(manual.estado,'pendiente_pago_manual');assert.equal(manual.status,'updated');
  assert.equal((await f.db.query('select inscripcion_estado from public.equipos where id=$1',[made.equipo.id])).rows[0].inscripcion_estado,'pendiente_pago_manual');
  const replay=await f.store.markManual({actorId:actor,torneoId:T,equipoId:made.equipo.id,body:{request_id:req(22)}});
  assert.equal(replay.idempotent,true);assert.equal(replay.estado,'pendiente_pago_manual');
  await f.db.query("update public.equipos set inscripcion_estado='confirmado' where id=$1",[made.equipo.id]);
  await assert.rejects(()=>f.store.markManual({actorId:actor,torneoId:T,equipoId:made.equipo.id,body:{request_id:req(23)}}),e=>e.status===409&&e.code==='TEAM_ALREADY_CONFIRMED');
 }finally{await f.db.close();}
});

test('create fails closed without profile or when team cap is reached',async()=>{
 const f=await fixture();
 try{
  await f.db.query('delete from public.jugadores_perfil where user_id=$1',[actor]);
  await assert.rejects(()=>f.store.createTeam({actorId:actor,torneoId:T,body:body(30)}),e=>e.status===409&&e.code==='TEAM_PROFILE_REQUIRED');
  await f.db.query("insert into public.jugadores_perfil values($1,'Ana','Pérez')",[actor]);
  await f.db.query("update public.torneos set cupos_maximos=1 where id=$1",[T]);
  await f.store.createTeam({actorId:other,torneoId:T,body:{...body(31),jugadores:[{id:other,nombre:'Beto',estado:'confirmado'}]}});
  await assert.rejects(()=>f.store.createTeam({actorId:actor,torneoId:T,body:body(32)}),e=>e.status===409&&e.code==='TOURNAMENT_FULL');
 }finally{await f.db.close();}
});


test('free confirmation accepts the team only after the server wrote the actor canonical relation',async()=>{
 const f=await fixture();
 try{
  const made=await f.store.createTeam({actorId:actor,torneoId:T,body:body(40)});
  const confirmed=await confirmarInscripcionGratuitaAtomica({pool:{connect:async()=>({query:(sql,args)=>f.db.query(sql,args),release:()=>{}})},torneoId:T,equipoId:made.equipo.id,actor:{id:actor}});
  assert.equal(confirmed.ok,true);assert.equal(confirmed.inscripcion_estado,'confirmado');
  assert.equal((await f.db.query('select inscripcion_estado from public.equipos where id=$1',[made.equipo.id])).rows[0].inscripcion_estado,'confirmado');
 }finally{await f.db.close();}
});

test('closed QA registration window blocks team creation before any insert',async()=>{
 const f=await fixture();
 try{
  await f.db.exec("create or replace function public.qa_refresh_registration_window(bigint) returns jsonb language sql as $$ select '{\"modo\":\"abierta\",\"estado\":\"cerrada\",\"permite_inscripcion\":false}'::jsonb $$");
  await assert.rejects(()=>f.store.createTeam({actorId:actor,torneoId:T,body:body(50)}),e=>e.status===409&&e.code==='REGISTRATION_CLOSED');
  assert.equal((await f.db.query('select count(*)::int n from public.equipos where torneo_id=$1',[T])).rows[0].n,0);
 }finally{await f.db.close();}
});


test('body-supplied companion user_id is stripped and a canceled team does not block reentry',async()=>{
 const f=await fixture();
 try{
  await f.db.query("insert into public.equipos(torneo_id,sede_id,nombre,creador_id,jugadores,cupo_maximo,equipo_abierto,tipo_equipo,inscripcion_estado,cancelado_at) values($1,4,'Cancelado',$2,$3::jsonb,2,false,'cerrado','confirmado',now())",[T,actor,JSON.stringify([{id:actor,user_id:actor,nombre:'Ana'}])]);
  const canceledTeam=(await f.db.query('select id from public.equipos where torneo_id=$1 and cancelado_at is not null limit 1',[T])).rows[0];
  const oldParticipant=(await f.db.query("insert into public.torneo_participantes(torneo_id,sede_id,nombre,tipo_identidad,origen,creado_por,linked_user_id,estado_vinculacion) values($1,4,'Ana','cuenta','cuenta',$2,$2,'vinculado') returning id",[T,actor])).rows[0];
  await f.db.query('insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id) values($1,$2,$3,$4)',[T,oldParticipant.id,canceledTeam.id,actor]);
  const made=await f.store.createTeam({actorId:actor,torneoId:T,body:{...body(60),jugadores:[{id:actor,nombre:'Ana',estado:'confirmado'},{user_id:other,participante_id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',nombre:'Invitado',estado:'pendiente'}]}});
  assert.equal(made.ok,true);
  const guest=(await f.db.query("select linked_user_id,tipo_identidad,origen,estado_vinculacion from public.torneo_participantes where torneo_id=$1 and tipo_identidad='generico'",[T])).rows[0];
  assert.equal(guest.linked_user_id,null);assert.equal(guest.tipo_identidad,'generico');assert.equal(guest.origen,'capitan');assert.equal(guest.estado_vinculacion,'sin_cuenta');
  const row=(await f.db.query('select jugadores from public.equipos where id=$1',[made.equipo.id])).rows[0];
  assert.equal(row.jugadores[1].user_id,null);assert.notEqual(row.jugadores[1].participante_id,'dddddddd-dddd-4ddd-8ddd-dddddddddddd');assert.equal(row.jugadores[1].id,undefined);
 }finally{await f.db.close();}
});

test('an idempotent replay is returned before the current capacity check',async()=>{
 const f=await fixture();
 try{
  const made=await f.store.createTeam({actorId:actor,torneoId:T,body:body(70)});
  await f.db.query('update public.torneos set cupos_maximos=1 where id=$1',[T]);
  const replay=await f.store.createTeam({actorId:actor,torneoId:T,body:body(70)});
  assert.equal(replay.idempotent,true);assert.equal(replay.equipo.id,made.equipo.id);
 }finally{await f.db.close();}
});

test('manual enrollment rejects free prices, closed windows, started tournaments and terminal states without mutation',async()=>{
 const f=await fixture();
 try{
  const made=await f.store.createTeam({actorId:actor,torneoId:T,body:body(80)});
  const run=n=>f.store.markManual({actorId:actor,torneoId:T,equipoId:made.equipo.id,body:{request_id:req(n)}});
  await assert.rejects(()=>run(81),e=>e.code==='TEAM_MANUAL_PRICE_REQUIRED');
  await f.db.query('update public.torneos set inscripcion_monto=1000 where id=$1',[T]);
  await f.db.exec("create or replace function public.qa_refresh_registration_window(bigint) returns jsonb language sql as $$ select '{\"modo\":\"abierta\",\"estado\":\"cerrada\",\"permite_inscripcion\":false}'::jsonb $$");
  await assert.rejects(()=>run(82),e=>e.code==='REGISTRATION_CLOSED');
  await f.db.exec('create or replace function public.qa_refresh_registration_window(bigint) returns jsonb language sql as $$ select null::jsonb $$');
  await f.db.query("update public.torneos set estado='en_curso' where id=$1",[T]);
  await assert.rejects(()=>run(83),e=>e.code==='TEAM_TOURNAMENT_NOT_OPEN');
  await f.db.query("update public.torneos set estado='inscripcion' where id=$1",[T]);
  await f.db.query("update public.equipos set inscripcion_estado='rechazado' where id=$1",[made.equipo.id]);
  await assert.rejects(()=>run(84),e=>e.code==='TEAM_MANUAL_STATE_INVALID');
  assert.equal((await f.db.query('select inscripcion_estado from public.equipos where id=$1',[made.equipo.id])).rows[0].inscripcion_estado,'rechazado');
  assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones where accion=$1',['equipo_inscripcion_manual'])).rows[0].n,0);
 } finally {await f.db.close();}
});
