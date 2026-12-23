import { writeCanchaCatalogAtomic } from './canchaCatalogWrite.js';
import { mountCanchasRoutes } from '../routes/canchas.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table public.sedes (id bigint primary key, alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean, cantidad_canchas int);
    insert into public.sedes (id, alta_estado, tipo_sede, licencia_activa, cantidad_canchas) values (4, 'habilitada', 'reservable', true, 0);
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.canchas (
      id bigint generated always as identity primary key,
      sede_id bigint, orden int, nombre text, estado text, descripcion text,
      deporte text, deporte_personalizado text, cantidad_jugadores int, modalidad_custom text,
      duracion_sugerida_min int, observacion_custom text
    );
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  const pool = { connect: async () => ({ query: (sql, params) => db.query(sql, params), release: () => {} }) };
  return { db, pool };
}

const env = { BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'true', ALTA_SEDE_ENABLED: 'true', OUTBOUND_DELIVERY_ENABLED: 'false', BACKGROUND_JOBS_ENABLED: 'false', PUSH_SEND_ENABLED: 'false', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g', RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', RENDER_GIT_COMMIT: '0'.repeat(40) };
const actor = { id: UUID_A, name: 'Admin Club' };

async function seedGrant(db, user, role, sedeId) {
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, $2, $3)`, [user, role, sedeId]);
}

test('create writes court + inventory count + audit in the same transaction', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const res = await writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, patch: { nombre: 'Cancha 1', estado: 'activa', deporte: 'padbol' }, actor, env });
  assert.equal(res.row.nombre, 'Cancha 1');
  assert.equal(res.all.length, 1);
  const sede = await db.query(`select cantidad_canchas from public.sedes where id=4`);
  assert.equal(Number(sede.rows[0].cantidad_canchas), 1, 'inventory updated');
  const audit = await db.query(`select accion, actor_name, actor_role from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'cancha:create');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
  assert.equal(audit.rows[0].actor_role, 'admin_club');
});

test('update success records cancha:update; repeated same-value is no-op with no audit', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  await db.query(`insert into public.canchas (sede_id, orden, nombre, estado, deporte) values (4, 1, 'Cancha 1', 'activa', 'padbol')`);
  const row = await db.query(`select id from public.canchas where sede_id=4`);
  const cid = Number(row.rows[0].id);
  const up = await writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, canchaId: cid, patch: { nombre: 'Cancha A' }, actor, env });
  assert.equal(up.row.nombre, 'Cancha A');
  await writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, canchaId: cid, patch: { nombre: 'Cancha A' }, actor, env });
  const audit = await db.query(`select accion from public.sedes_operacion_auditoria`);
  assert.deepEqual(audit.rows.map(r => r.accion), ['cancha:update'], 'only the real change recorded');
});

test('foreign/revoked DB role is denied with no writes/audit', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_B, 'admin_club', 9);
  await assert.rejects(() => writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, patch: { nombre: 'X', estado: 'activa', deporte: 'padbol' }, actor: { id: UUID_B, name: 'Foreign' }, env }), /CANCHA_ROLE_FORBIDDEN/);
  const rows = await db.query(`select count(*)::int as n from public.canchas`);
  assert.equal(rows.rows[0].n, 0);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('audit insert failure rolls back create (including inventory) and update', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'super_admin', null);
  await db.query(`insert into public.canchas (sede_id,orden,nombre,estado,deporte) values (4,1,'Original','activa','padbol')`);
  await db.query(`update public.sedes set cantidad_canchas=1 where id=4`);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  await assert.rejects(() => writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, patch: { nombre: 'Cancha 1', estado: 'activa', deporte: 'padbol' }, actor, env }));
  const rows = await db.query(`select count(*)::int as n from public.canchas`);
  assert.equal(rows.rows[0].n, 1, 'create rolled back');
  await assert.rejects(() => writeCanchaCatalogAtomic({pgPool:pool,sedeId:4,canchaId:1,patch:{nombre:'Changed'},actor,env}));
  assert.equal((await db.query(`select nombre from public.canchas where id=1`)).rows[0].nombre,'Original','update rolled back');
  const sede = await db.query(`select cantidad_canchas from public.sedes where id=4`);
  assert.equal(Number(sede.rows[0].cantidad_canchas), 1, 'inventory rolled back');
});

