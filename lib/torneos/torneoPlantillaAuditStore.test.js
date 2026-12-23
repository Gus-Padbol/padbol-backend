import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createTorneoPlantillaAuditStore } from './torneoPlantillaAuditStore.js';
import { mountTorneoPlantillasRoutes } from '../../routes/torneoPlantillas.js';
import {backendRuntime} from '../backendRuntime.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table public.sedes (id bigint primary key, alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean);
    insert into public.sedes (id, alta_estado, tipo_sede, licencia_activa) values (4, 'habilitada', 'reservable', true);
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.canchas (id bigint primary key, sede_id bigint, deporte text, estado text);
    insert into public.canchas (id, sede_id, deporte, estado) values (1, 4, 'padbol', 'activa'), (2, 4, 'padbol', 'inactiva'), (3, 9, 'padbol', 'activa');
    create table public.torneo_plantillas (
      id bigserial primary key,
      sede_id bigint not null, created_by uuid not null, nombre text not null, config jsonb not null default '{}'::jsonb,
      idempotency_key text not null, request_hash text not null,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz null
    );
    create unique index torneo_plantillas_idempotency_uq on public.torneo_plantillas (sede_id, created_by, idempotency_key) where deleted_at is null;
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  const pool = { leases: 0, connect: async () => { pool.leases++; return { query: (sql, params) => db.query(sql, params), release: () => {} }; } };
  return { db, pool };
}

const env = { BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'true', ALTA_SEDE_ENABLED: 'true', OUTBOUND_DELIVERY_ENABLED: 'false', BACKGROUND_JOBS_ENABLED: 'false', PUSH_SEND_ENABLED: 'false', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g', RENDER_EXTERNAL_URL: 'https://padbol-backend-qa.onrender.com', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', RENDER_GIT_COMMIT: '0'.repeat(40) };

async function seedGrant(db, user, role, sedeId) {
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, $2, $3)`, [user, role, sedeId]);
}

const config = { deporte: 'padbol', formato_equipo: 'dobles' };

test('create inserts template + audit with bounded actor, static summary', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createTorneoPlantillaAuditStore({ pool });
  const res = await store.create({ sedeId: 4, actorId: UUID_A, actorName: 'Admin Club', nombre: 'Plantilla QA', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env });
  assert.equal(res.idempotent, false);
  assert.equal(res.plantilla.nombre, 'Plantilla QA');
  const audit = await db.query(`select accion, actor_name, actor_role, resumen from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'template:create');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
  assert.equal(audit.rows[0].actor_role, 'admin_club');
  assert.ok(!/Plantilla QA|padbol|h1|k1|dobles|contacto|@/.test(audit.rows[0].resumen), 'static summary, no config/name/hash/idempotency/contact');
});

test('repeated identical idempotencyKey returns same row with no new audit', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createTorneoPlantillaAuditStore({ pool });
  const first = await store.create({ sedeId: 4, actorId: UUID_A, nombre: 'Plantilla QA', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env });
  const again = await store.create({ sedeId: 4, actorId: UUID_A, nombre: 'Plantilla QA', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env });
  assert.equal(again.idempotent, true);
  assert.equal(Number(again.plantilla.id), Number(first.plantilla.id));
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 1, 'no new audit on idempotent replay');
});

test('same idempotencyKey + different payload -> 409 no mutation', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createTorneoPlantillaAuditStore({ pool });
  await store.create({ sedeId: 4, actorId: UUID_A, nombre: 'A', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env });
  await assert.rejects(() => store.create({ sedeId: 4, actorId: UUID_A, nombre: 'B', config, idempotencyKey: 'k1', requestHash: '2222222222222222222222222222222222222222222222222222222222222222', env }), e => e.status === 409 && e.code === 'TEMPLATE_IDEMPOTENCY_CONFLICT');
  const rows = await db.query(`select count(*)::int as n from public.torneo_plantillas`);
  assert.equal(rows.rows[0].n, 1);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 1);
});

