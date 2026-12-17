import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createQaTeamJoinStore,normalizeTeamJoinRequest,normalizeTeamCompleteNotice} from './qaTeamJoin.js';

const creator='11111111-1111-4111-8111-111111111111';
const actor='22222222-2222-4222-8222-222222222222';
const partner='33333333-3333-4333-8333-333333333333';
const outsider='44444444-4444-4444-8444-444444444444';
const teamId=55,torneoId=10;
const req=(n)=>`eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12,'0')}`;

async function fixture({open=true,torneoState='inscripcion',esPrueba=true,teamPlayers=null,teamRequests=null,profile=null,canceladoAt=null}={}){
 const db=new PGlite();
 await db.exec(`
  create schema auth;
  create table auth.users(id uuid primary key);
  create table public.torneos(id bigint primary key,estado text,es_prueba boolean);
  create table public.equipos(id bigint primary key,torneo_id bigint,nombre text,creador_id uuid,equipo_abierto boolean,cupo_maximo integer,jugadores jsonb default '[]'::jsonb,solicitudes jsonb default '[]'::jsonb,updated_at timestamptz default now(),cancelado_at timestamptz);
  create table public.jugadores_perfil(user_id uuid primary key,nombre text,apellido text);
  create table public.notificaciones(id bigserial primary key,user_id uuid,tipo text,titulo text,mensaje text,leida boolean default false,link text);
  create table public.torneo_participante_operaciones(torneo_id bigint,request_id uuid,actor_id uuid,accion text,payload jsonb,receipt jsonb,primary key(torneo_id,request_id));
  insert into public.torneos values(${torneoId},'${torneoState}',${esPrueba});
  insert into public.torneos values(11,'inscripcion',true);
  insert into auth.users values('${creator}'),('${actor}'),('${partner}'),('${outsider}');
  insert into public.jugadores_perfil values('${creator}','Creador','Uno'),('${actor}','Jugador','Dos'),('${partner}','Compañero','Tres'),('${outsider}','Otro','Cuatro');
 `);
 await db.query(`insert into public.equipos(id,torneo_id,nombre,creador_id,equipo_abierto,cupo_maximo,jugadores,solicitudes,cancelado_at) values
   ($1,$2,'Equipo QA','${creator}',${open},2,$3::jsonb,$4::jsonb,$5)`,[teamId,torneoId,JSON.stringify(teamPlayers??[{id:creator,nombre:'Creador',estado:'confirmado'}]),JSON.stringify(teamRequests??[{id:'99999999-9999-4999-8999-999999999999',nombre:'Solicitud vieja',email:'private@example.invalid',estado:'pendiente'}]),canceladoAt]);
 const client={query:(sql,args)=>db.query(sql,args),release:()=>{}};
 const store=createQaTeamJoinStore({connect:async()=>client});
 return {db,store};
}

test('normalizers reject actor/recipient injection and non-boolean scope fields',()=>{
 assert.deepEqual(normalizeTeamJoinRequest({request_id:req(1)}),{request_id:req(1)});
 for(const body of [null,{}, {request_id:'bad'},{request_id:req(1),actor_id:actor},{request_id:req(1),equipo_id:teamId}])assert.throws(()=>normalizeTeamJoinRequest(body),e=>e.status===400&&e.code==='TEAM_JOIN_REQUEST_INVALID');
 assert.deepEqual(normalizeTeamCompleteNotice({equipo_id:55,torneo_id:10}),{equipo_id:55,torneo_id:10});
 for(const body of [null,{}, {equipo_id:55},{equipo_id:55,torneo_id:10,actor_id:actor},{equipo_id:0,torneo_id:10}])assert.throws(()=>normalizeTeamCompleteNotice(body),e=>e.status===400&&e.code==='TEAM_COMPLETE_NOTICE_REQUEST_INVALID');
});

