// scoreboardEntryAudit.http.test.js
// Candidate BASE 9202fbf9. ROOT copies to canonical lib/ and runs.
// Tests mount-wiring for entry-point RPC audit branching (free match, screen
// config, reserva open). No SQL duplication, no auth edge-case repetition from
// clockAudit. Imports are relative from canonical lib/ as instructed.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {mountScoreboardRoutes} from '../routes/scoreboard.js';
import {mountReservaScoreboardConfigRoutes} from '../routes/reservaScoreboardConfig.js';

const BOARD_ID   = 'c2000000-0000-4000-8000-000000000002';
const USER_ID    = 'a1000000-0000-4000-8000-000000000001';
const REQUEST_ID = 'b3000000-0000-4000-8000-000000000003';
const ADMIN_ID   = 'b0000000-0000-4000-8000-000000000011';

const QA_ENV = {
  SEDE_OPERATION_AUDIT_ENABLED: 'true',
  BACKEND_RUNTIME_MODE: 'staging',
  RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g',
  RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com',
  SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co',
  STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp',
  RENDER_GIT_COMMIT: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
  BACKGROUND_JOBS_ENABLED: 'false',
  OUTBOUND_DELIVERY_ENABLED: 'false',
  PUSH_SEND_ENABLED: 'false',
};

const FREE_CONFIG = {
  version: 1,
  equipos: [{nombre: 'TA', jugadores: ['P1', 'P2'], color: '#4f7cff'}, {nombre: 'TB', jugadores: ['P3', 'P4'], color: '#ff4d4d'}],
  reglas: {sets: 3, games: 6, dif2: true, tb: true, third: 'stb'},
  fallback_ab: false,
};
const SCREEN_CFG = {lista: [], banda: true, velocidad: 'normal', cierre: false, cierreSec: 10, pausa: 'off', idle: false, club: false};

