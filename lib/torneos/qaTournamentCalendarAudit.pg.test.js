import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createTournamentCalendarStore } from './qaTournamentCalendar.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const env = { BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'true', ALTA_SEDE_ENABLED: 'true', OUTBOUND_DELIVERY_ENABLED: 'false', BACKGROUND_JOBS_ENABLED: 'false', PUSH_SEND_ENABLED: 'false', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g', RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', RENDER_GIT_COMMIT: '0'.repeat(40) };

const payload = { nombre: 'QA Torneo', sede_id: 7, deporte: 'padbol', formato_equipo: 'dobles', tipo_torneo: 'round_robin', nivel_torneo: 'club_no_oficial', continente_sede: 'america', fecha_inicio: '2027-03-12', fecha_fin: '2027-03-12', es_multisede: false, inscripcion_monto: 20, created_by: UUID_A, estado: 'planificacion' };
const calendar = { cancha_ids: [71], hora_primer_partido: '16:00', bloquear_agenda: false };
const idemKey = 'qa_pg_fixture_0123456';

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    insert into public.user_roles (user_id, role, sede_id) values ('${UUID_A}', 'admin_club', 7);
    create table public.sedes (
      id bigint primary key, nombre text, timezone text, horario_apertura text, horario_cierre text, es_prueba boolean,
      franjas_horarias jsonb, duracion_reserva_minutos int, alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean
    );
    insert into public.sedes (id, nombre, timezone, horario_apertura, horario_cierre, es_prueba, alta_estado, tipo_sede, licencia_activa)
      values (7, 'QA venue', 'UTC', '08:00', '23:00', true, 'habilitada', 'reservable', true);
    create table public.canchas (id bigint primary key, sede_id bigint, nombre text, deporte text, estado text, orden int);
    insert into public.canchas (id, sede_id, nombre, deporte, estado, orden) values (71, 7, 'Cancha 1', 'padbol', 'activa', 1);
    create table public.torneos (
      id bigserial primary key, nombre text, continente_sede text, modalidad_plantel text, sede_id bigint, nivel_torneo text,
      tipo_torneo text, categoria text, tipo_competencia text, categoria_edad text, equipos_por_grupo int, clasificados_por_grupo int,
      mejores_terceros_clasificados int, estado text, fecha_inicio text, fecha_fin text, cantidad_equipos int,
      inscripcion_monto numeric, inscripcion_moneda text, cupos_maximos int, premios_descripcion text,
      fecha_apertura_inscripcion text, es_multisede boolean, created_by uuid, deporte text, formato_equipo text, es_prueba boolean
    );
    create table public.torneo_calendar_qa (torneo_id bigint, cancha_ids bigint[], hora_primer_partido text, bloquear_agenda boolean, created_by uuid, reservas_existentes int, modo text);
    create table public.torneo_court_holds_qa (torneo_id bigint, sede_id bigint, court_id bigint, court_number int, desde text, hasta text, bloquear_agenda boolean);
    create table public.torneo_calendar_operations_qa (sede_id bigint, actor_id uuid, idempotency_key text, payload_hash text, torneo_id bigint);
    create table public.reservas (id bigint primary key, fecha text, cancha int, hora text, duracion_minutos int, estado text, sede_id bigint, sede text);
    create table public.after_create_marker (torneo_id bigint);
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  const pool = { connect: async () => ({ query: (sql, params) => db.query(sql, params), release: () => {} }) };
  return { db, pool };
}

function storeWithMarker(pool) {
  return createTournamentCalendarStore(pool, {
    env,
    afterCreate: async (c) => { await c.query('insert into public.after_create_marker(torneo_id) values($1)', [0]); },
  });
}

test('create persists tournament/calendar/holds/receipt + static audit + same-client callback; exact retry returns same id without duplicates', async (t) => {
  const { db, pool } = await makeDb(t);
  const store = storeWithMarker(pool);
  const row = await store.create({ payload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Admin Club' });
  const tid = Number(row.id);
  assert.ok(tid > 0);
  assert.equal((await db.query(`select count(*)::int as n from public.torneos where id=$1`, [tid])).rows[0].n, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.torneo_calendar_qa where torneo_id=$1`, [tid])).rows[0].n, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.torneo_court_holds_qa where torneo_id=$1`, [tid])).rows[0].n, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.torneo_calendar_operations_qa where torneo_id=$1`, [tid])).rows[0].n, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.after_create_marker`)).rows[0].n, 1);
  const audit = await db.query(`select accion, actor_name, actor_role, resumen from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'tournament:create');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
  assert.equal(audit.rows[0].actor_role, 'admin_club');
  assert.ok(!/QA Torneo|cancha_ids|padbol|20|qa_pg_fixture|[0-9a-f]{64}/.test(audit.rows[0].resumen), 'static label, no raw name/config/hash/contact');

  // exact retry -> same id, no new audit/callback/receipt rows
  const again = await store.create({ payload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Admin Club' });
  assert.equal(Number(again.id), tid);
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1, 'no duplicate audit');
  assert.equal((await db.query(`select count(*)::int as n from public.after_create_marker`)).rows[0].n, 1, 'no duplicate callback effect');
  assert.equal((await db.query(`select count(*)::int as n from public.torneos`)).rows[0].n, 1, 'no duplicate tournament');
});

test('blocked audit INSERT rolls back tournament/calendar/holds/receipt and callback effects; unrelated rows unchanged', async (t) => {
  const { db, pool } = await makeDb(t);
  // seed an unrelated existing tournament + operation to prove they survive
  await db.query(`insert into public.torneos (nombre, sede_id, deporte, estado) values ('Existing', 7, 'padbol', 'planificacion')`);
  const existingId = Number((await db.query(`select id from public.torneos where nombre='Existing'`)).rows[0].id);
  // block the audit insert by dropping the table after seeding
  await db.query(`drop table public.sedes_operacion_auditoria`);
  const store = storeWithMarker(pool);
  await assert.rejects(() => store.create({ payload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Admin Club' }));
  assert.equal((await db.query(`select count(*)::int as n from public.torneos`)).rows[0].n, 1, 'only the pre-existing unrelated tournament remains');
  assert.equal((await db.query(`select count(*)::int as n from public.torneo_calendar_qa`)).rows[0].n, 0, 'calendar rolled back');
  assert.equal((await db.query(`select count(*)::int as n from public.torneo_court_holds_qa`)).rows[0].n, 0, 'holds rolled back');
  assert.equal((await db.query(`select count(*)::int as n from public.torneo_calendar_operations_qa`)).rows[0].n, 0, 'receipt rolled back');
  assert.equal((await db.query(`select count(*)::int as n from public.after_create_marker`)).rows[0].n, 0, 'callback effect rolled back');
  assert.equal(Number((await db.query(`select id from public.torneos`)).rows[0].id), existingId, 'unrelated row unchanged');
});
