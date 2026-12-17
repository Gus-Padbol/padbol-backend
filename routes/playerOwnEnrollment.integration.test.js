import {QA_SERVICE,QA_URL,QA_PROJECT} from '../lib/sedeQaRuntimeGuard.js';
const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env={RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,RENDER_GIT_COMMIT:'a'.repeat(40)};
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {createPlayerOwnEnrollmentStore} from '../lib/torneos/playerOwnEnrollment.js';
import {mountPlayerOwnEnrollmentRoutes} from './playerOwnEnrollment.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const requestId = 'dddddddd-dddd-4ddd-8ddd-000000000001';

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create table public.torneos(id bigint primary key, estado text, inscripcion_monto numeric, costo_inscripcion numeric, cupos_maximos integer, modalidad_plantel text, formato_equipo text);
    create table public.equipos(id bigint primary key, torneo_id bigint, nombre text, creador_id uuid, jugadores jsonb, inscripcion_estado text, solicitudes jsonb default '[]'::jsonb, cancelado_at timestamptz);
    create table public.torneo_participantes(id uuid primary key, torneo_id bigint, linked_user_id uuid, tipo_identidad text, nombre text, estado_vinculacion text, unique(torneo_id, linked_user_id));
    create table public.torneo_participante_equipos(torneo_id bigint, participante_id uuid, equipo_id bigint, cuenta_user_id uuid, primary key(torneo_id, participante_id));
    create table public.torneo_participante_operaciones(torneo_id bigint, request_id uuid, actor_id uuid, accion text, payload jsonb, receipt jsonb, primary key(torneo_id, request_id));
    create table public.partidos(id bigint primary key, torneo_id bigint, estado text, resultado jsonb, ganador_equipo_id bigint);
    create table public.torneo_partido_participacion(partido_id bigint, torneo_id bigint);
    create table public.torneo_partido_alineaciones(partido_id bigint, torneo_id bigint);
    insert into public.torneos values(10,'inscripcion',0,0,8,'dobles','dobles');
    insert into public.equipos values(20,10,'Equipo QA','${B}','[{"id":"${B}","nombre":"Beto"},{"id":"${A}","nombre":"Ana"}]'::jsonb,'confirmado','[{"email":"private@example.invalid"}]'::jsonb);
    insert into public.torneo_participantes values
      ('eeeeeeee-eeee-4eee-8eee-000000000001',10,'${B}','cuenta','Beto','vinculado'),
      ('eeeeeeee-eeee-4eee-8eee-000000000002',10,'${A}','cuenta','Ana','vinculado');
    insert into public.torneo_participante_equipos values
      (10,'eeeeeeee-eeee-4eee-8eee-000000000001',20,'${B}'),
      (10,'eeeeeeee-eeee-4eee-8eee-000000000002',20,'${A}');
  `);
  const client = {query: (sql, params) => db.query(sql, params), release: () => {}};
  const app = express();
  app.use(express.json());
  mountPlayerOwnEnrollmentRoutes(app, {runtime,env,assertQaTournamentWritable:async()=>{},assertTournamentVisible:async()=>{},
    store: createPlayerOwnEnrollmentStore({connect: async () => client}),
    getAuthenticatedUser: async req => req.headers.authorization === 'Bearer actor'
      ? {user: {id: A, email: 'ana@example.invalid'}}
      : {user: null, status: 401},
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  return {db, base: `http://127.0.0.1:${server.address().port}`, close: async () => {await new Promise(resolve => server.close(resolve)); await db.close();}};
}

test('authenticated real HTTP read/withdraw uses DB actor and preserves rows/audit', async () => {
  const f = await fixture();
  try {
    const read = await fetch(`${f.base}/api/torneos/10/mi-inscripcion`, {headers: {authorization: 'Bearer actor'}});
    assert.equal(read.status, 200);
    const state = await read.json();
    assert.equal(state.inscripcion.rol, 'miembro');
    assert.equal(state.inscripcion.puede_retirar, true);
    assert.equal(JSON.stringify(state).includes('solicitudes'), false);
    assert.equal(JSON.stringify(state).includes('@example.invalid'), false);

    const injected = await fetch(`${f.base}/api/torneos/10/mi-inscripcion/retirar`, {
      method: 'POST',
      headers: {authorization: 'Bearer actor', 'content-type': 'application/json'},
      body: JSON.stringify({request_id: requestId, expected_equipo_id: 20, expected_version: state.inscripcion.version, actor_id: C}),
    });
    assert.equal(injected.status, 400);
    assert.equal((await injected.json()).code, 'OWN_ENROLLMENT_REQUEST_INVALID');
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones')).rows[0].n, 0);

    const write = await fetch(`${f.base}/api/torneos/10/mi-inscripcion/retirar`, {
      method: 'POST',
      headers: {authorization: 'Bearer actor', 'content-type': 'application/json'},
      body: JSON.stringify({request_id: requestId, expected_equipo_id: 20, expected_version: state.inscripcion.version}),
    });
    assert.equal(write.status, 200);
    assert.equal((await write.json()).retirado, true);
    assert.equal((await f.db.query('select count(*)::int n from public.equipos where id=20')).rows[0].n, 1);
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones')).rows[0].n, 1);
    const empty = await fetch(`${f.base}/api/torneos/10/mi-inscripcion`, {headers: {authorization: 'Bearer actor'}});
    assert.equal((await empty.json()).inscripcion, null);
  } finally { await f.close(); }
});
