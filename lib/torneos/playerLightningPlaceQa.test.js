import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {
  createPlayerLightningPlaceStore,
  normalizePlayerLightningPlaceRequest,
} from './playerLightningPlaceQa.js';

const actor='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';
const request=(n)=>`bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12,'0')}`;
const tournamentId=10;

async function fixture(){
 const db=new PGlite();
 await db.exec(`
  create table public.sedes(id bigint primary key,nombre text,alta_estado text,provisoria_hasta timestamptz,tipo_sede text,licencia_activa boolean);
  create table public.qa_torneo_relampago(torneo_id bigint primary key,sede_id bigint,equipos_count integer,modo text);
  create table public.torneos(id bigint primary key,sede_id bigint,estado text,es_prueba boolean,nivel_torneo text,deporte text,modalidad_plantel text,formato_equipo text,plan_nations jsonb);
  create table public.torneo_participantes(id uuid primary key,torneo_id bigint,linked_user_id uuid,tipo_identidad text,nombre text,estado_vinculacion text,unique(torneo_id,linked_user_id));
  create table public.torneo_participante_equipos(torneo_id bigint,participante_id uuid,equipo_id bigint,cuenta_user_id uuid,primary key(torneo_id,participante_id));
  create table public.torneo_participante_operaciones(torneo_id bigint,request_id uuid,actor_id uuid,accion text,payload jsonb,receipt jsonb,primary key(torneo_id,request_id));
  create table public.jugadores_perfil(user_id uuid primary key,nombre text);
  create table public.qa_torneo_relampago_claims(id uuid primary key default gen_random_uuid(),torneo_id bigint,participante_id uuid,user_id uuid,request_id uuid,estado text);
  create table public.partidos(id bigint primary key,torneo_id bigint,equipo_a_id bigint,equipo_b_id bigint,estado text,resultado jsonb,ganador_equipo_id bigint);
  create table public.torneo_partido_participacion(partido_id bigint,torneo_id bigint);
  insert into public.sedes values(4,'Sede QA',null,null,'reservable',true);
  insert into public.qa_torneo_relampago values(${tournamentId},4,2,'relampago');
  insert into public.torneos values(${tournamentId},4,'planificacion',true,'club_no_oficial','padbol','dobles','dobles',null);
  insert into public.jugadores_perfil values('${actor}','Ana QA'),('${other}','Beto QA'),('11111111-1111-4111-8111-111111111111','Caro QA'),('22222222-2222-4222-8222-222222222222','Dani QA');
  insert into public.torneo_participantes(id,torneo_id,linked_user_id,tipo_identidad,nombre,estado_vinculacion) values
   ('aaaaaaaa-0000-4000-8000-000000000001',${tournamentId},null,'plaza_pendiente','','sin_cuenta'),
   ('aaaaaaaa-0000-4000-8000-000000000002',${tournamentId},null,'plaza_pendiente','','sin_cuenta'),
   ('aaaaaaaa-0000-4000-8000-000000000003',${tournamentId},null,'plaza_pendiente','','sin_cuenta'),
   ('aaaaaaaa-0000-4000-8000-000000000004',${tournamentId},null,'plaza_pendiente','','sin_cuenta');
  insert into public.torneo_participante_equipos values
   (${tournamentId},'aaaaaaaa-0000-4000-8000-000000000001',1,null),
   (${tournamentId},'aaaaaaaa-0000-4000-8000-000000000002',1,null),
   (${tournamentId},'aaaaaaaa-0000-4000-8000-000000000003',2,null),
   (${tournamentId},'aaaaaaaa-0000-4000-8000-000000000004',2,null);
 `);
 const queries=[];const client={query:(sql,args)=>{queries.push(String(sql));return db.query(sql,args)},release:()=>{}};
 const store=createPlayerLightningPlaceStore({connect:async()=>client});
 return {db,store,queries};
}

