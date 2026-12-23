import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TORNEOS_PLAYER_CONTRACT, TORNEOS_PLAYER_PRODUCTION_IDENTITY, assertTorneosPlayerRuntime,
  createTorneosPlayerPool, portContractMarker, torneosPlayerEnvironment, torneosPlayerProductionEnabled,
  validateProductionDatabaseEnv, wrapTorneosPlayerResponse,
} from './torneosPlayerProductionPort.js';
import { mountPlayerOwnEnrollmentRoutes } from '../../routes/playerOwnEnrollment.js';
import { assertLightningVenueWrite } from './lightningVenueWrite.js';
import { normalizePlayerLightningPlaceRequest } from './playerLightningPlace.js';
import { mountTorneosPlayerProductionRoutes } from '../../routes/torneosPlayerProduction.js';
import { mountTorneosPlayerContinuationRoutes } from '../../routes/torneosPlayerContinuation.js';

const prod = {
  BACKEND_RUNTIME_MODE: 'production',
  PLAYER_SEDE_PRODUCTION_ENABLED: 'true',
  SUPABASE_URL: 'https://vpldffhsxhgnmitiikof.supabase.co',
  RENDER_SERVICE_ID: 'srv-d7brh3ea2pns73equ2ug',
  RENDER_EXTERNAL_URL: 'https://padbol-backend.onrender.com',
  RENDER_GIT_COMMIT: 'a'.repeat(40),
};
const runtime = {mode: 'production', staging: false};
const qaProject = 'vxikhdulhuvghfqeutnp';
const qa = {
  BACKEND_RUNTIME_MODE: 'staging',
  STAGING_SUPABASE_PROJECT_REF: qaProject,
  SUPABASE_URL: `https://${qaProject}.supabase.co`,
  RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g',
  RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com',
  RENDER_GIT_COMMIT: 'b'.repeat(40),
};
const qaRuntime = {mode: 'staging', staging: true, outboundDeliveryEnabled: false, backgroundJobsEnabled: false, pushSendEnabled: false};

async function fakeClient({parameters, business = 0}) {
  const calls = [];
  return {
    connectionParameters: parameters,
    calls,
    release: (arg) => { calls.push({release: arg}); },
    async query(sql, params) {
      calls.push({sql, params});
      if (sql === 'BEGIN READ ONLY' || sql === 'ROLLBACK') return {rows: []};
      if (sql.includes('current_database()')) return {rows: [{database_name: 'postgres', sql_role: 'postgres', readonly: 'on'}]};
      if (sql.includes('public.sedes')) return {rows: [{id: 7, estado: 'activo', licencia_activa: true, tipo_sede: 'reservable'}]};
      calls.push({business});
      return {rows: []};
    },
  };
}

test('contract marker and exact production gate are neutral and explicit', () => {
  assert.equal(TORNEOS_PLAYER_CONTRACT, 'player-sede-v2');
  assert.deepEqual({...TORNEOS_PLAYER_PRODUCTION_IDENTITY}, {
    projectRef: 'vpldffhsxhgnmitiikof',
    serviceId: 'srv-d7brh3ea2pns73equ2ug',
    apiOrigin: 'https://padbol-backend.onrender.com',
  });
  assert.equal(torneosPlayerEnvironment(runtime, prod), 'production');
  assert.equal(torneosPlayerProductionEnabled(runtime, prod), true);
  const marker = assertTorneosPlayerRuntime(runtime, prod);
  assert.deepEqual(marker, {
    contract: 'player-sede-v2', environment: 'production',
    projectRef: 'vpldffhsxhgnmitiikof', serviceId: 'srv-d7brh3ea2pns73equ2ug',
    apiOrigin: 'https://padbol-backend.onrender.com',
  });
  assert.equal(JSON.stringify(marker).includes('qa_only'), false);
  assert.deepEqual(portContractMarker(runtime, prod), {contract: 'player-sede-v2', environment: 'production'});
  assert.throws(() => assertTorneosPlayerRuntime(runtime, {...prod, RENDER_SERVICE_ID: 'srv-wrong'}), e => e.status === 503);
  assert.throws(() => assertTorneosPlayerRuntime(runtime, {...prod, RENDER_EXTERNAL_URL: 'https://evil.example.com'}), e => e.status === 503);
  assert.equal(torneosPlayerEnvironment(qaRuntime, qa), 'qa');
});