function makeBoard() {
  return {
    id: BOARD_ID, sede_id: 9, estado: 'pendiente', cancha: '1',
    torneo_id: null, torneo_nombre: null, partido_abierto_id: null,
    reserva_id: null, partido_torneo_id: null,
    synced_to_torneo_at: null, sync_torneo_status: null,
    equipo_a_nombre: 'TA', equipo_b_nombre: 'TB',
    equipo_a_jugadores: [], equipo_b_jugadores: [],
    jersey_a1: null, jersey_a2: null, jersey_a3: null, jersey_a4: null,
    jersey_b1: null, jersey_b2: null, jersey_b3: null, jersey_b4: null,
    color_a: '#4f7cff', color_b: '#ff4d4d',
    color_uniforme_a1: null, color_uniforme_a2: null,
    color_uniforme_b1: null, color_uniforme_b2: null,
    saque_actual: 'A', score_a: 0, score_b: 0,
    games_a: 0, games_b: 0, sets_a: 0, sets_b: 0,
    historial_sets: [], es_tiebreak: false,
    ultimo_punto: null, historial_puntos: [],
    cronometro_inicio: null, cronometro_pausado: false, cronometro_segundos: 0,
    tv_pause_started_at: null, tv_plate_off: null, tv_pause_reason: null,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeScoreboardDb({rpcError = null} = {}) {
  const rpcCalls = [];
  const board = makeBoard();
  return {
    rpcCalls,
    from(table) {
      let filters = [], one = false;
      const q = {
        select() { return q; }, eq(k, v) { filters.push([k, v]); return q; },
        order() { return q; }, limit() { return q; }, maybeSingle() { one = true; return q; },
        insert() { return q; }, upsert() { return q; }, update() { return q; }, is() { return q; },
        then(resolve, reject) {
          let rows;
          if (table === 'scoreboard_partidos') rows = [structuredClone(board)];
          else if (table === 'sedes') rows = [{id: 9, nome: 'Sede QA', nombre: 'Sede QA', timezone: 'UTC', scoreboard_screen_config: null}];
          else rows = [];
          rows = rows.filter(r => filters.every(([k, v]) => String(r[k]) === String(v)));
          const data = one ? (rows[0] ?? null) : rows;
          return Promise.resolve({data, error: null}).then(resolve, reject);
        },
      };
      return q;
    },
    rpc(name, args) {
      rpcCalls.push({name, args: JSON.parse(JSON.stringify(args))});
      if (rpcError) return Promise.resolve({data: null, error: Object.assign(new Error('rpc error'), {code: rpcError})});
      if (name.startsWith('scoreboard_free_create')) return Promise.resolve({data: {status: 'created', scoreboard_id: BOARD_ID}, error: null});
      if (name.startsWith('scoreboard_screen_config_save')) return Promise.resolve({data: {status: 'saved', sede_id: 9, revision: 1}, error: null});
      return Promise.resolve({data: null, error: null});
    },
  };
}

async function fixtureScoreboard(env, roleRow, {rpcError} = {}) {
  const db = makeScoreboardDb({rpcError});
  const user = {id: USER_ID, user_metadata: {full_name: 'Admin QA'}};
  const app = express();
  app.use(express.json());
  mountScoreboardRoutes(app, {
    supabaseAdmin: db,
    getAuthenticatedUser: async (req) => {
      if (!(req.get('Authorization') ?? '').startsWith('Bearer valid')) return {user: null, status: 401, error: 'No autorizado'};
      return {user};
    },
    fetchUserRoleRowForAuthUser: async () => roleRow,
    casualScoringPolicyEnabled: true,
    env,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, {
      method, headers: {'Authorization': 'Bearer valid', 'Content-Type': 'application/json'},
      body: body ? JSON.stringify(body) : undefined,
    });
    return {status: res.status, data: await res.json(), rpcCalls: db.rpcCalls};
  };
  return {req, db, async stop() { server.closeAllConnections(); await new Promise(r => server.close(r)); }};
}

// ── POST /api/scoreboard/partidos/libre ────────────────────────────────────

test('entryAudit free QA+super_admin → audited RPC 201, actor from JWT not body', async () => {
  const f = await fixtureScoreboard(QA_ENV, {role: 'super_admin'});
  try {
    const body = {sede_id: 9, cancha: '1', request_id: REQUEST_ID, saque_actual: 'A', config: FREE_CONFIG, actor_id: 'evil', actor_name: 'Evil'};
    const {status, data, rpcCalls} = await f.req('POST', '/api/scoreboard/partidos/libre', body);
    assert.equal(status, 201);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'scoreboard_free_create_audited');
    const ctx = rpcCalls[0].args.p_audit_context;
    assert.ok(ctx, 'p_audit_context must be present');
    assert.equal(ctx.actor_id, USER_ID);
    assert.equal(ctx.actor_name, 'Admin QA');
    assert.equal(ctx.accion, 'scoreboard:free:create');
    assert.equal(data.id, BOARD_ID);
  } finally { await f.stop(); }
});

test('entryAudit free audit flag false → original RPC, no audit_context', async () => {
  const f = await fixtureScoreboard({...QA_ENV, SEDE_OPERATION_AUDIT_ENABLED: 'false'}, {role: 'super_admin'});
  try {
    const {status, rpcCalls} = await f.req('POST', '/api/scoreboard/partidos/libre', {sede_id: 9, cancha: '1', request_id: REQUEST_ID, saque_actual: 'A', config: FREE_CONFIG});
    assert.equal(status, 201);
    assert.equal(rpcCalls[0].name, 'scoreboard_free_create');
    assert.equal(rpcCalls[0].args.p_audit_context, undefined);
  } finally { await f.stop(); }
});

test('entryAudit free wrong QA profile → 503, NO rpc', async () => {
  const f = await fixtureScoreboard({...QA_ENV, RENDER_SERVICE_ID: 'srv-wrong'}, {role: 'super_admin'});
  try {
    const {status, rpcCalls} = await f.req('POST', '/api/scoreboard/partidos/libre', {sede_id: 9, cancha: '1', request_id: REQUEST_ID, saque_actual: 'A', config: FREE_CONFIG});
    assert.equal(status, 503);
    assert.equal(rpcCalls.length, 0);
  } finally { await f.stop(); }
});

test('entryAudit free PGRST202 → 503, no fallback', async () => {
  const f = await fixtureScoreboard(QA_ENV, {role: 'super_admin'}, {rpcError: 'PGRST202'});
  try {
    const {status, rpcCalls} = await f.req('POST', '/api/scoreboard/partidos/libre', {sede_id: 9, cancha: '1', request_id: REQUEST_ID, saque_actual: 'A', config: FREE_CONFIG});
    assert.equal(status, 503);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'scoreboard_free_create_audited');
  } finally { await f.stop(); }
});

