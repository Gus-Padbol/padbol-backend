import test from'node:test';import assert from'node:assert/strict';import{PGlite}from'@electric-sql/pglite';import{readFile}from'node:fs/promises';
test('screen config enforces venue ownership, revision and service-only writes in PostgreSQL',async()=>{const db=new PGlite();try{
 await db.exec("CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE TABLE sedes(id bigint PRIMARY KEY);CREATE TABLE scoreboard_partidos(id integer,cronometro_pausado boolean);CREATE TABLE user_roles(user_id uuid,role text,sede_id bigint);INSERT INTO sedes VALUES(4),(5);INSERT INTO user_roles VALUES('11111111-1111-4111-8111-111111111111','admin_club',4),('22222222-2222-4222-8222-222222222222','jugador',4);");await db.exec(await readFile('sql/migrations/20261213233000_scoreboard_screen_config.sql','utf8'));
 const save=(sid,actor,rev)=>db.query(`SELECT scoreboard_screen_config_save(${sid},'${actor}',${rev},'{"lista":[]}'::jsonb) result`);const admin='11111111-1111-4111-8111-111111111111';
 assert.equal((await save(4,admin,0)).rows[0].result.revision,1);assert.equal((await save(4,admin,0)).rows[0].result.status,'conflict');assert.equal((await save(5,admin,0)).rows[0].result.status,'forbidden');assert.equal((await save(4,'22222222-2222-4222-8222-222222222222',1)).rows[0].result.status,'forbidden');assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.scoreboard_screen_config_save(bigint,uuid,integer,jsonb)','execute') allowed")).rows[0].allowed,false);
 assert.equal((await db.query('SELECT scoreboard_screen_config FROM sedes WHERE id=5')).rows[0].scoreboard_screen_config,null);
 const masked=await db.query(`SELECT scoreboard_screen_config_save(4,'${admin}',1,'{"lista":[],"mascara":"led"}'::jsonb) result`);
 assert.equal(masked.rows[0].result.revision,2);
 assert.equal((await db.query("SELECT scoreboard_screen_config->>'mascara' mascara FROM sedes WHERE id=4")).rows[0].mascara,'led');
 await db.exec("INSERT INTO scoreboard_partidos VALUES(1,false,NULL);UPDATE scoreboard_partidos SET cronometro_pausado=true WHERE id=1;CREATE TEMP TABLE pause_proof AS SELECT tv_pause_started_at FROM scoreboard_partidos;UPDATE scoreboard_partidos SET cronometro_pausado=true WHERE id=1;");
 assert.equal((await db.query('SELECT b.tv_pause_started_at=p.tv_pause_started_at same FROM scoreboard_partidos b CROSS JOIN pause_proof p')).rows[0].same,true);
 await db.exec("GRANT UPDATE,SELECT ON sedes TO authenticated;SET ROLE authenticated;");
 await assert.rejects(db.exec("UPDATE sedes SET scoreboard_screen_config='{}' WHERE id=4"),e=>e.code==='42501');await db.exec('RESET ROLE');

 }finally{await db.close();}});
