import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createQaTeamJoinStore} from './qaTeamJoin.js';

const creator='11111111-1111-4111-8111-111111111111';
const actorA='22222222-2222-4222-8222-222222222221';
const actorB='22222222-2222-4222-8222-222222222222';
const reqA='11111111-2222-4333-8444-555555555551';
const reqB='11111111-2222-4333-8444-555555555552';
const T=10,E=55;

test('PostgreSQL two-connection race: concurrent join requests both append without lost solicitudes',{timeout:60000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'qa697-team-join-'));const port=30000+Math.floor(Math.random()*20000);let running=false,client,poolA,poolB;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};client=new pg.Client(cfg);await client.connect();
  await client.query(`
   create schema auth;
   create table auth.users(id uuid primary key);
   create table public.torneos(id bigint primary key,estado text,es_prueba boolean);
   create table public.equipos(id bigint primary key,torneo_id bigint,nombre text,creador_id uuid,equipo_abierto boolean,cupo_maximo integer,jugadores jsonb default '[]'::jsonb,solicitudes jsonb default '[]'::jsonb,updated_at timestamptz default now(),cancelado_at timestamptz);
   create table public.jugadores_perfil(user_id uuid primary key,nombre text,apellido text);
   create table public.notificaciones(id bigserial primary key,user_id uuid,tipo text,titulo text,mensaje text,leida boolean default false,link text);
   create table public.torneo_participante_operaciones(torneo_id bigint,request_id uuid,actor_id uuid,accion text,payload jsonb,receipt jsonb,primary key(torneo_id,request_id));
   insert into public.torneos values(${T},'inscripcion',true);
   insert into auth.users values('${creator}'),('${actorA}'),('${actorB}');
   insert into public.jugadores_perfil values('${creator}','Creador','Uno'),('${actorA}','Jugador','A'),('${actorB}','Jugador','B');
   insert into public.equipos values(${E},${T},'Equipo QA','${creator}',true,2,'[{"id":"${creator}","estado":"confirmado"}]'::jsonb,'[{"id":"99999999-9999-4999-8999-999999999999","nombre":"Vieja","estado":"pendiente"}]'::jsonb,now(),null);
  `);
  poolA=new pg.Pool({...cfg,max:1});poolB=new pg.Pool({...cfg,max:1});
  const storeA=createQaTeamJoinStore(poolA),storeB=createQaTeamJoinStore(poolB);
  const results=await Promise.allSettled([
   storeA.requestJoin({actorId:actorA,actorEmail:'a@example.invalid',torneoId:T,equipoId:E,body:{request_id:reqA}}),
   storeB.requestJoin({actorId:actorB,actorEmail:'b@example.invalid',torneoId:T,equipoId:E,body:{request_id:reqB}}),
  ]);
  assert.equal(results.filter(row=>row.status==='fulfilled').length,2,JSON.stringify(results.map(row=>row.status==='fulfilled'?'ok':row.reason?.message)));
  const team=(await client.query('select jsonb_array_length(solicitudes)::int n from public.equipos where id=$1',[E])).rows[0];
  const ops=(await client.query('select count(*)::int n from public.torneo_participante_operaciones where torneo_id=$1',[T])).rows[0];
  const notices=(await client.query('select count(*)::int n from public.notificaciones where tipo=$1',['solicitud_equipo_recibida'])).rows[0];
  assert.equal(team.n,3);assert.equal(ops.n,2);assert.equal(notices.n,2);
 }finally{
  if(poolA)await poolA.end().catch(()=>{});
  if(poolB)await poolB.end().catch(()=>{});
  if(client)await client.end().catch(()=>{});
  if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});
  await rm(dir,{recursive:true,force:true});
 }
});