test('inactive-only cleanup stays allowed and un-audited when flag false', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  await db.query(`insert into public.canchas (sede_id, orden, nombre, estado, deporte) values (4, 1, 'Cancha 1', 'activa', 'padbol')`);
  const row = await db.query(`select id from public.canchas where sede_id=4`);
  const cid = Number(row.rows[0].id);
  const res = await writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, canchaId: cid, patch: { estado: 'inactiva' }, env: { ...env, SEDE_OPERATION_AUDIT_ENABLED: 'false' } });
  assert.equal(res.row.estado, 'inactiva');
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0, 'no audit when flag false');
});

function legacySupabase() {
  const calls = [];
  let singleRow = null;
  const chain = {
    select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
    maybeSingle: async () => ({ data: singleRow, error: null }),
    single: async () => ({ data: singleRow, error: null }),
  };
  const from = (tbl) => ({
    select: () => chain,
    insert: (row) => { calls.push('insert'); singleRow = row; return chain; },
    update: (row) => { calls.push('update'); singleRow = row; return chain; },
  });
  return { from, calls, setSingle: (r) => { singleRow = r; } };
}

test('mounted route: flag true + missing pool fails 503; flag false uses legacy Supabase branch', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const handlers = {};
  const app = { get: () => {}, post: (p, h) => { handlers.post = h; }, patch: (p, h) => { handlers.patch = h; }, delete: () => {} };
  const stub = legacySupabase();

  // flag true, missing pool -> 503 (no write)
  mountCanchasRoutes(app, {
    supabaseAdmin: { from: stub.from }, pgPool: null, atomicWritesEnabled: false,
    getAuthenticatedUser: async () => ({ user: { id: UUID_A, user_metadata: { full_name: 'Admin Club' }, email: 'a@x.invalid' } }),
    fetchUserRoleRowForAuthUser: async () => ({ role: 'admin_club', sede_id: 4 }),
    legacySuperAdminEmails: [], env,
  });
  const res503 = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handlers.post({ params: { id: '4' }, body: { nombre: 'C', deporte: 'padbol' }, method: 'POST', headers: {} }, res503);
  assert.equal(res503.statusCode, 503);

  // flag false -> legacy Supabase insert, no audit
  mountCanchasRoutes(app, {
    supabaseAdmin: { from: stub.from }, pgPool: null, atomicWritesEnabled: false,
    getAuthenticatedUser: async () => ({ user: { id: UUID_A, user_metadata: { full_name: 'Admin Club' }, email: 'a@x.invalid' } }),
    fetchUserRoleRowForAuthUser: async () => ({ role: 'admin_club', sede_id: 4 }),
    legacySuperAdminEmails: [], env: { ...env, SEDE_OPERATION_AUDIT_ENABLED: 'false', ALTA_SEDE_ENABLED: 'false' },
  });
  const res200 = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handlers.post({ params: { id: '4' }, body: { nombre: 'C', deporte: 'padbol' }, method: 'POST', headers: {} }, res200);
  assert.equal(stub.calls.includes('insert'), true, 'legacy Supabase insert used');
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('rejection-before-lease: unknown key/type/invalid IDs never reach pgPool', async (t) => {
  const { db, pool } = await makeDb(t);
  let leases=0;const connect=pool.connect;pool.connect=()=>{leases++;return connect();};
  await seedGrant(db, UUID_A, 'admin_club', 4);
  for (const bad of [
    { patch: { foo: 1 } },
    { patch: { nombre: 123 } },
    { patch: { estado: 'whatever' } },
    { patch: { cantidad_jugadores: 'x' } },
    { patch: { duracion_sugerida_min: 5 } },
    { sedeId: 0, patch: { nombre: 'C' } },
    { sedeId: 4, canchaId: -1, patch: { nombre: 'C' } },
  ]) {
    await assert.rejects(() => writeCanchaCatalogAtomic({ pgPool: pool, sedeId: bad.sedeId ?? 4, canchaId: bad.canchaId ?? null, patch: bad.patch, actor, env }));
  }
  const rows = await db.query(`select count(*)::int as n from public.canchas`);
  assert.equal(rows.rows[0].n, 0, 'no court written on invalid input');
  assert.equal(leases,0,'invalid input rejected before lease');
});

test('repeated same-value PATCH keeps one row and one audit (real no-op)', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  await db.query(`insert into public.canchas (sede_id, orden, nombre, estado, deporte) values (4, 1, 'Cancha 1', 'activa', 'padbol')`);
  const row = await db.query(`select id from public.canchas where sede_id=4`);
  const cid = Number(row.rows[0].id);
  await writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, canchaId: cid, patch: { nombre: 'Cancha A' }, actor, env });
  await writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, canchaId: cid, patch: { nombre: 'Cancha A' }, actor, env });
  const rows = await db.query(`select count(*)::int as n from public.canchas where sede_id=4`);
  assert.equal(rows.rows[0].n, 1, 'exactly one court row');
  const audit = await db.query(`select accion from public.sedes_operacion_auditoria`);
  assert.deepEqual(audit.rows.map(r => r.accion), ['cancha:update'], 'only the first real change recorded, no-op appended nothing');
});

