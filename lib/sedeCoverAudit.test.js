import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import sharp from 'sharp';
import { createSedeCoverStore } from './sedeCoverQa.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table public.sedes (id bigint primary key, alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean);
    insert into public.sedes (id, alta_estado, tipo_sede, licencia_activa) values (4, 'habilitada', 'reservable', true);
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.sedes_mi_sede_settings (sede_id bigint primary key, revision int, settings jsonb, updated_by uuid, updated_at timestamptz default clock_timestamp());
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  const pool = { leases: 0, connect: async () => { pool.leases++; return { query: (sql, params) => db.query(sql, params), release: () => {} }; } };
  return { db, pool };
}

const env = { BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'true', ALTA_SEDE_ENABLED: 'true', OUTBOUND_DELIVERY_ENABLED: 'false', BACKGROUND_JOBS_ENABLED: 'false', PUSH_SEND_ENABLED: 'false', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g', RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', RENDER_GIT_COMMIT: '0'.repeat(40) };

async function coverBody(revision = 0) {
  const bytes = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#476541' } }).png().toBuffer();
  return { portada_qa: true, mime_type: 'image/png', expected_revision: revision, foto_base64: bytes.toString('base64') };
}

function makeStorage() {
  const uploaded = new Map();
  const storage={
    uploads: 0,
    getBucket: async () => ({ data: { id: 'sedes', public: false, file_size_limit: 5242880, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'] } }),
    createBucket: async () => ({ data: { name: 'sedes' } }),
    from: () => ({
      upload: async (path, bytes) => { storage.uploads++;uploaded.set(path, bytes); return { data: { path }, error: null }; },
      download: async (path) => ({ data: { arrayBuffer: async () => { const b = uploaded.get(path) || Buffer.alloc(0); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } }, error: null }),
      createSignedUrl: async (path) => ({ data: { signedUrl: `https://qa.invalid/${path}?t=signed` }, error: null }),
    }),
    _uploaded: uploaded,
  };return storage;
}

async function seedGrant(db, user, role, sedeId) {
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, $2, $3)`, [user, role, sedeId]);
}

test('success writes real metadata + same-client audit with bounded public actor name', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const storage = makeStorage();
  const store = createSedeCoverStore({ pool, storage, env });
  const res = await store.save(UUID_A, 4, await coverBody(0), 'Admin Club');
  assert.equal(res.idempotent, false);
  const settings = await db.query(`select revision, settings from public.sedes_mi_sede_settings where sede_id=4`);
  assert.equal(Number(settings.rows[0].revision), 1);
  assert.ok(settings.rows[0].settings.portada_qa.hash, 'metadata written');
  const audit = await db.query(`select accion, actor_name, actor_role, revision, resumen from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'sede_cover:update');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
  assert.equal(audit.rows[0].actor_role, 'admin_club');
  assert.equal(Number(audit.rows[0].revision), 1);
  assert.ok(!/portada_|sha256|[0-9a-f]{64}|signedUrl|Bearer/.test(audit.rows[0].resumen), 'summary is static, no hash/path/url/values');
});

test('same-hash idempotent save records no audit and no revision advance', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const storage = makeStorage();
  const store = createSedeCoverStore({ pool, storage, env });
  const body = await coverBody(0);
  await store.save(UUID_A, 4, body, 'Admin Club');
  const res2 = await store.save(UUID_A, 4, { ...body, expected_revision: 1 }, 'Admin Club');
  assert.equal(res2.idempotent, true);
  const settings = await db.query(`select revision from public.sedes_mi_sede_settings where sede_id=4`);
  assert.equal(Number(settings.rows[0].revision), 1, 'revision not advanced on idempotent');
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 1, 'only the first real write recorded');
});

test('audit insert failure rolls back metadata/revision and leaves no public reference', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'super_admin', null);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  const store = createSedeCoverStore({ pool, storage: makeStorage(), env });
  const bodySA = await coverBody(0);
  await assert.rejects(() => store.save(UUID_A, 4, bodySA, 'SA'));
  const settings = await db.query(`select revision, settings from public.sedes_mi_sede_settings where sede_id=4`);
  assert.equal(settings.rows.length, 0, 'metadata rolled back, no public reference');
});

