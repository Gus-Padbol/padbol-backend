import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registrarPunto,buildHistorialPuntoSnapshot} from '../utils/scoreboardLogic.js';
import {PGlite} from '@electric-sql/pglite';
const source='11111111-1111-4111-8111-111111111111',admin='00000000-0000-4000-8000-000000000009',other='00000000-0000-4000-8000-000000000008';
test('real Postgres rematch preserves original, idempotency, scoped authorization, copied rules and losing server',async()=>{
 const db=new PGlite();try {
 const fixture=(await readFile('routes/scoreboard.recoveryFunctional.test.js','utf8')).match(/const FIXTURE_SCHEMA_SQL = `([\s\S]*?)`;/)[1];await db.exec(fixture);
 await db.exec(`ALTER TABLE sedes ADD COLUMN timezone text DEFAULT 'UTC';CREATE TABLE reservas(id bigint PRIMARY KEY);CREATE TABLE user_roles(user_id uuid,role text,sede_id bigint);INSERT INTO user_roles VALUES('${admin}','admin_club',9),('${other}','admin_club',8);`);
 await db.exec(await readFile('sql/20261021120000_scoreboard_atomic_mutation.sql','utf8'));
 await db.exec(await readFile('sql/20261212140000_reserva_scoreboard_config.sql','utf8'));
 await db.exec(await readFile('sql/20261213210000_scoreboard_rematch.sql','utf8'));
 await db.query(`INSERT INTO scoreboard_partidos(id,sede_id,cancha,equipo_a_nombre,equipo_b_nombre,estado,sets_a,sets_b,historial_sets,cronometro_segundos,cronometro_pausado) VALUES($1,9,'1','Azul','Rojo','terminado',2,0,'[{"set":1,"a":7,"b":6},{"set":2,"a":6,"b":0}]',245,true)`,[source]);
 const before=(await db.query('select * from scoreboard_partidos where id=$1',[source])).rows[0];
 const call=async actor=>(await db.query('select scoreboard_rematch($1,$2,$3) result',[source,actor,before.updated_at])).rows[0].result;
 assert.equal((await call(other)).status,'forbidden');assert.equal((await db.query('select count(*)::int n from scoreboard_partidos')).rows[0].n,1);
 const created=await call(admin);assert.equal(created.status,'created');assert.notEqual(created.scoreboard_id,source);
 const next=(await db.query('select * from scoreboard_partidos where id=$1',[created.scoreboard_id])).rows[0];assert.equal(next.estado,'pendiente');assert.equal(next.saque_actual,'B');assert.equal(next.equipo_a_nombre,'Azul');assert.equal(next.cronometro_segundos,0);assert.equal(next.reserva_id,null);
 const snapshot=(await db.query('select * from scoreboard_match_config where partido_id=$1',[next.id])).rows[0];assert.equal(snapshot.source_partido_id,source);assert.equal(snapshot.casual_scoring_policy.id,'casual_free_v1');assert.deepEqual(snapshot.rules,{sets:3,games:6,dif2:true,tb:true,third:'set'});
 assert.equal((await call(admin)).scoreboard_id,next.id);assert.equal((await call(admin)).status,'existing');
 assert.deepEqual((await db.query('select * from scoreboard_partidos where id=$1',[source])).rows[0],before);
 const proof={revision:1,reserva_id:null,policy:snapshot.casual_scoring_policy};await db.query('select scoreboard_assert_casual_policy($1,$2)',[next.id,proof]);
 await assert.rejects(db.query('select scoreboard_assert_casual_policy($1,$2)',[next.id,{...proof,policy:{...proof.policy,rules:{...snapshot.rules,sets:1}}}]),/FREE_POLICY_SNAPSHOT_CHANGED/);


 const one='22222222-2222-4222-8222-222222222222';
 await db.exec("INSERT INTO canchas VALUES(12,9,'Cancha2',2);INSERT INTO reservas VALUES(7)");
 await db.query("INSERT INTO scoreboard_partidos(id,sede_id,cancha,reserva_id,equipo_a_nombre,equipo_b_nombre,estado,sets_a,sets_b)VALUES($1,9,'2',7,'Uno','Dos','terminado',0,1)",[one]);
 const oneRules={sets:1,games:6,dif2:false,tb:false,third:'stb'};
 await db.query("INSERT INTO scoreboard_match_config(partido_id,reserva_id,config,rules,casual_scoring_policy,revision,fallback_ab,copied_by)VALUES($1,7,'{}',$2,$3,1,false,$4)",[one,oneRules,{id:'casual_reserva_v1',reserva_id:7,rules:oneRules},admin]);
 let oneRow=(await db.query('select * from scoreboard_partidos where id=$1',[one])).rows[0];
 await db.query("UPDATE scoreboard_partidos SET torneo_id=99 WHERE id=$1",[one]);
 assert.equal((await db.query('select scoreboard_rematch($1,$2,$3) r',[one,admin,oneRow.updated_at])).rows[0].r.code,'REMATCH_SOURCE_NOT_FINISHED_CASUAL');
 await db.query('UPDATE scoreboard_partidos SET torneo_id=NULL WHERE id=$1',[one]);oneRow=(await db.query('select * from scoreboard_partidos where id=$1',[one])).rows[0];
 const replayOne=(await db.query('select scoreboard_rematch($1,$2,$3) r',[one,admin,oneRow.updated_at])).rows[0].r;
 const oneNext=(await db.query('select b.*,s.rules from scoreboard_partidos b join scoreboard_match_config s on s.partido_id=b.id where b.id=$1',[replayOne.scoreboard_id])).rows[0];assert.equal(oneNext.saque_actual,'A');assert.deepEqual(oneNext.rules,oneRules);assert.equal(oneNext.cancha,'2');assert.equal((await db.query('select id from canchas where sede_id=$1 and orden::text=$2',[oneNext.sede_id,oneNext.cancha])).rows[0].id,12);
 // The copied policy must govern a real transactional winning point too.
 await db.query("UPDATE scoreboard_partidos SET estado='en_curso',sets_a=1,games_a=5,score_a=40,cronometro_inicio=clock_timestamp()-interval '12seconds',cronometro_pausado=false WHERE id=$1",[next.id]);
 const active=(await db.query('select * from scoreboard_partidos where id=$1',[next.id])).rows[0];
 const history=buildHistorialPuntoSnapshot(active,'A');const winning=structuredClone(active);winning.casual_scoring_policy=snapshot.casual_scoring_policy;registrarPunto(winning,'A');delete winning.casual_scoring_policy;
 const final=(await db.query('select scoreboard_commit_casual_mutation($1,$2,$3,$4,$5,$6,$7) result',[next.id,active.updated_at,winning,'point',history,null,proof])).rows[0].result;
 assert.equal(final.estado,'terminado');assert.equal(final.cronometro_pausado,true);assert.equal(final.cronometro_inicio,null);assert.ok(final.cronometro_segundos>=12);
 assert.deepEqual((await db.query('select * from scoreboard_partidos where id=$1',[source])).rows[0],before);
 assert.equal((await db.query('select scoreboard_casual_partial_valid($1,$2) valid',[snapshot.casual_scoring_policy,{historial_sets:[],sets_a:0,sets_b:0,games_a:0,games_b:0,score_a:15,score_b:0,saque_actual:'A',es_tiebreak:false}])).rows[0].valid,true);
 assert.equal((await db.query("select has_table_privilege('authenticated','scoreboard_match_config','INSERT') allowed")).rows[0].allowed,false);
 }finally{await db.close();}
});