test('join appends one pending request without changing players, exposing only own safe readback, and notifies creator once',async()=>{
 const f=await fixture();
 try{
  const out=await f.store.requestJoin({actorId:actor,actorEmail:'actor@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(1)}});
  assert.equal(out.ok,true);assert.equal(out.request_id,req(1));assert.equal(out.solicitud.estado,'pendiente');assert.equal(out.notice.recorded,true);assert.equal(out.notice.channel,'in_app');assert.equal(out.notice.human_read,'NOT_VERIFIED');
  assert.equal(JSON.stringify(out).includes('private@example.invalid'),false);assert.equal(JSON.stringify(out).includes('email'),false);
  const team=(await f.db.query('select jugadores,solicitudes from public.equipos where id=$1',[teamId])).rows[0];
  assert.equal(team.jugadores.length,1);assert.equal(team.solicitudes.length,2);assert.equal(team.solicitudes[1].estado,'pendiente');assert.equal(team.solicitudes[1].email,undefined);assert.equal(team.solicitudes[0].email,'private@example.invalid');
  const notifications=(await f.db.query('select user_id,tipo,titulo,mensaje from public.notificaciones where user_id=$1',[creator])).rows;
  assert.equal(notifications.length,1);assert.equal(notifications[0].tipo,'solicitud_equipo_recibida');
  const ops=(await f.db.query('select actor_id,accion from public.torneo_participante_operaciones where torneo_id=$1',[torneoId])).rows;assert.equal(ops.length,1);assert.equal(ops[0].actor_id,actor);assert.equal(ops[0].accion,'equipo_solicitud_union');
  const own=await f.store.readOwn({actorId:actor,actorEmail:'actor@example.invalid',torneoId,equipoId:teamId});
  assert.equal(own.solicitud.request_id,req(1));assert.equal(JSON.stringify(own).includes('private@example.invalid'),false);assert.equal(JSON.stringify(own).includes('Solicitud vieja'),false);
  const no=await f.store.readOwn({actorId:outsider,actorEmail:'other@example.invalid',torneoId,equipoId:teamId});assert.equal(no.solicitud,null);
 }finally{await f.db.close();}
});

test('same request replays and a second request from the same actor does not append or notify twice',async()=>{
 const f=await fixture();
 try{
  const first=await f.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(2)}});
  const replay=await f.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(2)}});
  assert.equal(replay.idempotent,true);assert.equal(replay.request_id,first.request_id);
  const second=await f.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(3)}});
  assert.equal(second.already_requested,true);assert.equal(second.solicitud.request_id,req(2));
  const team=(await f.db.query('select solicitudes from public.equipos where id=$1',[teamId])).rows[0];
  assert.equal(team.solicitudes.length,2);assert.equal((await f.db.query('select count(*)::int as n from public.notificaciones'))[0]?.rows?.[0]?.n??(await f.db.query('select count(*)::int as n from public.notificaciones')).rows[0].n,1);
  assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participante_operaciones')).rows[0].n,1);
 }finally{await f.db.close();}
});

test('member, another active team and full/closed/non-QA teams are rejected before a request is appended',async()=>{
 const member=await fixture({teamPlayers:[{id:creator,estado:'confirmado'},{id:actor,estado:'confirmado'}]});
 try{await assert.rejects(()=>member.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(4)}}),e=>e.status===409&&e.code==='TEAM_MEMBER_OR_OTHER_TEAM');}finally{await member.db.close();}
 const other=await fixture();
 try{await other.db.query("insert into public.equipos(id,torneo_id,nombre,creador_id,equipo_abierto,cupo_maximo,jugadores,solicitudes) values(56,$1,'Otro',$2,true,2,$3::jsonb,'[]'::jsonb)",[torneoId,creator,JSON.stringify([{id:actor}])]);await assert.rejects(()=>other.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(5)}}),e=>e.status===409&&e.code==='TEAM_MEMBER_OR_OTHER_TEAM');}finally{await other.db.close();}
 const full=await fixture({teamPlayers:[{id:creator,estado:'confirmado'},{id:partner,estado:'confirmado'}]});
 try{await assert.rejects(()=>full.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(6)}}),e=>e.status===409&&e.code==='TEAM_FULL');}finally{await full.db.close();}
 const closed=await fixture({open:false});
 try{await assert.rejects(()=>closed.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(7)}}),e=>e.status===409&&e.code==='TEAM_NOT_OPEN');}finally{await closed.db.close();}
 const nonQa=await fixture({esPrueba:false});
 try{await assert.rejects(()=>nonQa.store.requestJoin({actorId:actor,actorEmail:'a@example.invalid',torneoId,equipoId:teamId,body:{request_id:req(8)}}),e=>e.status===409&&e.code==='TEAM_QA_TOURNAMENT_REQUIRED');}finally{await nonQa.db.close();}
});