test('normalizer accepts only a UUID request body; actor/tournament cannot be supplied in body',()=>{
 assert.deepEqual(normalizePlayerLightningPlaceRequest({request_id:request(1)}),{request_id:request(1)});
 for(const body of [null,{}, {request_id:'bad'},{request_id:request(1),actor_id:actor},{request_id:request(1),action:'reservar'}])assert.throws(()=>normalizePlayerLightningPlaceRequest(body),e=>e.status===400&&e.code==='LIGHTNING_PLACE_REQUEST_INVALID');
});

test('player reserves one real placeholder, capacity/cupo is based on teams*places, and audit/ownership persist',async()=>{
 const f=await fixture();
 try{
  const before=await f.store.read({actorId:actor,torneoId:tournamentId});
  assert.equal(before.capacity,4);assert.equal(before.reserved,0);assert.equal(before.can_reserve,true);assert.equal(before.reserved_by_me,false);
  const out=await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(1)}});
  assert.equal(out.action,'reservar');assert.equal(out.participante_id,'aaaaaaaa-0000-4000-8000-000000000001');assert.equal(out.equipo_id,1);assert.equal(out.reserved,1);assert.equal(out.available,3);assert.equal(out.idempotent,false);
  const row=(await f.db.query("select p.linked_user_id,p.tipo_identidad,p.nombre,p.estado_vinculacion,pe.cuenta_user_id from public.torneo_participantes p join public.torneo_participante_equipos pe on pe.participante_id=p.id where p.id=$1",[out.participante_id])).rows[0];
  assert.deepEqual(row,{linked_user_id:actor,tipo_identidad:'generico',nombre:'Ana QA',estado_vinculacion:'vinculado',cuenta_user_id:actor});
  const op=(await f.db.query('select actor_id,accion,payload,receipt from public.torneo_participante_operaciones where torneo_id=$1 and request_id=$2',[tournamentId,request(1)])).rows[0];
  assert.equal(op.actor_id,actor);assert.equal(op.accion,'relampago_reservar_plaza');assert.equal(op.payload.accion,'reservar');assert.equal(op.receipt.recorded,undefined);assert.equal(op.receipt.reserved,1);
 }finally{await f.db.close();}
});

test('same request replays; new request from the same owner is idempotent and never consumes a second place',async()=>{
 const f=await fixture();
 try{
  const first=await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(1)}});
  const again=await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(1)}});
  assert.equal(again.idempotent,true);assert.equal(again.participante_id,first.participante_id);assert.equal(again.ok,true); 
  const second=await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(2)}});
  assert.equal(second.already_reserved,true);assert.equal(second.participante_id,first.participante_id);
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participante_operaciones where torneo_id=$1',[tournamentId])).rows[0].n,1);
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participantes where torneo_id=$1 and linked_user_id=$2',[tournamentId,actor])).rows[0].n,1);
 }finally{await f.db.close();}
});

