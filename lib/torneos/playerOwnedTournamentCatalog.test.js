import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readOwnTournamentCatalogIds} from './playerOwnedTournamentCatalog.js';
const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
test('own catalog includes actual player membership and excludes mere administration, foreign/cancelled teams',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create table equipos(id bigint,torneo_id bigint,creador_id uuid,jugadores jsonb,cancelado_at timestamptz);
  create table torneo_participantes(id uuid,torneo_id bigint,linked_user_id uuid);
  create table torneo_participante_equipos(torneo_id bigint,participante_id uuid,equipo_id bigint,cuenta_user_id uuid);
  insert into equipos values
   (1,10,'${A}','[{"id":"${A}"}]',null),(2,20,'${B}','[{"user_id":"${A}"}]',null),
   (3,30,'${B}','[{"email":"ANA@EXAMPLE.INVALID"}]',null),
   (4,40,'${B}','[]',null),(5,50,'${A}','[]',now()),
   (6,60,'${B}','[{"id":"${B}"}]',null),(7,20,'${A}','[{"id":"${A}"}]',null),(8,80,'${B}','{}',null),(9,90,'${A}','[]',null);
  insert into torneo_participantes values('${A}',40,'${A}');
  insert into torneo_participante_equipos values(40,'${A}',4,'${A}');`);
  assert.deepEqual(await readOwnTournamentCatalogIds(db,{id:A,email:'ana@example.invalid'}),[10,20,30,40]);
  assert.deepEqual(await readOwnTournamentCatalogIds(db,{id:A}),[10,20,40]);
 }finally{await db.close()}
});
test('own catalog rejects a missing or malformed actor before database reads',async()=>{
 let reads=0;const pool={query:async()=>{reads++;return{rows:[]}}};
 await assert.rejects(readOwnTournamentCatalogIds(pool,{}),e=>e.status===401);
 await assert.rejects(readOwnTournamentCatalogIds(pool,{id:'not-an-actor'}),e=>e.status===401);
 assert.equal(reads,0);
});
