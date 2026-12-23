import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTournamentCalendarStore } from './qaTournamentCalendar.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const env = { BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'true', ALTA_SEDE_ENABLED: 'true', OUTBOUND_DELIVERY_ENABLED: 'false', BACKGROUND_JOBS_ENABLED: 'false', PUSH_SEND_ENABLED: 'false', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g', RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', RENDER_GIT_COMMIT: '0'.repeat(40) };

const basePayload = { nombre: 'QA Torneo', sede_id: 7, deporte: 'padbol', formato_equipo: 'dobles', tipo_torneo: 'round_robin', nivel_torneo: 'club_no_oficial', continente_sede: 'america', fecha_inicio: '2027-03-12', fecha_fin: '2027-03-12', es_multisede: false, inscripcion_monto: 20, created_by: UUID_A, estado: 'planificacion' };
const calendar = { cancha_ids: [71], hora_primer_partido: '16:00', bloquear_agenda: false };
const idemKey = 'qa_fixture_0123456789';

function makeMock({ role = 'admin_club', roleSede = 7, rolesRows = null, auditThrow = false, missingPool = false, storeEnv = env } = {}) {
  const state = { leases: 0, writes: 0, auditInserts: [], callbackCalls: 0, rollbacks: 0, operation: null, inserted: null };
  const client = {
    release() {},
    async query(sql, args = []) {
      state.queries = state.queries || [];
      state.queries.push(sql);
      if (sql === 'begin' || sql === 'commit') return { rows: [], rowCount: 0 };
      if (sql === 'rollback') { state.rollbacks++; return { rows: [], rowCount: 0 }; }
      if (sql.includes('from public.user_roles')) {
        const rows = rolesRows ?? [{ role, sede_id: roleSede }];
        return { rows };
      }
      if (sql.startsWith('select * from public.sedes')) return { rows: [{ id: 7, nombre: 'QA venue', timezone: 'UTC', horario_apertura: '08:00', horario_cierre: '23:00', es_prueba: true }] };
      if (sql.includes('clock_timestamp()')) return { rows: [{ now: '2026-12-19T12:00:00Z' }] };
      if (sql.includes('select id,nombre,deporte,estado,orden from public.canchas')) return { rows: [{ id: 71, nombre: 'Cancha 1', deporte: 'padbol', estado: 'activa', orden: 1 }] };
      if (sql.includes('select payload_hash,torneo_id')) return { rows: state.operation ? [state.operation] : [] };
      if (sql === 'select * from public.torneos where id=$1') return { rows: [state.inserted] };
      if (sql.includes('select 1 from public.torneo_court_holds_qa')) return { rows: [], rowCount: 0 };
      if (sql.includes('select 1 from public.torneo_partidos_programacion')) return { rows: [], rowCount: 0 };
      if (sql.includes('count(*)::int as n')) return { rows: [{ n: 0 }] };
      if (sql.startsWith('insert into public.torneos(')) {
        const cols = sql.slice(sql.indexOf('(') + 1, sql.indexOf(')')).split(',').map(s => s.replaceAll('"', ''));
        state.inserted = Object.fromEntries(cols.map((k, i) => [k, args[i]]));
        state.inserted.id = 749; state.writes++;
        return { rows: [state.inserted] };
      }
      if (sql.startsWith('insert into public.torneo_calendar_qa')) return { rows: [], rowCount: 0 };
      if (sql.startsWith('insert into public.torneo_court_holds_qa')) return { rows: [], rowCount: 0 };
      if (sql.startsWith('insert into public.torneo_calendar_operations_qa')) { state.operation = { payload_hash: args[3], torneo_id: args[4] }; return { rows: [], rowCount: 0 }; }
      if (sql.startsWith('insert into public.sedes_operacion_auditoria')) {
        if (auditThrow) throw new Error('audit down');
        state.auditInserts.push({ sede_id: args[0], actor_id: args[1], actor_name: args[2], actor_role: args[3], accion: args[4], resumen: args[5], revision: args[6] });
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const pool = missingPool ? null : { connect: async () => { state.leases++; return client; } };
  const store = createTournamentCalendarStore(pool, { env: storeEnv, afterCreate: async () => { state.callbackCalls++; } });
  return { store, state };
}

test('real create appends static tournament:create audit and calls afterCreate once', async () => {
  const { store, state } = makeMock();
  const row = await store.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Admin Club' });
  assert.equal(Number(row.id), 749);
  assert.equal(state.callbackCalls, 1);
  assert.equal(state.auditInserts.length, 1);
  const a = state.auditInserts[0];
  assert.equal(a.accion, 'tournament:create');
  assert.equal(a.actor_name, 'Admin Club');
  assert.equal(a.actor_role, 'admin_club');
  assert.equal(a.resumen, 'Torneo creado');
  assert.ok(!/QA Torneo|cancha_ids|padbol|20|sha256|qa_fixture/.test(a.resumen), 'static label, no raw values');
});

test('identical idempotent retry returns same id with no new audit or callback', async () => {
  const { store, state } = makeMock();
  const first = await store.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Admin Club' });
  const again = await store.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Admin Club' });
  assert.equal(Number(again.id), Number(first.id));
  assert.equal(state.auditInserts.length, 1, 'no new audit on replay');
  assert.equal(state.callbackCalls, 1, 'no new afterCreate on replay');
  assert.equal(state.writes, 1, 'no new tournament insert');
});

test('audit insert failure rolls back the transaction', async () => {
  const { store, state } = makeMock({ auditThrow: true });
  await assert.rejects(() => store.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'SA' }));
  assert.equal(state.rollbacks, 1, 'transaction rolled back on audit failure');
});

test('foreign/revoked/ambiguous role rejects before write', async () => {
  const foreign = makeMock({ role: 'admin_club', roleSede: 9 });
  await assert.rejects(() => foreign.store.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Foreign' }), /CALENDAR_SCOPE_DENIED/);
  assert.equal(foreign.state.writes, 0);
  const ambiguous = makeMock({ rolesRows: [{ role: 'admin_club', sede_id: 7 }, { role: 'admin_club', sede_id: 9 }] });
  await assert.rejects(() => ambiguous.store.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Ambiguous' }), /CALENDAR_ROLE_AMBIGUOUS/);
  assert.equal(ambiguous.state.writes, 0);
});

test('wrong QA identity rejects with 0 leases; missing pool 503', async () => {
  const mixed = makeMock();
  const mixedStore = createTournamentCalendarStore({ connect: async () => { mixed.state.leases++; return { release() {}, query: async () => ({ rows: [] }) }; } }, { env: { ...env, RENDER_SERVICE_ID: 'srv-not-qa' } });
  await assert.rejects(() => mixedStore.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {} }), e => e.status === 503);
  assert.equal(mixed.state.leases, 0, 'no lease on wrong QA identity');
  const noPool = createTournamentCalendarStore(null, { env });
  await assert.rejects(() => noPool.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {} }), e => e.status === 503 && e.code === 'QA_AUDIT_POOL_UNAVAILABLE');
});

test('flag false preserves original behavior with no audit', async () => {
  const { store, state } = makeMock({ storeEnv: { ...env, SEDE_OPERATION_AUDIT_ENABLED: 'false' } });
  const row = await store.create({ payload: basePayload, calendar, actorId: UUID_A, idempotencyKey: idemKey, rawBody: {}, actorName: 'Admin Club' });
  assert.equal(Number(row.id), 749);
  assert.equal(state.auditInserts.length, 0, 'no audit when flag false');
});