test('capacity is enforced across distinct players; fifth player cannot take a nonexistent fifth place',async()=>{
 const f=await fixture();
 try{
  const users=[actor,other,'11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];
  for(const [i,user] of users.entries())assert.equal((await f.store.reserve({actorId:user,torneoId:tournamentId,body:{request_id:request(10+i)}})).reserved,i+1);
  const fifth='33333333-3333-4333-8333-333333333333';await f.db.query("insert into public.jugadores_perfil values($1,'Eva QA')",[fifth]);
  await assert.rejects(()=>f.store.reserve({actorId:fifth,torneoId:tournamentId,body:{request_id:request(20)}}),e=>e.status===409&&e.code==='LIGHTNING_FULL');
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participantes where torneo_id=$1 and linked_user_id is not null',[tournamentId])).rows[0].n,4);
 }finally{await f.db.close();}
});

test('owner can release before start without DELETE and audit history remains; another actor cannot release it',async()=>{
 const f=await fixture();
 try{
  const made=await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(30)}});
  await assert.rejects(()=>f.store.release({actorId:other,torneoId:tournamentId,body:{request_id:request(31)}}),e=>e.status===409&&e.code==='LIGHTNING_NOT_RESERVED');
  const out=await f.store.release({actorId:actor,torneoId:tournamentId,body:{request_id:request(32)}});
  assert.equal(out.released,true);assert.equal(out.reserved,0);assert.equal(out.participante_id,made.participante_id);
  const row=(await f.db.query('select linked_user_id,tipo_identidad,nombre,estado_vinculacion from public.torneo_participantes where id=$1',[made.participante_id])).rows[0];
  assert.deepEqual(row,{linked_user_id:null,tipo_identidad:'plaza_pendiente',nombre:'',estado_vinculacion:'sin_cuenta'});
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participantes where torneo_id=$1',[tournamentId])).rows[0].n,4);
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participante_operaciones where torneo_id=$1',[tournamentId])).rows[0].n,2);
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participantes where torneo_id=$1 and id=$2',[tournamentId,made.participante_id])).rows[0].n,1);
 }finally{await f.db.close();}
});

test('release is blocked once a match/result activity exists and after tournament start; read stays truthful',async()=>{
 const f=await fixture();
 try{
  await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(40)}});
  await f.db.query("insert into public.partidos(id,torneo_id,equipo_a_id,equipo_b_id,estado,resultado,ganador_equipo_id) values(1,$1,1,2,'finalizado','{}'::jsonb,1)",[tournamentId]);
  const blocked=await f.store.read({actorId:actor,torneoId:tournamentId});assert.equal(blocked.can_release,false);assert.equal(blocked.activity_present,true);
  await assert.rejects(()=>f.store.release({actorId:actor,torneoId:tournamentId,body:{request_id:request(41)}}),e=>e.status===409&&e.code==='LIGHTNING_RELEASE_BLOCKED');
  await f.db.query("update public.torneos set estado='en_curso' where id=$1",[tournamentId]);
  await assert.rejects(()=>f.store.reserve({actorId:other,torneoId:tournamentId,body:{request_id:request(42)}}),e=>e.status===409&&e.code==='LIGHTNING_NOT_OPEN');
 }finally{await f.db.close();}
});

test('non-lightning or non-QA tournaments never receive a place contract',async()=>{
 const f=await fixture();
 try{
  await f.db.query("update public.torneos set es_prueba=false where id=$1",[tournamentId]);
  await assert.rejects(()=>f.store.read({actorId:actor,torneoId:tournamentId}),e=>e.status===409&&e.code==='LIGHTNING_QA_EVENT_REQUIRED');
  await f.db.query("update public.torneos set es_prueba=true where id=$1",[tournamentId]);
  await f.db.query("delete from public.qa_torneo_relampago where torneo_id=$1",[tournamentId]);
  await assert.rejects(()=>f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(50)}}),e=>e.status===404&&e.code==='LIGHTNING_NOT_FOUND');
 }finally{await f.db.close();}
});


test('a pending admin claim prevents a second self-service reservation for that actor',async()=>{
 const f=await fixture();
 try{
  await f.db.query("insert into public.qa_torneo_relampago_claims(torneo_id,participante_id,user_id,request_id,estado) values($1,'aaaaaaaa-0000-4000-8000-000000000001',$2,$3,'pendiente')",[tournamentId,actor,request(60)]);
  await assert.rejects(()=>f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(61)}}),e=>e.status===409&&e.code==='LIGHTNING_CLAIM_PENDING');
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participantes where torneo_id=$1 and linked_user_id is not null',[tournamentId])).rows[0].n,0);
 }finally{await f.db.close();}
});