test('softDelete once + audit; absent/already-deleted returns null (404, no fabricated success)', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createTorneoPlantillaAuditStore({ pool });
  const created = await store.create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env });
  const del = await store.softDelete({ sedeId: 4, actorId: UUID_A, actorName: 'Admin Club', plantillaId: Number(created.plantilla.id), env });
  assert.equal(del, true);
  const audit = await db.query(`select accion from public.sedes_operacion_auditoria order by id`);
  assert.deepEqual(audit.rows.map(r => r.accion), ['template:create', 'template:delete']);
  const again = await store.softDelete({ sedeId: 4, actorId: UUID_A, actorName: 'Admin Club', plantillaId: Number(created.plantilla.id), env });
  assert.equal(again, null, 'already deleted -> null (404)');
  const absent = await store.softDelete({ sedeId: 4, actorId: UUID_A, actorName: 'Admin Club', plantillaId: 999999, env });
  assert.equal(absent, null);
  const audit2 = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit2.rows[0].n, 2, 'no extra audit on repeat/absent delete');
});

test('audit insert failure rolls back create and soft-delete', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createTorneoPlantillaAuditStore({ pool });
  // create rollback
  await db.query(`drop table public.sedes_operacion_auditoria`);
  await assert.rejects(() => store.create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env }));
  let rows = await db.query(`select count(*)::int as n from public.torneo_plantillas`);
  assert.equal(rows.rows[0].n, 0, 'create rolled back');
  // re-create audit table for soft-delete rollback
  await db.query(`create table public.sedes_operacion_auditoria (id bigint generated always as identity primary key, sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp())`);
  const created = await store.create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config, idempotencyKey: 'k2', requestHash: '2222222222222222222222222222222222222222222222222222222222222222', env });
  await db.query(`drop table public.sedes_operacion_auditoria`);
  await assert.rejects(() => store.softDelete({ sedeId: 4, actorId: UUID_A, actorName: 'Admin Club', plantillaId: Number(created.plantilla.id), env }));
  const row = await db.query(`select deleted_at from public.torneo_plantillas where id=$1`, [Number(created.plantilla.id)]);
  assert.equal(row.rows[0].deleted_at, null, 'soft-delete rolled back');
});

