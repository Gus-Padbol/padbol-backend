import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createPlayerLightningPlaceStore} from './playerLightningPlaceQa.js';

const actorA='00000000-0000-4000-8000-000000000001';
const actorB='00000000-0000-4000-8000-000000000002';
const reqA='dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const reqB='dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
const T=10;

test('PostgreSQL multi-connection race: two players cannot take the last lightning place',{timeout:60000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'qa697-lightning-place-'));const port=30000+Math.floor(Math.random()*20000);let running=false,client,poolA,poolB;
 try{
  execFileSync('initdb',['-D',join(dir,'data'),'-A','trust','--no-locale'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-F -h '' -k ${dir} -p ${port}`,'-w','start'],{stdio:'ignore'});running=true;
  const cfg={host:dir,port,user:userInfo().username,database:'postgres'};client=new pg.Client(cfg);await client.connect();
  await client.query(`
   create table public.sedes(id bigint primary key,nombre text,alta_estado text,provisoria_hasta timestamptz,tipo_sede text,licencia_activa boolean);
   create table public.qa_torneo_relampago(torneo_id bigint primary key,sede_id bigint,equipos_count integer,modo text);
   create table public.qa_torneo_relampago_claims(id uuid primary key,user_id uuid,estado text,torneo_id bigint);
   create table public.torneos(id bigint primary key,sede_id bigint,estado text,es_prueba boolean,nivel_torneo text,deporte text,modalidad_plantel text,formato_equipo text,plan_nations jsonb);
   create table public.torneo_participantes(id uuid primary key,torneo_id bigint,linked_user_id uuid,tipo_identidad text,nombre text,estado_vinculacion text,unique(torneo_id,linked_user_id));
   create table public.torneo_participante_equipos(torneo_id bigint,participante_id uuid,equipo_id bigint,cuenta_user_id uuid,primary key(torneo_id,participante_id));
   create table public.torneo_participante_operaciones(torneo_id bigint,request_id uuid,actor_id uuid,accion text,payload jsonb,receipt jsonb,primary key(torneo_id,request_id));
   create table public.jugadores_perfil(user_id uuid primary key,nombre text);
   create table public.partidos(id bigint primary key,torneo_id bigint,equipo_a_id bigint,equipo_b_id bigint,estado text,resultado jsonb,ganador_equipo_id bigint);
   create table public.torneo_partido_participacion(partido_id bigint,torneo_id bigint);
   insert into public.sedes values(4,'Sede QA',null,null,'reservable',true);
   insert into public.qa_torneo_relampago values(${T},4,2,'relampago');
   insert into public.torneos values(${T},4,'planificacion',true,'club_no_oficial','padbol','dobles','dobles',null);
   insert into public.jugadores_perfil values('${actorA}','Racer A'),('${actorB}','Racer B');
   insert into public.torneo_participantes values
    ('aaaaaaaa-0000-4000-8000-000000000001',${T},'11111111-1111-4111-8111-111111111111','generico','Manager One','vinculado'),
    ('aaaaaaaa-0000-4000-8000-000000000002',${T},'22222222-2222-4222-8222-222222222222','generico','Manager Two','vinculado'),
    ('aaaaaaaa-0000-4000-8000-000000000003',${T},'33333333-3333-4333-8333-333333333333','generico','Manager Three','vinculado'),
    ('aaaaaaaa-0000-4000-8000-000000000004',${T},null,'plaza_pendiente','','sin_cuenta');
   insert into public.torneo_participante_equipos values
    (${T},'aaaaaaaa-0000-4000-8000-000000000001',1,'11111111-1111-4111-8111-111111111111'),
    (${T},'aaaaaaaa-0000-4000-8000-000000000002',1,'22222222-2222-4222-8222-222222222222'),
    (${T},'aaaaaaaa-0000-4000-8000-000000000003',2,'33333333-3333-4333-8333-333333333333'),
    (${T},'aaaaaaaa-0000-4000-8000-000000000004',2,null);
  `);
  poolA=new pg.Pool({...cfg,max:1});poolB=new pg.Pool({...cfg,max:1});
  const storeA=createPlayerLightningPlaceStore(poolA),storeB=createPlayerLightningPlaceStore(poolB);
  const results=await Promise.allSettled([
   storeA.reserve({actorId:actorA,torneoId:T,body:{request_id:reqA}}),
   storeB.reserve({actorId:actorB,torneoId:T,body:{request_id:reqB}}),
  ]);
  const fulfilled=results.filter(row=>row.status==='fulfilled');
  const rejected=results.filter(row=>row.status==='rejected');
  assert.equal(fulfilled.length,1,JSON.stringify(results.map(row=>row.status==='fulfilled'?'ok':row.reason?.message)));
  assert.equal(rejected.length,1);
  assert.equal(rejected[0].reason.status,409);
  const linked=(await client.query('select count(*)::int as n from public.torneo_participantes where torneo_id=$1 and linked_user_id is not null',[T])).rows[0].n;
  const ops=(await client.query('select count(*)::int as n from public.torneo_participante_operaciones where torneo_id=$1',[T])).rows[0].n;
  assert.equal(linked,4);assert.equal(ops,1);
 }finally{
  if(poolA)await poolA.end().catch(()=>{});
  if(poolB)await poolB.end().catch(()=>{});
  if(client)await client.end().catch(()=>{});
  if(running)execFileSync('pg_ctl',['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'ignore'});
  await rm(dir,{recursive:true,force:true});
 }
});