// ── PUT /api/scoreboard/sponsors/9/pantalla ────────────────────────────────

test('entryAudit screen QA+super_admin → audited RPC 200, actor from JWT', async () => {
  const f = await fixtureScoreboard(QA_ENV, {role: 'super_admin'});
  try {
    const {status, data, rpcCalls} = await f.req('PUT', '/api/scoreboard/sponsors/9/pantalla', {expected_revision: 0, config: SCREEN_CFG});
    assert.equal(status, 200);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'scoreboard_screen_config_save_audited');
    const ctx = rpcCalls[0].args.p_audit_context;
    assert.ok(ctx);
    assert.equal(ctx.actor_id, USER_ID);
    assert.equal(ctx.actor_name, 'Admin QA');
    assert.equal(ctx.accion, 'scoreboard:screen_config:save');
    assert.equal(data.ok, true);
    assert.equal(data.revision, 1);
  } finally { await f.stop(); }
});

test('entryAudit screen audit flag false → original RPC, no audit_context', async () => {
  const f = await fixtureScoreboard({...QA_ENV, SEDE_OPERATION_AUDIT_ENABLED: 'false'}, {role: 'super_admin'});
  try {
    const {status, rpcCalls} = await f.req('PUT', '/api/scoreboard/sponsors/9/pantalla', {expected_revision: 0, config: SCREEN_CFG});
    assert.equal(status, 200);
    assert.equal(rpcCalls[0].name, 'scoreboard_screen_config_save');
    assert.equal(rpcCalls[0].args.p_audit_context, undefined);
  } finally { await f.stop(); }
});

test('entryAudit screen admin_sede (legacy) → original RPC, no audit', async () => {
  const f = await fixtureScoreboard(QA_ENV, {role: 'admin_sede', sede_id: 9});
  try {
    const {status, rpcCalls} = await f.req('PUT', '/api/scoreboard/sponsors/9/pantalla', {expected_revision: 0, config: SCREEN_CFG});
    assert.equal(status, 200);
    assert.equal(rpcCalls[0].name, 'scoreboard_screen_config_save');
    assert.equal(rpcCalls[0].args.p_audit_context, undefined);
  } finally { await f.stop(); }
});

test('entryAudit screen PGRST202 → 503, no fallback', async () => {
  const f = await fixtureScoreboard(QA_ENV, {role: 'super_admin'}, {rpcError: 'PGRST202'});
  try {
    const {status, rpcCalls} = await f.req('PUT', '/api/scoreboard/sponsors/9/pantalla', {expected_revision: 0, config: SCREEN_CFG});
    assert.equal(status, 503);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'scoreboard_screen_config_save_audited');
  } finally { await f.stop(); }
});

// ── POST /api/reservas/1/scoreboard-open ──────────────────────────────────

const RESERVA_1 = {id: 1, user_id: 'aaaaaaaa-0000-4000-8000-000000000099', sede_id: 9, cancha: 1, estado: 'confirmada', fecha: '2030-01-01', hora: '10:00', hora_inicio: '10:00'};