test('database URL validation rejects QA and wildcard hosts, accepts exact direct/pooler', () => {
  assert.equal(validateProductionDatabaseEnv(prod), true);
  assert.equal(validateProductionDatabaseEnv({...prod, DATABASE_URL: 'postgresql://postgres:secret@db.vpldffhsxhgnmitiikof.supabase.co:5432/postgres'}), true);
  assert.equal(validateProductionDatabaseEnv({...prod, DATABASE_URL: 'postgresql://postgres.vpldffhsxhgnmitiikof:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres'}), true);
  for (const url of [
    `postgresql://postgres:secret@db.${qaProject}.supabase.co:5432/postgres`,
    `postgresql://postgres.${qaProject}:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
    'postgresql://postgres:secret@db.other.supabase.co:5432/postgres',
    'mysql://postgres:secret@db.vpldffhsxhgnmitiikof.supabase.co/postgres',
  ]) assert.throws(() => validateProductionDatabaseEnv({...prod, DATABASE_URL: url}), e => e.code === 'TORNEOS_PLAYER_DB_IDENTITY_MISMATCH');
});

test('production pool never returns raw pool and rejects QA DB client before any business query', async () => {
  const qaClient = await fakeClient({parameters: {host: `db.${qaProject}.supabase.co`, user: 'postgres', database: 'postgres'}});
  const qaPool = {connect: async () => qaClient};
  const guarded = createTorneosPlayerPool(qaPool, {runtime, env: prod});
  assert.notEqual(guarded, qaPool);
  await assert.rejects(guarded.connect(), e => e.code === 'PLAYER_SEDE_DB_IDENTITY_INVALID');
  assert.equal(qaClient.calls.some(c => c.business !== undefined), false);
  assert.deepEqual(qaClient.calls.at(-1), {release: true});
});

test('production pool uses verified client for queries and preserves release', async () => {
  const client = await fakeClient({parameters: {host: 'db.vpldffhsxhgnmitiikof.supabase.co', user: 'postgres', database: 'postgres'}});
  let connects = 0;
  const pool = {connect: async () => { connects += 1; return client; }};
  const guarded = createTorneosPlayerPool(pool, {runtime, env: prod});
  assert.notEqual(guarded, pool);
  const result = await guarded.query('select business_ok');
  assert.deepEqual(result, {rows: []});
  assert.equal(connects, 1);
  assert.equal(client.calls.some(c => c.sql === 'BEGIN READ ONLY'), true);
  assert.equal(client.calls.some(c => Object.hasOwn(c, 'release')), true);
  // A second guard call around an already verified wrapper does not re-wrap it.
  assert.equal(createTorneosPlayerPool(guarded, {runtime, env: prod}), guarded);
});

test('legacy venue guard does not require alta_estado or mutate legacy states', async () => {
  const client = await fakeClient({parameters: {}});
  const row = await assertLightningVenueWrite(client, 7);
  assert.deepEqual(row, {id: 7, estado: 'activo', licencia_activa: true, tipo_sede: 'reservable'});
  const sql = client.calls.find(c => c.sql?.includes('public.sedes'))?.sql;
  assert.match(sql, /licencia_activa/);
  assert.doesNotMatch(sql, /alta_estado|provisoria_hasta/);
  const inactive = {query: async () => ({rows: [{id: 7, estado: 'suspendida', licencia_activa: true}]})};
  await assert.rejects(assertLightningVenueWrite(inactive, 7), e => e.status === 409);
});

test('lightning request contract only accepts a request UUID and route composition is additive', async () => {
  const id = 'dddddddd-dddd-4ddd-8ddd-000000000001';
  assert.deepEqual(normalizePlayerLightningPlaceRequest({request_id: id}), {request_id: id});
  for (const body of [null, {}, {request_id: 'bad'}, {request_id: id, actor_id: id}]) assert.throws(() => normalizePlayerLightningPlaceRequest(body), e => e.status === 400);
  const routes = [];
  const app = {get: (path) => routes.push(`GET ${path}`), post: (path) => routes.push(`POST ${path}`)};
  const off = mountTorneosPlayerProductionRoutes(app, {pool: {}, runtime, env: {...prod, PLAYER_SEDE_PRODUCTION_ENABLED: 'false'}, getAuthenticatedUser: async () => null, assertTournamentVisible: async () => {}, assertTournamentWritable: async () => {}});
  assert.deepEqual(off, {contract: 'player-sede-v2', mounted: [], legacyPreserved: true, disabled: true});
  assert.deepEqual(routes, []);
  const client = await fakeClient({parameters: {host: 'db.vpldffhsxhgnmitiikof.supabase.co', user: 'postgres', database: 'postgres'}});
  const on = mountTorneosPlayerProductionRoutes(app, {pool: {connect: async () => client}, runtime, env: prod, getAuthenticatedUser: async () => null, assertTournamentVisible: async () => {}, assertTournamentWritable: async () => {}});
  assert.deepEqual(on.mounted, ['player-own-enrollment', 'player-lightning-place']);
  assert.equal(on.contract, 'player-sede-v2');
  assert.deepEqual(routes.sort(), [
    'GET /api/torneos/:id/mi-inscripcion',
    'GET /api/torneos/:id/relampago/plaza',
    'POST /api/torneos/:id/mi-inscripcion/retirar',
    'POST /api/torneos/:id/relampago/plaza/liberar',
    'POST /api/torneos/:id/relampago/plaza/reservar',
  ]);
  assert.equal(routes.some((r) => r.includes('relampago-qa')), false);
});

test('production composition routes new handlers through the verified pool and rejects QA DB before business queries', async () => {
  const handlers = {get: {}, post: {}};
  const app = {
    get: (path, fn) => { handlers.get[path] = fn; },
    post: (path, fn) => { handlers.post[path] = fn; },
  };
  const qaClient = await fakeClient({parameters: {host: `db.${qaProject}.supabase.co`, user: 'postgres', database: 'postgres'}});
  const mounted = mountTorneosPlayerProductionRoutes(app, {
    pool: {connect: async () => qaClient}, runtime, env: prod,
    getAuthenticatedUser: async () => ({user: {id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'ana@example.invalid'}}),
    assertTournamentVisible: async () => {}, assertTournamentWritable: async () => {},
  });
  assert.deepEqual(mounted.mounted, ['player-own-enrollment', 'player-lightning-place']);
  let status; let payload;
  const res = {set() {}, status(code) { status = code; return this; }, json(value) { payload = value; return this; }};
  await handlers.get['/api/torneos/:id/mi-inscripcion']({params: {id: '42'}, method: 'GET'}, res);
  assert.equal(status, 503);
  assert.ok(['OWN_ENROLLMENT_UNAVAILABLE', 'PLAYER_SEDE_DB_IDENTITY_INVALID'].includes(payload.code));
  assert.equal(qaClient.calls.some(c => typeof c.sql === 'string' && c.sql !== 'BEGIN READ ONLY' && !c.sql.includes('current_database()')), false);
  assert.equal(qaClient.calls.some(c => c.business !== undefined), false);
  // The QA client is handed to the verified-pool failure path, never to business stores.
  assert.deepEqual(qaClient.calls.at(-1), {release: true});
});

test('common player-sede-v2 wire envelope strips qa_only at top and nested depth for production while preserving QA envelope', () => {
  const body = {ok: true, qa_only: true, nested: {qa_only: true, value: 1}, list: [{qa_only: true, item: 2}]};
  const production = wrapTorneosPlayerResponse('production', body);
  assert.equal(production.contract, 'player-sede-v2');
  assert.equal(production.environment, 'production');
  assert.equal(Object.hasOwn(production, 'qa_only'), false);
  assert.equal(Object.hasOwn(production.nested, 'qa_only'), false);
  assert.equal(Object.hasOwn(production.list[0], 'qa_only'), false);
  assert.deepEqual(production.nested, {value: 1, contract: 'player-sede-v2', environment: 'production'});
  const qa = wrapTorneosPlayerResponse('qa', body);
  assert.equal(qa.qa_only, true);
  assert.equal(qa.nested.qa_only, true);
});

test('new enrollment handler applies the common envelope to its successful response', async () => {
  const routes = {};
  const app = {get: (path, handler) => { routes[`GET ${path}`] = handler; }, post: (path, handler) => { routes[`POST ${path}`] = handler; }};
  mountPlayerOwnEnrollmentRoutes(app, {
    pool: null, runtime, env: prod, assertTournamentVisible: async () => {}, assertTournamentWritable: async () => {},
    getAuthenticatedUser: async () => ({user: {id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}}),
    store: {read: async () => ({ok: true, qa_only: true, nested: {qa_only: true, value: 1}}), withdraw: async () => ({ok: true})},
  });
  let payload;
  await routes['GET /api/torneos/:id/mi-inscripcion']({params: {id: '42'}, method: 'GET'}, {set() {}, json(value) { payload = value; }});
  assert.equal(payload.contract, 'player-sede-v2');
  assert.equal(payload.environment, 'production');
  assert.equal(Object.hasOwn(payload, 'qa_only'), false);
  assert.equal(Object.hasOwn(payload.nested, 'qa_only'), false);
});

test('continuation composition remains disabled with gate OFF and preserves legacy', () => {
  const routes = [];
  const app = {get: (path) => routes.push(path), post: (path) => routes.push(path), delete: (path) => routes.push(path), put: (path) => routes.push(path)};
  const off = mountTorneosPlayerContinuationRoutes(app, {runtime, env: {...prod, PLAYER_SEDE_PRODUCTION_ENABLED: 'false'}});
  assert.deepEqual(off, {contract: 'player-sede-v2', mounted: [], legacyPreserved: true, disabled: true});
  assert.deepEqual(routes, []);
});

test('host composition keeps legacy scoreboard/Nations paths outside new mounts/envelope and wires continuation with verified pool', () => {
  const routes = [];
  const used = [];
  const app = {
    use: (...args) => used.push(args),
    get: (path) => routes.push(['GET', path]),
    post: (path) => routes.push(['POST', path]),
    put: (path) => routes.push(['PUT', path]),
    delete: (path) => routes.push(['DELETE', path]),
  };
  const deps = {
    runtime, env: prod, pool: {connect: async () => { throw new Error('unexpected mount-time DB'); }},
    getAuthenticatedUser: async () => ({user: {id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}}),
    assertTournamentVisible: async () => {}, assertTournamentWritable: async () => {},
    fetchUserRoleRowForAuthUser: async () => ({role: 'admin_club', sede_id: 1}),
    supabaseAdmin: {from() { throw new Error('unexpected mount-time Supabase'); }},
    getAudience: async () => null,
  };
  const result = mountTorneosPlayerContinuationRoutes(app, deps);
  assert.equal(result.contract, 'player-sede-v2');
  assert.equal(result.legacyPreserved, true);
  assert.ok(result.mounted.includes('torneo-plantillas'));
  assert.ok(result.mounted.includes('torneo-calendario'));
  assert.ok(result.mounted.includes('qa-inscripcion-create'));
  assert.ok(result.mounted.includes('qa-team-join'));
  assert.ok(result.mounted.includes('tournament-promotion'));
  assert.ok(result.mounted.includes('tournament-opening-subscription'));
  assert.equal(used.length, 0, 'no global middleware/envelope for legacy routes');
  assert.equal(routes.some(([, path]) => path.startsWith('/api/scoreboard')), false);
  assert.equal(routes.some(([, path]) => path.startsWith('/api/nations')), false);
  assert.equal(routes.some(([, path]) => path === '/api/torneos'), false);
});
