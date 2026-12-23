import { mountSedesDuracionesRoutes } from '../routes/sedesDuraciones.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table public.sedes (id bigint primary key, alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean);
    insert into public.sedes (id, alta_estado, tipo_sede, licencia_activa) values (4, 'habilitada', 'reservable', true);
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.sedes_duraciones (
      id bigint generated always as identity primary key,
      sede_id bigint, duracion_minutos int, precio int, activo boolean default true, deporte text
    );
    create unique index uq_sedes_duraciones_scope on public.sedes_duraciones (sede_id, duracion_minutos, coalesce(deporte, ''));
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  const pool = { connect: async () => ({ query: (sql, params) => db.query(sql, params), release: () => {} }) };
  return { db, pool };
}

const env = { BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'true', ALTA_SEDE_ENABLED: 'true', OUTBOUND_DELIVERY_ENABLED: 'false', BACKGROUND_JOBS_ENABLED: 'false', PUSH_SEND_ENABLED: 'false', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g', RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', RENDER_GIT_COMMIT: '0'.repeat(40) };

function mount({ pool, env: e = env, roleRow = { role: 'admin_club', sede_id: 4 }, user = { id: UUID_A, email: 'admin@x.invalid', user_metadata: { full_name: 'Admin Club' } }, supabaseAdmin }) {
  const handlers = {};
  const app = {
    get: (p, h) => { handlers.get = h; },
    post: (p, h) => { handlers.post = h; },
    patch: (p, h) => { handlers.patch = h; },
    delete: (p, h) => { handlers.delete = h; },
  };
  mountSedesDuracionesRoutes(app, {
    supabaseAdmin: supabaseAdmin || makeSupabaseStub(),
    pgPool: pool,
    getAuthenticatedUser: async () => ({ user }),
    fetchUserRoleRowForAuthUser: async () => roleRow,
    legacySuperAdminEmails: [],
    env: e,
  });
  async function run(method, path, params = {}, body = {}) {
    const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(b) { this.body = b; return this; } };
    await handlers[method]({ params, body, headers: {} }, res);
    return res;
  }
  return { run, handlers };
}

function makeSupabaseStub() {
  const calls = [];
  let singleRow = null;
  const q = {
    select: () => q, eq: () => q, limit: () => q,
    maybeSingle: async () => ({ data: singleRow, error: null }),
    insert: (row) => { calls.push({ kind: 'insert', row }); singleRow = row; return q; },
    update: (row) => { calls.push({ kind: 'update', row }); singleRow = row; return q; },
  };
  const from = () => q;
  // final resolution of the chain returns the last single row
  const origSelect = q.select;
  q.select = () => q;
  q.then=(resolve,reject)=>Promise.resolve({data:singleRow?[singleRow]:[],error:null}).then(resolve,reject);
  return { from, calls, setSingle: (r) => { singleRow = r; }, get single() { return singleRow; }, _chain: q };
}

async function seedGrant(db, user, role, sedeId) {
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, $2, $3)`, [user, role, sedeId]);
}

test('POST creates duration and records actor + action via the mounted route', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const app = mount({ pool });
  const res = await app.run('post', '/api/sedes/4/duraciones', { id: '4' }, { duracion_minutos: 60, precio: 1200, deporte: 'padbol' });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.duracion.duracion_minutos, 60);
  const audit = await db.query(`select accion, actor_name, actor_role from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'sede_duration:create');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
});