test('fresh foreign/ambiguous role is rejected before any storage upload', async (t) => {
  const { db, pool } = await makeDb(t);
  const storage = makeStorage();
  await seedGrant(db, UUID_B, 'admin_club', 9);
  const store = createSedeCoverStore({ pool, storage, env });
  const bodyForeign = await coverBody(0);
  await assert.rejects(() => store.save(UUID_B, 4, bodyForeign, 'Foreign'), /COVER_ROLE_FORBIDDEN/);
  assert.equal(storage._uploaded.size, 0, 'no upload on foreign role');
  assert.equal(storage.uploads, 0);
  await db.query(`delete from public.user_roles`);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4), ($1, 'admin_club', 9)`, [UUID_A]);
  const bodyAmbiguous = await coverBody(0);
  await assert.rejects(() => store.save(UUID_A, 4, bodyAmbiguous, 'Ambiguous'), /COVER_ROLE_AMBIGUOUS/);
  assert.equal(storage._uploaded.size, 0);
  assert.equal(storage.uploads, 0);
});

test('audit true + missing pool fails 503 typed before any lease', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const storage = makeStorage();
  const store = createSedeCoverStore({ pool: null, storage, env });
  const body = await coverBody(0);
  await assert.rejects(() => store.save(UUID_A, 4, body, 'Admin Club'), e => e.status === 503 && e.code === 'QA_AUDIT_POOL_UNAVAILABLE');
  assert.equal(storage.uploads, 0);
  assert.equal(storage._uploaded.size, 0);
});

test('mixed staging project identity rejects before lease with zero leases/zero uploads', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const storage = makeStorage();
  const mixed = { ...env, RENDER_SERVICE_ID: 'srv-not-qa' };
  const store = createSedeCoverStore({ pool, storage, env: mixed });
  const body = await coverBody(0);
  await assert.rejects(() => store.save(UUID_A, 4, body, 'Admin Club'), e => e.status === 503 && e.code === 'QA_RUNTIME_UNAVAILABLE');
  assert.equal(pool.leases, 0, 'no lease on mixed staging project');
  assert.equal(storage.uploads, 0);
  assert.equal(storage._uploaded.size, 0);
});

test('flag false preserves original behavior: no audit, no exact-role requirement', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createSedeCoverStore({ pool, storage: makeStorage(), env: { ...env, SEDE_OPERATION_AUDIT_ENABLED: 'false' } });
  const res = await store.save(UUID_A, 4, await coverBody(0), 'Admin Club');
  assert.equal(res.idempotent, false);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0, 'no audit when flag false');
});

test('production non-QA identity falls back to legacy save (no audit, no lease rejection)', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createSedeCoverStore({ pool, storage: makeStorage(), env: { ...env, BACKEND_RUNTIME_MODE: 'production', RENDER_SERVICE_ID: 'srv-not-qa' } });
  const res = await store.save(UUID_A, 4, await coverBody(0), 'Admin Club');
  assert.equal(res.idempotent, false, 'legacy save still works');
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0, 'no audit when not exact QA');
});


test('audit failure preserves an existing cover and the exact previous settings revision',async(t)=>{
 const {db,pool}=await makeDb(t);await seedGrant(db,UUID_A,'admin_club',4);
 const old={path:`4/fotos/portada_${'1'.repeat(64)}.png`,hash:'1'.repeat(64),revision:3};
 const settings={portada_qa:old,existingSetting:{unchanged:true}};
 await db.query('insert into public.sedes_mi_sede_settings(sede_id,revision,settings,updated_by) values(4,7,$1::jsonb,$2)',[JSON.stringify(settings),UUID_A]);
 await db.query('drop table public.sedes_operacion_auditoria');
 const storage=makeStorage(),store=createSedeCoverStore({pool,storage,env});
 const body=await coverBody(3);await assert.rejects(()=>store.save(UUID_A,4,body,'Club'));
 const after=(await db.query('select revision,settings from public.sedes_mi_sede_settings where sede_id=4')).rows[0];
 assert.equal(after.revision,7);assert.deepEqual(after.settings,settings);assert.equal(storage.uploads,1,'immutable uploaded object may remain unreferenced, old cover reference preserved');
});
