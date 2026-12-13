import test from 'node:test';import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';import{PGlite}from'@electric-sql/pglite';
test('real allocator preserves exact court and frozen own marker while releasing suspended opponents',async()=>{
 const db=new PGlite();try{
 for(const path of ['sql/tests/20261016_tournament_planning_bootstrap.sql','sql/tests/20261019_marker_context_bootstrap.sql'])await db.exec(await readFile(path,'utf8'));
 await db.exec(`ALTER TABLE scoreboard_partidos ADD COLUMN reserva_id bigint,ADD COLUMN partido_abierto_id uuid;CREATE TABLE partidos_abiertos(id uuid,reserva_id bigint);CREATE TABLE scoreboard_linked_suspend_candidate(scoreboard_id uuid,booking_id bigint,open_id uuid);CREATE TABLE torneo_partidos_programacion(partido_id bigint,court_id bigint,inicio timestamptz,duration_minutes integer);UPDATE torneos SET estado='en_curso' WHERE id=901;INSERT INTO partidos(id,torneo_id,sede_id,equipo_a_id,equipo_b_id,estado)VALUES(73,901,8,1,2,'pendiente');`);
 await db.exec(await readFile('sql/tests/20261213_tournament_allocator_qa_baseline.sql','utf8'));
 const call=(actor='11111111-1111-4111-8111-111111111111',court=14)=>db.query(`SELECT preparar_marcador_antes_ocupacion_candidate(901,73,'${actor}',${court}) result`);
 await db.exec("INSERT INTO scoreboard_partidos(id,sede_id,cancha,estado)VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',8,'2','suspendido')");
 await assert.rejects(call(),e=>e.code==='23505');
 await db.exec(await readFile('sql/20261213230000_tournament_suspended_court.sql','utf8'));
 assert.equal((await call()).rows[0].result.cancha,'2');assert.equal((await db.query('SELECT cancha_id,cancha,fecha_hora FROM partidos WHERE id=73')).rows[0].cancha_id,14);
 for(const state of ['pendiente','en_curso']){await db.exec(`UPDATE scoreboard_partidos SET estado='${state}'`);await assert.rejects(call(),e=>e.code==='23505');}
 await db.exec("UPDATE scoreboard_partidos SET estado='suspendido'");await assert.rejects(call('99999999-9999-4999-8999-999999999999'),e=>e.code==='42501');
 await db.exec("INSERT INTO scoreboard_partidos(id,sede_id,cancha,estado,partido_torneo_id,torneo_id)VALUES('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',8,'1','en_curso',73,901)");await assert.rejects(call(),e=>e.code==='55000');
 assert.equal((await db.query("SELECT estado FROM scoreboard_partidos WHERE id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'")).rows[0].estado,'suspendido');
 }finally{await db.close();}
});