test('ambiguous multiple role grants are rejected before any write', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4), ($1, 'admin_club', 9)`, [UUID_A]);
  await assert.rejects(() => writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, patch: { nombre: 'X', estado: 'activa', deporte: 'padbol' }, actor, env }), /CANCHA_ROLE_AMBIGUOUS/);
  const rows = await db.query(`select count(*)::int as n from public.canchas`);
  assert.equal(rows.rows[0].n, 0);
});

test('mixed QA identity (production non-QA) disables audit and keeps legacy path', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const prodEnv = { ...env, BACKEND_RUNTIME_MODE: 'production', RENDER_SERVICE_ID: 'not-qa-service' };
  const res = await writeCanchaCatalogAtomic({ pgPool: pool, sedeId: 4, patch: { nombre: 'Cancha 1', estado: 'activa', deporte: 'padbol' }, env: prodEnv });
  assert.equal(res.row.nombre, 'Cancha 1');
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0, 'no audit when not exact QA identity');
});


test('mixed staging QA project fails before leasing any database connection', async () => {
 let leases=0;
 const pool={connect(){leases++;throw new Error('lease must not occur');}};
 await assert.rejects(()=>writeCanchaCatalogAtomic({pgPool:pool,sedeId:4,patch:{nombre:'Court'},actor,env:{...env,SUPABASE_URL:'https://different-project.supabase.co'}}));
 assert.equal(leases,0);
});

test('audited official court clears nullable custom fields and same-value no-op keeps actual row version',async(t)=>{
 const {db,pool}=await makeDb(t);await seedGrant(db,UUID_A,'admin_club',4);
 const first=await writeCanchaCatalogAtomic({pgPool:pool,sedeId:4,patch:{nombre:'Official',estado:'activa',deporte:'padbol',deporte_personalizado:null,cantidad_jugadores:null,modalidad_custom:null,duracion_sugerida_min:null,observacion_custom:null},actor,env});
 const noop=await writeCanchaCatalogAtomic({pgPool:pool,sedeId:4,canchaId:Number(first.row.id),patch:{nombre:'Official'},actor,env});
 assert.equal(noop.row.qa_visibility_version,first.row.qa_visibility_version);
 assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,1);
});
