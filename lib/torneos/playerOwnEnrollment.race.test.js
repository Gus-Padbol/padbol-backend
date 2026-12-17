import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir, userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createPlayerOwnEnrollmentStore} from './playerOwnEnrollment.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const req = n => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;

test('QA697 own-enrollment race: two withdrawals cannot both win or delete history', {timeout: 60000}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qa697-own-enrollment-'));
  const port = 30000 + Math.floor(Math.random() * 20000);
  let running = false;
  let client;
  let pool;
  try {
    execFileSync('initdb', ['-D', join(dir, 'data'), '-A', 'trust', '--no-locale'], {stdio: 'ignore'});
    execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-l', join(dir, 'server.log'), '-o', `-F -h '' -k ${dir} -p ${port}`, '-w', 'start'], {stdio: 'ignore'});
    running = true;
    const cfg = {host: dir, port, user: userInfo().username, database: 'postgres'};
    client = new pg.Client(cfg);
    await client.connect();
    await client.query(`
      create table torneos(id bigint primary key, estado text, inscripcion_monto numeric, costo_inscripcion numeric, cupos_maximos integer, modalidad_plantel text, formato_equipo text);
      create table equipos(id bigint primary key, torneo_id bigint, nombre text, creador_id uuid, jugadores jsonb, inscripcion_estado text, solicitudes jsonb default '[]'::jsonb, cancelado_at timestamptz);
      create table torneo_participantes(id uuid primary key, torneo_id bigint, linked_user_id uuid, tipo_identidad text, nombre text, estado_vinculacion text, unique(torneo_id, linked_user_id));
      create table torneo_participante_equipos(torneo_id bigint, participante_id uuid, equipo_id bigint, cuenta_user_id uuid, primary key(torneo_id, participante_id));
      create table torneo_participante_operaciones(torneo_id bigint, request_id uuid, actor_id uuid, accion text, payload jsonb, receipt jsonb, primary key(torneo_id, request_id));
      create table partidos(id bigint primary key, torneo_id bigint, estado text, resultado jsonb, ganador_equipo_id bigint);
      create table torneo_partido_participacion(partido_id bigint, torneo_id bigint);
      create table torneo_partido_alineaciones(partido_id bigint, torneo_id bigint);
      insert into torneos values(10,'inscripcion',0,0,8,'dobles','dobles');
      insert into equipos(id,torneo_id,nombre,creador_id,jugadores,inscripcion_estado,solicitudes,cancelado_at) values(20,10,'Equipo QA','${B}','[{"id":"${B}","nombre":"Beto"},{"id":"${A}","nombre":"Ana","email":"ana@example.invalid"}]'::jsonb,'confirmado','[{"email":"private@example.invalid"}]'::jsonb,null);
      insert into torneo_participantes values
        ('eeeeeeee-eeee-4eee-8eee-000000000001',10,'${B}','cuenta','Beto','vinculado'),
        ('eeeeeeee-eeee-4eee-8eee-000000000002',10,'${A}','cuenta','Ana','vinculado');
      insert into torneo_participante_equipos values
        (10,'eeeeeeee-eeee-4eee-8eee-000000000001',20,'${B}'),
        (10,'eeeeeeee-eeee-4eee-8eee-000000000002',20,'${A}');
    `);
    pool = new pg.Pool(cfg);
    const store = createPlayerOwnEnrollmentStore(pool);
    const state = await store.read({actorId: A, actorEmail: 'ana@example.invalid', torneoId: 10});
    const body = expected => ({request_id: expected, expected_equipo_id: 20, expected_version: state.inscripcion.version});
    const results = await Promise.allSettled([
      store.withdraw({actorId: A, actorEmail: 'ana@example.invalid', torneoId: 10, body: body(req(1))}),
      store.withdraw({actorId: A, actorEmail: 'ana@example.invalid', torneoId: 10, body: body(req(2))}),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1, JSON.stringify(results.map(result => result.status === 'fulfilled' ? 'ok' : `${result.reason?.status}:${result.reason?.code}`)));
    assert.equal((await client.query('select count(*)::int n from torneo_participante_operaciones')).rows[0].n, 1);
    assert.equal((await client.query('select count(*)::int n from equipos where id=20')).rows[0].n, 1);
    assert.equal((await client.query('select count(*)::int n from torneo_participantes')).rows[0].n, 2);
    assert.equal((await client.query('select count(*)::int n from torneo_participante_equipos')).rows[0].n, 2);
    const team = (await client.query('select jugadores from equipos where id=20')).rows[0].jugadores;
    assert.deepEqual(team.map(row => row.id), [B]);
  } finally {
    if (pool) await pool.end().catch(() => {});
    if (client) await client.end().catch(() => {});
    if (running) execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], {stdio: 'ignore'});
    await rm(dir, {recursive: true, force: true});
  }
});