test('complete-team notice only creator, only real DB confirmed teammates, deduped and without acceptance',async()=>{
 const f=await fixture({teamPlayers:[{id:creator,estado:'confirmado'},{id:partner,estado:'confirmado'},{id:actor,estado:'pendiente'}]});
 try{
  await assert.rejects(()=>f.store.notifyTeamComplete({actorId:partner,equipoId:teamId,torneoId}),e=>e.status===403&&e.code==='TEAM_CREATOR_REQUIRED');
  const first=await f.store.notifyTeamComplete({actorId:creator,equipoId:teamId,torneoId});
  assert.equal(first.ok,true);assert.equal(first.notified,1);assert.equal(first.deduplicated,0);assert.equal(first.notice_scope,'informational_only');assert.equal(first.recipient_acceptance,'NOT_RECORDED');assert.match(first.note,/No se registró aceptación|no acredita aceptación/i);
  const notifications=(await f.db.query('select user_id,tipo,titulo,mensaje from public.notificaciones')).rows;
  assert.deepEqual(notifications.map(row=>row.user_id),[partner]);assert.equal(notifications[0].tipo,'equipo_completo');assert.equal(notifications[0].mensaje,'Tu equipo Equipo QA está completo.');assert.equal(JSON.stringify(notifications).includes('@'),false);
  const second=await f.store.notifyTeamComplete({actorId:creator,equipoId:teamId,torneoId});
  assert.equal(second.notified,0);assert.equal(second.deduplicated,1);assert.equal((await f.db.query('select count(*)::int as n from public.notificaciones')).rows[0].n,1);
  const team=(await f.db.query('select jugadores,creador_id,equipo_abierto from public.equipos where id=$1',[teamId])).rows[0];assert.equal(team.jugadores.length,3);assert.equal(team.creador_id,creator);assert.equal(team.equipo_abierto,true);
 }finally{await f.db.close();}
});

test('cancelled target teams are rejected for read, join and complete-team notice', async () => {
  const f = await fixture({canceladoAt: '2026-12-17T00:00:00Z'});
  try {
    await assert.rejects(() => f.store.readOwn({actorId: actor, actorEmail: 'a@example.invalid', torneoId, equipoId: teamId}), e => e.status === 409 && e.code === 'TEAM_CANCELLED');
    await assert.rejects(() => f.store.requestJoin({actorId: actor, actorEmail: 'a@example.invalid', torneoId, equipoId: teamId, body: {request_id: req(9)}}), e => e.status === 409 && e.code === 'TEAM_CANCELLED');
    await assert.rejects(() => f.store.notifyTeamComplete({actorId: creator, equipoId: teamId, torneoId}), e => e.status === 409 && e.code === 'TEAM_CANCELLED');
    assert.equal((await f.db.query('select count(*)::int as n from public.notificaciones')).rows[0].n, 0);
    assert.equal((await f.db.query('select count(*)::int as n from public.torneo_participante_operaciones')).rows[0].n, 0);
  } finally { await f.db.close(); }
});

test('a cancelled other team roster no longer blocks joining the active open target', async () => {
  const f = await fixture();
  try {
    await f.db.query("insert into public.equipos(id,torneo_id,nombre,creador_id,equipo_abierto,cupo_maximo,jugadores,solicitudes,cancelado_at) values(56,$1,'Equipo cancelado',$2,true,2,$3::jsonb,'[]'::jsonb,'2026-12-17T00:00:00Z')", [torneoId, partner, JSON.stringify([{id: actor, estado: 'confirmado'}])]);
    const out = await f.store.requestJoin({actorId: actor, actorEmail: 'a@example.invalid', torneoId, equipoId: teamId, body: {request_id: req(10)}});
    assert.equal(out.ok, true);
    assert.equal(out.estado, 'pendiente');
  } finally { await f.db.close(); }
});
