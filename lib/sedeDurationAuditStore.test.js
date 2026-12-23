import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createSedeDurationAudited, updateSedeDurationAudited, deleteSedeDurationAudited } from './sedeDurationAuditStore.js';
import { sedeOperationAuditEnabled, auditSummary } from './sedeOperationAudit.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

async function makeDb(t) {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create table public.sedes (id bigint primary key, alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean);
    insert into public.sedes (id, alta_estado, tipo_sede, licencia_activa) values (4, 'habilitada', 'reservable', true);
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.sedes_duraciones (
      id bigint generated always as identity primary key,
      sede_id bigint, duracion_minutos int, precio int, activo boolean, deporte text
    );
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  const pool = { connect: async () => ({ query: (sql, params) => db.query(sql, params), release: () => {} }) };
  return { db, pool };
}

const env={BACKEND_RUNTIME_MODE:'staging',SEDE_OPERATION_AUDIT_ENABLED:'true',ALTA_SEDE_ENABLED:'true',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',RENDER_GIT_COMMIT:'0'.repeat(40)};

test('create records actor + action with static labels, never raw price/body', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4)`, [UUID_A]);
  const res = await createSedeDurationAudited(pool, { sedeId: 4, actorId: UUID_A, actorName: 'Admin', row: { duracion_minutos: 60, precio: 1200, activo: true, deporte: 'padbol' }, env });
  assert.equal(res.duracion.duracion_minutos, 60);
  assert.equal(res.duracion.precio, 1200);
  const audit = await db.query(`select accion, actor_name, resumen from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'sede_duration:create');
  assert.equal(audit.rows[0].actor_name, 'Admin');
  assert.ok(/Duración de la sede creada/.test(audit.rows[0].resumen));
  assert.ok(!/1200/.test(audit.rows[0].resumen), 'no raw price in history');
});

test('update no-op writes nothing and records no history', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4)`, [UUID_A]);
  await db.query(`insert into public.sedes_duraciones (sede_id, duracion_minutos, precio, activo, deporte) values (4, 60, 1200, true, 'padbol')`);
  const row = await db.query(`select id from public.sedes_duraciones where sede_id=4`);
  const res = await updateSedeDurationAudited(pool, { sedeId: 4, rowId: Number(row.rows[0].id), actorId: UUID_A, actorName: 'Admin', patch: { precio: 1200 }, env });
  assert.equal(res.noOp, true);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('foreign/non-admin/ambiguous grant denied with no history', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 9)`, [UUID_B]);
  await assert.rejects(() => createSedeDurationAudited(pool, { sedeId: 4, actorId: UUID_B, actorName: 'Foreign', row: { duracion_minutos: 60, precio: 100 }, env }), /DURATION_FORBIDDEN/);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('ambiguous multiple role grants are rejected', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4), ($1, 'admin_club', 9)`, [UUID_A]);
  await assert.rejects(() => createSedeDurationAudited(pool, { sedeId: 4, actorId: UUID_A, actorName: 'Ambiguous', row: { duracion_minutos: 60, precio: 100 }, env }), /DURATION_ROLE_AMBIGUOUS/);
});

test('audit insert failure rolls the actual create back', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'super_admin', null)`, [UUID_A]);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  await assert.rejects(() => createSedeDurationAudited(pool, { sedeId: 4, actorId: UUID_A, actorName: 'SA', row: { duracion_minutos: 60, precio: 100 }, env }));
  const rows = await db.query(`select count(*)::int as n from public.sedes_duraciones`);
  assert.equal(rows.rows[0].n, 0, 'create rolled back');
});

test('delete soft-deletes and records history; repeat delete is a no-op', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4)`, [UUID_A]);
  await db.query(`insert into public.sedes_duraciones (sede_id, duracion_minutos, precio, activo, deporte) values (4, 60, 1200, true, 'padbol')`);
  const row = await db.query(`select id from public.sedes_duraciones where sede_id=4`);
  const rowId = Number(row.rows[0].id);
  const res = await deleteSedeDurationAudited(pool, { sedeId: 4, rowId, actorId: UUID_A, actorName: 'Admin', env });
  assert.equal(res.soft_deleted, true);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 1);
  const again = await deleteSedeDurationAudited(pool, { sedeId: 4, rowId, actorId: UUID_A, actorName: 'Admin', env });
  assert.equal(again.noOp, true);
  const audit2 = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit2.rows[0].n, 1, 'repeat delete no extra history');
});

test('flag false keeps old route behavior', () => {
  assert.equal(sedeOperationAuditEnabled({ BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'false' }), false);
});

test('auditSummary localizes duration actions with allowlisted labels only', () => {
  assert.equal(auditSummary('sede_duration:update', ['precio', 'activo', 'secret']), 'Duración de la sede actualizada: Precio, Activo');
});

test('store rejects non-allowlisted SQL columns, invalid money/minutes/active values before a lease',async()=>{
 let leased=0;const pool={connect:async()=>{leased++;throw Error('must not lease')}};const input={sedeId:4,rowId:1,actorId:UUID_A,env};
 for(const patch of [{"precio = 0; delete from public.sedes --":1},{sede_id:9},{precio:-1},{precio:NaN},{activo:'false'},{duracion_minutos:2},{deporte:{bad:true}}])await assert.rejects(()=>updateSedeDurationAudited(pool,{...input,patch}),{status:400});assert.equal(leased,0);
 await assert.rejects(()=>createSedeDurationAudited(pool,{...input,row:{duracion_minutos:60,precio:1},env:{...env,SUPABASE_URL:'https://wrong.invalid'}}),{code:'QA_RUNTIME_UNAVAILABLE'});await assert.rejects(()=>deleteSedeDurationAudited(pool,{...input,env:{...env,SEDE_OPERATION_AUDIT_ENABLED:'false'}}),{code:'AUDIT_DISABLED'});assert.equal(leased,0);
});
