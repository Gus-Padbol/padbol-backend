import test from 'node:test';
import assert from 'node:assert/strict';
import { registerJefe26QaModules } from './jefe26QaModules.js';

const TABLES = ['court_voice_state', 'court_voice_lease', 'court_voice_pairing', 'court_voice_tv_session', 'court_voice_rate_limit'];
const CONFIG_ROW = { config: { activo: true, voz: 'tomasa', idioma: 'es-AR', tanteo: true, avisos: true }, revision: 1 };

function fakePool() {
  const queries = [];
  const pool = {
    queries,
    connect: async () => {},
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes('pg_class')) return { rows: TABLES.map(table_name => ({ table_name, rls: true })) };
      if (sql.includes('information_schema.columns')) return { rows: [
        { column_name: 'rate_key', data_type: 'text' },
        { column_name: 'window_start', data_type: 'timestamp with time zone' },
        { column_name: 'attempts', data_type: 'integer' },
      ] };
      if (sql.includes('pg_constraint')) return { rows: [{ ok: 1 }] };
      if (sql.includes('pg_roles')) return { rows: [{ rolname: 'service_role' }, { rolname: 'anon' }, { rolname: 'authenticated' }] };
      if (sql.includes('has_table_privilege')) return { rows: [{ ok: params[0] === 'service_role' }] };
      if (sql.includes('has_schema_privilege')) return { rows: [{ ok: true }] };
      if (sql.includes('court_voice_tv_session')) return { rows: [{ id: '11111111-1111-4111-8111-111111111111', sede_id: 7, cancha: 2, display_id: 'fixture-tv', expires_at: '2099-01-01T00:00:00.000Z' }] };
      if (sql.includes('court_voice_state')) return { rows: [CONFIG_ROW] };
      if (sql.includes('court_voice_lease')) return { rows: [{ ok: 1 }] };
      if (sql.includes('court_voice_rate_limit')) return { rows: [{ allowed: true }] };
      return { rows: [] };
    },
  };
  return pool;
}

function fakeApp() {
  const routes = [];
  const add = method => (...args) => {
    routes.push({ method, path: args[0], handlers: args.slice(1) });
  };
  return { routes, get: add('get'), post: add('post'), put: add('put'), patch: add('patch'), delete: add('delete') };
}
function venueSupabase() {
  const query = rows => {
    const q = {
      select() { return q; },
      eq() { return q; },
      order() { return Promise.resolve({ data: rows, error: null }); },
      then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); },
    };
    return q;
  };
  return {
    from(table) {
      if (table === 'sedes') return query([{ id: 7, estado: 'activo' }]);
      if (table === 'canchas') return query([{ id: 1, sede_id: 7, numero_reserva: 2, estado: 'activa' }]);
      return query([]);
    },
  };
}

function bindings(pool, app, overrides = {}) {
  return {
    app,
    pool,
    supabaseAdmin: { from() { return { select() { return this; }, eq() { return this; }, order: async () => ({ data: [], error: null }), limit: async () => ({ data: [], error: null }) }; } },
    authUserFromBearer: async () => ({ id: 'fixture-user', email: 'fixture@example.test' }),
    numberCourts: () => [{ id: 1, sede_id: 7, numero_reserva: 2, estado: 'activa' }],
    serviceRoleConfigured: true,
    runtime: { staging: true },
    env: { COURT_VOICE_ENABLED: 'true' },
    ...overrides,
  };
}
function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[String(key).toLowerCase()] = String(value); return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
}
function audioRequest() {
  const user = { id: 'tv:session-1', role: 'tv_speaker', sedeId: 7, cancha: 2, sessionExpiresAt: '2099-01-01T00:00:00.000Z' };
  const headers = { 'x-court-voice-lease-token': '11111111-1111-4111-8111-111111111111', 'x-court-voice-lease-fence': '3' };
  return {
    user,
    params: { sedeId: '7', cancha: '2' },
    body: { phraseId: 'tie_break' },
    headers,
    get(name) { return this.headers[String(name).toLowerCase()]; },
  };
}

test('flags OFF returns exactly {alta:false,voice:false} with no routes/DB', async () => {
  const app = fakeApp();
  const pool = fakePool();
  assert.deepEqual(await registerJefe26QaModules(bindings(pool, app, { env: {} })), { alta: false, voice: false });
  assert.deepEqual(await registerJefe26QaModules(bindings(pool, app, { env: { ALTA_SEDE_ENABLED: 'false', COURT_VOICE_ENABLED: 'false' } })), { alta: false, voice: false });
  assert.equal(app.routes.length, 0);
  assert.equal(pool.queries.length, 0);
});

test('QA refuses production/unknown runtime before any binding or route', async () => {
  const app = fakeApp();
  const pool = fakePool();
  await assert.rejects(registerJefe26QaModules(bindings(pool, app, { runtime: { staging: false } })), /JEFE26_QA_RUNTIME_REQUIRED/);
  assert.equal(app.routes.length, 0);
  assert.equal(pool.queries.length, 0);
});

test('QA voice mounts 8 host routes + 2 audio routes with exact host auth/lease wiring', async () => {
  const app = fakeApp();
  const pool = fakePool();
  const result = await registerJefe26QaModules(bindings(pool, app));
  assert.deepEqual(result, { alta: false, voice: true });
  assert.equal(app.routes.length, 10);
  assert.deepEqual(app.routes.filter(r => r.path.includes('/speaker/preview') || r.path.includes('/speaker/audio')).map(r => `${r.method} ${r.path}`), [
    'post /api/scoreboard/voz/:sedeId/:cancha/speaker/preview',
    'post /api/scoreboard/voz/:sedeId/:cancha/speaker/audio',
  ]);
  assert.equal(app.routes.filter(r => r.path.startsWith('/api/scoreboard/voz')).length, 10);
});

test('host authenticate/scope then real lease/config reaches provider 503 for TV', async () => {
  const app = fakeApp();
  const pool = fakePool();
  await registerJefe26QaModules(bindings(pool, app, {
    authUserFromBearer: async () => null,
    supabaseAdmin: venueSupabase(),
  }));
  const audio = app.routes.find(r => r.path === '/api/scoreboard/voz/:sedeId/:cancha/speaker/audio');
  const [authenticate, handler] = audio.handlers;
  const req = audioRequest();
  req.path = '/api/scoreboard/voz/7/2/speaker/audio';
  req.method = 'POST';
  req.headers.authorization = `Bearer ${'a'.repeat(32)}`;
  const res = response();
  await new Promise((resolve, reject) => {
    authenticate(req, res, () => Promise.resolve(handler(req, res)).then(resolve, reject));
  });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'COURT_VOICE_PROVIDER_UNAVAILABLE');
  assert.ok(pool.queries.some(call => /court_voice_tv_session/.test(call.sql)));
  assert.ok(pool.queries.some(call => /court_voice_lease/.test(call.sql)));
  assert.ok(pool.queries.some(call => /court_voice_state/.test(call.sql)));
});

test('missing injected synthesis is an honest 503 after real host scope/lease/config', async () => {
  const app = fakeApp();
  const pool = fakePool();
  await registerJefe26QaModules(bindings(pool, app));
  const audio = app.routes.find(r => r.path === '/api/scoreboard/voz/:sedeId/:cancha/speaker/audio');
  assert.ok(audio);
  const handler = audio.handlers[audio.handlers.length - 1];
  const res = response();
  await handler(audioRequest(), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'COURT_VOICE_PROVIDER_UNAVAILABLE');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(Buffer.isBuffer(res.body), false);
});