function makeReservaDb({rpcError = null} = {}) {
  const rpcCalls = [];
  return {
    rpcCalls,
    from(table) {
      let key = null, one = false;
      const q = {
        select() { return q; }, eq(_k, v) { key = v; return q; },
        order() { return q; }, limit() { return q; }, maybeSingle() { one = true; return q; },
        then(resolve, reject) {
          let data = null;
          if (table === 'reservas') data = String(key) === '1' ? RESERVA_1 : null;
          else if (table === 'sedes') data = {id: 9, timezone: 'UTC'};
          return Promise.resolve({data, error: null}).then(resolve, reject);
        },
      };
      return q;
    },
    rpc(name, args) {
      rpcCalls.push({name, args: JSON.parse(JSON.stringify(args))});
      if (rpcError) return Promise.resolve({data: null, error: Object.assign(new Error('rpc error'), {code: rpcError})});
      return Promise.resolve({data: {status: 'opened', scoreboard_id: BOARD_ID, casual_scoring_policy: {id: 'casual_reserva_v1', reserva_id: 1}}, error: null});
    },
  };
}

async function fixtureReserva(env, adminRole, {rpcError} = {}) {
  const db = makeReservaDb({rpcError});
  const user = {id: ADMIN_ID, user_metadata: {full_name: 'Admin QA'}};
  const app = express();
  app.use(express.json());
  mountReservaScoreboardConfigRoutes({
    app,
    supabaseAdmin: db,
    getAuthenticatedUser: async (req) => {
      if (!(req.get('Authorization') ?? '').startsWith('Bearer valid')) return {user: null};
      return {user};
    },
    resolveAdminRole: async (u) => u.id === ADMIN_ID ? adminRole : null,
    now: () => new Date('2030-01-01T11:00:00Z'),
    env,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const open = async (body = {expected_revision: 0}) => {
    const res = await fetch(`${base}/api/reservas/1/scoreboard-open`, {
      method: 'POST', headers: {'Authorization': 'Bearer valid', 'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    return {status: res.status, data: await res.json(), rpcCalls: db.rpcCalls};
  };
  return {open, db, async stop() { server.closeAllConnections(); await new Promise(r => server.close(r)); }};
}

test('entryAudit reserva-open QA+admin_club → audited RPC 201, actor from JWT', async () => {
  const f = await fixtureReserva(QA_ENV, {rol: 'admin_club', sede_id: 9});
  try {
    const {status, data, rpcCalls} = await f.open();
    assert.equal(status, 201);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'reserva_scoreboard_open_audited');
    const ctx = rpcCalls[0].args.p_audit_context;
    assert.ok(ctx);
    assert.equal(ctx.actor_id, ADMIN_ID);
    assert.equal(ctx.actor_name, 'Admin QA');
    assert.equal(ctx.accion, 'scoreboard:reserva:open');
    assert.equal(data.status, 'opened');
  } finally { await f.stop(); }
});

test('entryAudit reserva-open PGRST202 → 503, no fallback', async () => {
  const f = await fixtureReserva(QA_ENV, {rol: 'admin_club', sede_id: 9}, {rpcError: 'PGRST202'});
  try {
    const {status, rpcCalls} = await f.open();
    assert.equal(status, 503);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'reserva_scoreboard_open_audited');
  } finally { await f.stop(); }
});

test('entryAudit reserva-open flag false → original RPC, no audit_context', async () => {
  const f = await fixtureReserva({...QA_ENV, SEDE_OPERATION_AUDIT_ENABLED: 'false'}, {rol: 'admin_club', sede_id: 9});
  try {
    const {status, rpcCalls} = await f.open();
    assert.equal(status, 201);
    assert.equal(rpcCalls[0].name, 'reserva_scoreboard_open');
    assert.equal(rpcCalls[0].args.p_audit_context, undefined);
  } finally { await f.stop(); }
});
