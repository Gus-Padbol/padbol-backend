// Regression: scoreboard clock audit context (PDS826 / SEDE-OPERATION-AUDIT candidate)
// Tests are NOT executed here. ROOT copies to canonical routes/ and runs them.
// Imports are relative from canonical routes/ as instructed.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {mountScoreboardRoutes} from './scoreboard.js';

const BOARD_ID = 'c1000000-0000-4000-8000-000000000001';
const USER_ID  = 'a0000000-0000-4000-8000-000000000001';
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

function makeBoard(overrides = {}) {
  return {
    id: BOARD_ID, sede_id: 7, estado: 'pendiente', cancha: 'C1',
    torneo_id: null, torneo_nombre: null, partido_abierto_id: null,
    reserva_id: null, partido_torneo_id: null,
    synced_to_torneo_at: null, sync_torneo_status: null,
    equipo_a_nombre: 'QA A', equipo_b_nombre: 'QA B',
    equipo_a_jugadores: [], equipo_b_jugadores: [],
    jersey_a1: null, jersey_a2: null, jersey_a3: null, jersey_a4: null,
    jersey_b1: null, jersey_b2: null, jersey_b3: null, jersey_b4: null,
    color_a: '#1a3a6e', color_b: '#6e1a1a',
    color_uniforme_a1: null, color_uniforme_a2: null,
    color_uniforme_b1: null, color_uniforme_b2: null,
    saque_actual: 'A', score_a: 0, score_b: 0,
    games_a: 0, games_b: 0, sets_a: 0, sets_b: 0,
    historial_sets: [], es_tiebreak: false,
    ultimo_punto: null, historial_puntos: [],
    cronometro_inicio: null, cronometro_pausado: false, cronometro_segundos: 0,
    tv_pause_started_at: null, tv_plate_off: null, tv_pause_reason: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeDb(board, {rpcError = null} = {}) {
  const rpcCalls = [];
  const db = {
    rpcCalls,
    from(table) {
      let filters = [], one = false;
      const q = {
        select() { return q; }, eq(k, v) { filters.push([k, v]); return q; },
        order() { return q; }, limit() { return q; }, maybeSingle() { one = true; return q; },
        then(resolve, reject) {
          let rows;
          if (table === 'scoreboard_partidos') rows = [structuredClone(board)];
          else if (table === 'sedes') rows = [{id: 7, nombre: 'Sede QA'}];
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
      if (rpcError) {
        return Promise.resolve({data: null, error: Object.assign(new Error('rpc error'), {code: rpcError})});
      }
      return Promise.resolve({data: {...args.p_next, updated_at: new Date().toISOString()}, error: null});
    },
  };
  return db;
}

async function fixture(env, roleRow, userOverrides = {}, rpcOpts = {}) {
  const board = makeBoard();
  const db = makeDb(board, rpcOpts);
  const user = {id: USER_ID, user_metadata: {full_name: 'Admin QA'}, ...userOverrides};
  const app = express();
  app.use(express.json());
  mountScoreboardRoutes(app, {
    supabaseAdmin: db,
    getAuthenticatedUser: async (req) => {
      const hdr = req.get('Authorization') ?? '';
      if (!hdr.startsWith('Bearer valid')) return {user: null, status: 401, error: 'No autorizado'};
      return {user};
    },
    fetchUserRoleRowForAuthUser: async () => roleRow,
    env,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function clock(accion, {auth = 'Bearer valid', body = {}} = {}) {
    const res = await fetch(`${base}/api/scoreboard/partidos/${BOARD_ID}/cronometro/${accion}`, {
      method: 'POST', headers: {'Authorization': auth, 'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    return {status: res.status, data: await res.json(), rpcCalls: db.rpcCalls};
  }
  return {clock, db, async stop() { server.closeAllConnections(); await new Promise(r => server.close(r)); }};
}

// 1. QA env + admin_club for own sede: start uses scoreboard_commit_mutation_audited,
//    actor comes ONLY from auth user.id/metadata, malicious body fields are ignored.
test('clockAudit QA env admin_club start → audited RPC, actor from auth not from body', async () => {
  const f = await fixture(QA_ENV, {role: 'admin_club', sede_id: 7});
  try {
    const {status, data, rpcCalls} = await f.clock('start', {body: {actor_id: 'evil', actor_name: 'Evil', role: 'super_admin'}});
    assert.equal(status, 200);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'scoreboard_commit_mutation_audited');
    const ctx = rpcCalls[0].args.p_audit_context;
    assert.ok(ctx, 'p_audit_context must be present');
    assert.equal(ctx.actor_id, USER_ID, 'actor_id must come from auth user, not body');
    assert.equal(ctx.actor_name, 'Admin QA', 'actor_name must come from user_metadata, not body');
    assert.equal(ctx.accion, 'scoreboard:clock:start');
    assert.equal(data.id, BOARD_ID);
    assert.equal(data.estado, 'en_curso');
    assert.equal(typeof data.cronometro_inicio, 'string');
  } finally { await f.stop(); }
});

// 2. QA env + admin_club: pause also uses audited RPC.
test('clockAudit QA env admin_club pause → audited RPC with actor_id/name', async () => {
  const f = await fixture(QA_ENV, {role: 'admin_club', sede_id: 7});
  try {
    const {status, rpcCalls} = await f.clock('pause');
    assert.equal(status, 200);
    assert.equal(rpcCalls[0].name, 'scoreboard_commit_mutation_audited');
    assert.equal(rpcCalls[0].args.p_audit_context.accion, 'scoreboard:clock:pause');
    assert.equal(rpcCalls[0].args.p_audit_context.actor_id, USER_ID);
  } finally { await f.stop(); }
});

// 3. Exact QA env mismatch (wrong RENDER_SERVICE_ID) → sedeOperationAuditEnabled throws → 503, NO rpc.
test('clockAudit QA env mismatch → 503, NO rpc', async () => {
  const badEnv = {...QA_ENV, RENDER_SERVICE_ID: 'srv-wrong'};
  const f = await fixture(badEnv, {role: 'admin_club', sede_id: 7});
  try {
    const {status, rpcCalls} = await f.clock('start');
    assert.equal(status, 503);
    assert.equal(rpcCalls.length, 0);
  } finally { await f.stop(); }
});

// 4. Flag false (SEDE_OPERATION_AUDIT_ENABLED not 'true') → original scoreboard_commit_mutation, no p_audit_context.
test('clockAudit audit flag false → original scoreboard_commit_mutation, no audit context', async () => {
  const offEnv = {...QA_ENV, SEDE_OPERATION_AUDIT_ENABLED: 'false'};
  const f = await fixture(offEnv, {role: 'admin_club', sede_id: 7});
  try {
    const {status, rpcCalls} = await f.clock('start');
    assert.equal(status, 200);
    assert.equal(rpcCalls[0].name, 'scoreboard_commit_mutation');
    assert.equal(rpcCalls[0].args.p_audit_context, undefined);
  } finally { await f.stop(); }
});

// 5. Legacy admin_sede stays on original scoreboard_commit_mutation (no audit).
test('clockAudit admin_sede → original scoreboard_commit_mutation, no audit', async () => {
  const f = await fixture(QA_ENV, {role: 'admin_sede', sede_id: 7});
  try {
    const {status, rpcCalls} = await f.clock('start');
    assert.equal(status, 200);
    assert.equal(rpcCalls[0].name, 'scoreboard_commit_mutation');
    assert.equal(rpcCalls[0].args.p_audit_context, undefined);
  } finally { await f.stop(); }
});

// 6. Ordinary player/foreign admin → 403, NO rpc.
test('clockAudit player → 403, NO rpc', async () => {
  const f = await fixture(QA_ENV, {role: 'jugador', sede_id: 7});
  try {
    const {status, rpcCalls} = await f.clock('start');
    assert.equal(status, 403);
    assert.equal(rpcCalls.length, 0);
  } finally { await f.stop(); }
});
test('clockAudit foreign admin_club → 403, NO rpc', async () => {
  const f = await fixture(QA_ENV, {role: 'admin_club', sede_id: 99});
  try {
    const {status, rpcCalls} = await f.clock('start');
    assert.equal(status, 403);
    assert.equal(rpcCalls.length, 0);
  } finally { await f.stop(); }
});

// 7. Unauthenticated → 401, NO rpc.
test('clockAudit unauth → 401, NO rpc', async () => {
  const f = await fixture(QA_ENV, {role: 'admin_club', sede_id: 7});
  try {
    const {status, rpcCalls} = await f.clock('start', {auth: ''});
    assert.equal(status, 401);
    assert.equal(rpcCalls.length, 0);
  } finally { await f.stop(); }
});

// 8. Audited RPC returns PGRST202 → 503, no silent fallback to legacy write.
test('clockAudit audited RPC PGRST202 → 503, no fallback', async () => {
  const f = await fixture(QA_ENV, {role: 'admin_club', sede_id: 7}, {}, {rpcError: 'PGRST202'});
  try {
    const {status, rpcCalls} = await f.clock('start');
    assert.equal(status, 503);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'scoreboard_commit_mutation_audited');
  } finally { await f.stop(); }
});