test('PATCH and DELETE record their actions; repeated same value is a no-op with no count advance', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  await db.query(`insert into public.sedes_duraciones (sede_id, duracion_minutos, precio, activo, deporte) values (4, 60, 1200, true, 'padbol')`);
  const row = await db.query(`select id from public.sedes_duraciones where sede_id=4`);
  const rowId = String(row.rows[0].id);
  const stub=makeSupabaseStub();stub.setSingle({id:rowId,sede_id:4,duracion_minutos:60,precio:1200,activo:true,deporte:'padbol'});
  const app = mount({ pool,supabaseAdmin:stub });

  const patch = await app.run('patch', `/api/sedes/4/duraciones/${rowId}`, { id: '4', rowId }, { precio: 1300 });
  assert.equal(patch.statusCode, 200);
  assert.equal(patch.body.duracion.precio, 1300);
  // same value no-op
  const patchNoop = await app.run('patch', `/api/sedes/4/duraciones/${rowId}`, { id: '4', rowId }, { precio: 1300 });
  assert.equal(patchNoop.statusCode, 200);
  // soft delete
  const del = await app.run('delete', `/api/sedes/4/duraciones/${rowId}`, { id: '4', rowId });
  assert.equal(del.statusCode, 200);
  assert.equal(del.body.soft_deleted, true);
  // repeat soft-delete no-op
  await app.run('delete', `/api/sedes/4/duraciones/${rowId}`, { id: '4', rowId });
  const audit = await db.query(`select accion from public.sedes_operacion_auditoria order by id`);
  assert.deepEqual(audit.rows.map(r => r.accion), ['sede_duration:update', 'sede_duration:delete'], 'only update + delete recorded (no-ops skipped)');
});

test('missing pool with flag true returns 503 and never writes', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const app = mount({ pool: null });
  const res = await app.run('post', '/api/sedes/4/duraciones', { id: '4' }, { duracion_minutos: 60, precio: 100 });
  assert.equal(res.statusCode, 503);
  const rows = await db.query(`select count(*)::int as n from public.sedes_duraciones`);
  assert.equal(rows.rows[0].n, 0);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('foreign DB role after HTTP auth is denied with no write/audit', async (t) => {
  const { db, pool } = await makeDb(t);
  // HTTP auth says admin_club sede 4, but DB grant is admin_club sede 9
  await seedGrant(db, UUID_A, 'admin_club', 9);
  const app = mount({ pool });
  const res = await app.run('post', '/api/sedes/4/duraciones', { id: '4' }, { duracion_minutos: 60, precio: 100 });
  assert.equal(res.statusCode, 403);
  const rows = await db.query(`select count(*)::int as n from public.sedes_duraciones`);
  assert.equal(rows.rows[0].n, 0);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('audit insert failure rolls back PATCH update and soft DELETE', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  await db.query(`insert into public.sedes_duraciones (sede_id, duracion_minutos, precio, activo, deporte) values (4, 60, 1200, true, 'padbol')`);
  const row = await db.query(`select id from public.sedes_duraciones where sede_id=4`);
  const rowId = String(row.rows[0].id);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  const stub=makeSupabaseStub();stub.setSingle({id:rowId,sede_id:4,duracion_minutos:60,precio:1200,activo:true,deporte:'padbol'});
  const app = mount({ pool,supabaseAdmin:stub });

  const patch = await app.run('patch', `/api/sedes/4/duraciones/${rowId}`, { id: '4', rowId }, { precio: 1300 });
  assert.equal(patch.statusCode, 500);
  let check = await db.query(`select precio from public.sedes_duraciones where id=$1`, [Number(rowId)]);
  assert.equal(check.rows[0].precio, 1200, 'PATCH rolled back');

  const del = await app.run('delete', `/api/sedes/4/duraciones/${rowId}`, { id: '4', rowId });
  assert.equal(del.statusCode, 500);
  check = await db.query(`select activo from public.sedes_duraciones where id=$1`, [Number(rowId)]);
  assert.equal(check.rows[0].activo, true, 'soft DELETE rolled back');
});

test('flag false uses the original Supabase branch with no pgPool dependency and no audit', async (t) => {
  const { db } = await makeDb(t);
  const stub = makeSupabaseStub();
  const app = mount({ pool: null, env: { ...env, SEDE_OPERATION_AUDIT_ENABLED: 'false' }, supabaseAdmin: { from: stub.from } });
  const res = await app.run('post', '/api/sedes/4/duraciones', { id: '4' }, { duracion_minutos: 60, precio: 100 });
  // flag false: the old Supabase branch ran (no audit table dependency; no write to PGlite)
  assert.equal(stub.calls.some(c => c.kind === 'insert'), true, 'old Supabase insert used');
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});