test('reserve/release lock the tournament row and selected place, and use no destructive DELETE',async()=>{
 const f=await fixture();
 try{
  await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(70)}});
  await f.store.release({actorId:actor,torneoId:tournamentId,body:{request_id:request(71)}});
  assert.ok(f.queries.some(sql=>/for update of t,l/i.test(sql)),'tournament row must be locked');
  assert.ok(f.queries.some(sql=>/for update of p/i.test(sql)),'place row must be locked');
  assert.equal(f.queries.some(sql=>/\bdelete\b/i.test(sql)),false);
 }finally{await f.db.close();}
});

test('manager-assigned preexisting place cannot be released by the player without a self-service reservation audit',async()=>{
 const f=await fixture();
 try{
  await f.db.query("update public.torneo_participantes set linked_user_id=$1,tipo_identidad='generico',nombre='Manager Assigned',estado_vinculacion='vinculado' where id='aaaaaaaa-0000-4000-8000-000000000001'",[actor]);
  await f.db.query("update public.torneo_participante_equipos set cuenta_user_id=$1 where participante_id='aaaaaaaa-0000-4000-8000-000000000001'",[actor]);
  await assert.rejects(()=>f.store.release({actorId:actor,torneoId:tournamentId,body:{request_id:request(80)}}),e=>e.status===409&&e.code==='LIGHTNING_RELEASE_UNVERIFIED');
  const row=(await f.db.query("select linked_user_id,tipo_identidad,nombre from public.torneo_participantes where id='aaaaaaaa-0000-4000-8000-000000000001'")).rows[0];
  assert.equal(row.linked_user_id,actor);assert.equal(row.tipo_identidad,'generico');assert.equal(row.nombre,'Manager Assigned');
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participante_operaciones where torneo_id=$1',[tournamentId])).rows[0].n,0);
 }finally{await f.db.close();}
});

test('available counts only real free plaza_pendiente places; an unlinked generic seat still occupies capacity',async()=>{
 const f=await fixture();
 try{
  await f.db.query("update public.torneo_participantes set tipo_identidad='generico',nombre='Manager Generic' where id='aaaaaaaa-0000-4000-8000-000000000001'");
  const before=await f.store.read({actorId:actor,torneoId:tournamentId});
  assert.equal(before.capacity,4);assert.equal(before.reserved,0);assert.equal(before.free_places,3);assert.equal(before.available,3);assert.equal(before.can_reserve,true);
  const reserve=await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(81)}});
  assert.equal(reserve.available,2);
  const generic=(await f.db.query("select linked_user_id,linked_user_id is null as free from public.torneo_participantes where id='aaaaaaaa-0000-4000-8000-000000000001'")).rows[0];
  assert.equal(generic.free,true);
 }finally{await f.db.close();}
});

test('after a manager changes the reserved identity/name/team, self-service release does not touch it',async()=>{
 const f=await fixture();
 try{
  const made=await f.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(82)}});
  await f.db.query("update public.torneo_participantes set nombre='Manager Renamed' where id=$1",[made.participante_id]);
  await assert.rejects(()=>f.store.release({actorId:actor,torneoId:tournamentId,body:{request_id:request(83)}}),e=>e.status===409&&e.code==='LIGHTNING_RELEASE_IDENTITY_CHANGED');
  const row=(await f.db.query('select linked_user_id,nombre,tipo_identidad from public.torneo_participantes where id=$1',[made.participante_id])).rows[0];
  assert.equal(row.linked_user_id,actor);assert.equal(row.nombre,'Manager Renamed');
  const f2=await fixture();
  try{
   const made2=await f2.store.reserve({actorId:actor,torneoId:tournamentId,body:{request_id:request(84)}});
   await f2.db.query('update public.torneo_participante_equipos set equipo_id=2 where participante_id=$1',[made2.participante_id]);
   await assert.rejects(()=>f2.store.release({actorId:actor,torneoId:tournamentId,body:{request_id:request(85)}}),e=>e.status===409&&e.code==='LIGHTNING_RELEASE_IDENTITY_CHANGED');
  }finally{await f2.db.close();}
 }finally{await f.db.close();}
});