test('fresh foreign/revoked/ambiguous role rejected with no writes', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_B, 'admin_club', 9);
  const store = createTorneoPlantillaAuditStore({ pool });
  await assert.rejects(() => store.create({ sedeId: 4, actorId: UUID_B, nombre: 'P', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env }), /TEMPLATE_ROLE_FORBIDDEN/);
  let rows = await db.query(`select count(*)::int as n from public.torneo_plantillas`);
  assert.equal(rows.rows[0].n, 0);
  await db.query(`delete from public.user_roles`);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4), ($1, 'admin_club', 9)`, [UUID_A]);
  await assert.rejects(() => store.create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env }), /TEMPLATE_ROLE_AMBIGUOUS/);
});

test('audit true + missing pool fails 503 before lease; mixed QA project rejects with 0 leases', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  await assert.rejects(() => createTorneoPlantillaAuditStore({ pool: null }).create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env }), e => e.status === 503 && e.code === 'QA_AUDIT_POOL_UNAVAILABLE');
  const { pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const mixed = { ...env, RENDER_SERVICE_ID: 'srv-not-qa' };
  await assert.rejects(() => createTorneoPlantillaAuditStore({ pool }).create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env: mixed }), e => e.status === 503);
  assert.equal(pool.leases, 0, 'no lease on mixed QA project');
});

test('mounted route flag false uses legacy Supabase branch (no pgPool, no audit)', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const handlers = {};
  const app = { get: () => {}, post: (p, h) => { handlers.post = h; }, delete: (p, h) => { handlers.delete = h; } };
  let inserted = null;
  const q = {
    select: () => q, eq: () => q, is: () => q,
    maybeSingle: async () => ({ data: null, error: null }),
  };
  const supabaseAdmin = {
    from: () => ({
      select: () => q,
      insert: (rows) => { inserted = rows; return { select: () => ({ single: async () => ({ data: { id: 1, nombre: rows[0].nombre, config: rows[0].config, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, error: null }) }) }; },
      update: () => q,
    }),
  };
  mountTorneoPlantillasRoutes(app, {
    supabaseAdmin,
    getAuthenticatedUser: async () => ({ user: { id: UUID_A, user_metadata: { full_name: 'Admin Club' }, email: 'a@x.invalid' } }),
    fetchUserRoleRowForAuthUser: async () => ({ role: 'admin_club', sede_id: 4 }),
    legacySuperAdminEmails: [], runtime: { staging: false }, pgPool: null,
    env: { ...env, SEDE_OPERATION_AUDIT_ENABLED: 'false', RENDER_SERVICE_ID: 'not-qa' },
  });
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handlers.post({ params: { sedeId: '4' }, body: { nombre: 'Plantilla QA', config }, headers: { 'idempotency-key': 'k1' }, get: () => undefined }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(inserted, 'legacy Supabase insert used');
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0, 'no audit when flag false');
});

test('calendar courts validated inside transaction: inactive/foreign court rejected before insert', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 4);
  const store = createTorneoPlantillaAuditStore({ pool });
  const calendar = { cancha_ids: [1, 2], hora_primer_partido: '10:00', bloquear_agenda: true, modo: 'abierta' };
  const cfg = { deporte: 'padbol', calendario_qa: calendar };
  // court 2 is inactive -> rejected
  await assert.rejects(() => store.create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config: cfg, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env }), e => e.status === 400 && e.code === 'TEMPLATE_COURTS_NOT_OWNED');
  // foreign court 3 (sede 9) -> rejected
  await assert.rejects(() => store.create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config: { deporte: 'padbol', calendario_qa: { ...calendar, cancha_ids: [1, 3] } }, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env }), e => e.status === 400 && e.code === 'TEMPLATE_COURTS_NOT_OWNED');
  const rows = await db.query(`select count(*)::int as n from public.torneo_plantillas`);
  assert.equal(rows.rows[0].n, 0, 'no insert on invalid courts');
  // valid court set (only court 1) succeeds and projects cancha_ids [1]
  const ok = await store.create({ sedeId: 4, actorId: UUID_A, nombre: 'P', config: { deporte: 'padbol', calendario_qa: { ...calendar, cancha_ids: [1] } }, idempotencyKey: 'k1', requestHash: '1111111111111111111111111111111111111111111111111111111111111111', env });
  assert.equal(ok.idempotent, false);
  assert.deepEqual(ok.plantilla.config.calendario_qa.cancha_ids, [1]);
});


test('actual audited mounted POST/DELETE preserve response, idempotence and fresh grant with no Supabase IO',async(t)=>{
 const {db}=await makeDb(t);await seedGrant(db,UUID_A,'admin_club',4);
 const pool={connect:async()=>({connectionParameters:{host:'db.vxikhdulhuvghfqeutnp.supabase.co',database:'postgres',user:'postgres'},query:(sql,args)=>db.query(sql,args),release(){}})};
 let supabaseCalls=0;const supabaseAdmin={from(){supabaseCalls++;throw Error('No Supabase IO in audited write path');}};
 const handlers={};const app={get(){},post(path,h){handlers.post=h;},delete(path,h){handlers.delete=h;}};
 mountTorneoPlantillasRoutes(app,{supabaseAdmin,pgPool:pool,env,runtime:backendRuntime(env),getAuthenticatedUser:async()=>({user:{id:UUID_A,user_metadata:{full_name:'Club'}}}),fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:4}),legacySuperAdminEmails:[]});
 const req={params:{sedeId:'4'},body:{nombre:'Plantilla ruta',config},headers:{'idempotency-key':'route-create'}};
 const call=async(kind,request)=>{const res={statusCode:200,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};await handlers[kind](request,res);return res;};
 const first=await call('post',req);assert.equal(first.statusCode,200,JSON.stringify(first.body));assert.equal(first.body.idempotent,false);
 const again=await call('post',req);assert.equal(again.statusCode,200);assert.equal(again.body.idempotent,true);assert.equal(first.body.plantilla.id,again.body.plantilla.id);
 await db.query("update public.user_roles set role='jugador' where user_id=$1",[UUID_A]);
 const revoked=await call('post',req);assert.equal(revoked.statusCode,403,'fresh grant rejects replay after HTTP authorization');
 await db.query("update public.user_roles set role='admin_club' where user_id=$1",[UUID_A]);
 const delReq={params:{sedeId:'4',plantillaId:String(first.body.plantilla.id)}};
 assert.equal((await call('delete',delReq)).statusCode,200);assert.equal((await call('delete',delReq)).statusCode,404);
 assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,2);
 assert.equal(supabaseCalls,0);
});
