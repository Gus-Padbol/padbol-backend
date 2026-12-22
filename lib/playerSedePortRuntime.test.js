import test from 'node:test';
import assert from 'node:assert/strict';
import { qaGuardRequired, assertQaRuntime, createQaGuardedPool, portEnvironment, portContractMarker, QA_PROJECT, QA_SERVICE, QA_URL, PORT_CONTRACT } from './playerSedePortRuntime.js';
import { assertQaRuntime as strictQa, qaGuardRequired as strictRequired } from './sedeQaRuntimeGuard.js';
import { PRODUCTION_IDENTITY } from './playerSedeProductionGate.js';

const prod={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,RENDER_GIT_COMMIT:'a'.repeat(40)};
const qa={BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,RENDER_GIT_COMMIT:'b'.repeat(40)};

test('production contract shim admits the fixed production gate without touching QA strictness', () => {
  const prodRuntime={mode:'production',staging:false};
  assert.equal(qaGuardRequired(prodRuntime,prod),true);
  const marker=assertQaRuntime(prodRuntime,prod);
  assert.equal(marker.contract,PORT_CONTRACT);assert.equal(marker.environment,'production');
  assert.equal(portEnvironment(prodRuntime,prod),'production');
  assert.deepEqual(portContractMarker(prodRuntime,prod),{contract:PORT_CONTRACT,environment:'production'});
  const qaRuntime={mode:'staging',staging:true};
  assert.equal(qaGuardRequired(qaRuntime,qa),true);
  assert.throws(()=>strictQa({mode:'production',staging:false},prod),e=>e.code==='QA_RUNTIME_UNAVAILABLE');
  assert.throws(()=>strictQa(qaRuntime,{...qa,RENDER_SERVICE_ID:'srv-wrong'}),e=>e.code==='QA_RUNTIME_UNAVAILABLE');
});

test('disabled production gate is not admitted and guarded pool fails closed', () => {
  const offRuntime={mode:'production',staging:false};
  const off={...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'};
  assert.equal(qaGuardRequired(offRuntime,off),false);
  assert.equal(portEnvironment(offRuntime,off),'legacy');
  assert.throws(()=>assertQaRuntime(offRuntime,off),e=>e.code==='PLAYER_SEDE_PRODUCTION_DISABLED');
  const pool={query:()=>'ok'};const guarded=createQaGuardedPool(pool,{runtime:offRuntime,env:off});
  assert.throws(()=>guarded.query('select 1'),e=>e.code==='PLAYER_SEDE_PRODUCTION_DISABLED');
  assert.notEqual(createQaGuardedPool(pool,{runtime:{mode:'production',staging:false},env:prod}),pool);
});

test('validated production contract names remain historical but marker is neutral', () => {
  const marker=portContractMarker({mode:'production',staging:false},prod);
  assert.equal(marker.contract,'player-sede-v2');
  assert.equal(marker.environment,'production');
  assert.equal(JSON.stringify(marker).includes('qa'),false);
});

test('production PG wrapper verifies the actual production client before any business query', async () => {
  const { createQaGuardedPool } = await import('./playerSedePortRuntime.js');
  const direct = { connectionParameters: { host: 'db.vpldffhsxhgnmitiikof.supabase.co', user: 'postgres', database: 'postgres' }, release() {}, async query(sql) {
    if (sql.startsWith('BEGIN READ ONLY')) return { rows: [] };
    if (sql.includes('current_database()')) return { rows: [{ database_name: 'postgres', sql_role: 'postgres', readonly: 'on' }] };
    if (sql === 'ROLLBACK') return { rows: [] };
    return { rows: [{ business: true }] };
  } };
  const pool = { async connect() { return direct; } };
  const wrapper = createQaGuardedPool(pool, { runtime: { mode: 'production', staging: false }, env: prod });
  assert.notEqual(wrapper, pool);
  const result = await wrapper.query('select 1 as business');
  assert.deepEqual(result.rows, [{ business: true }]);
  const leased = await wrapper.connect();
  assert.equal(leased, direct);
});

test('production URL with a QA client refuses before business queries and releases it', async () => {
  const { createQaGuardedPool } = await import('./playerSedePortRuntime.js');
  let business = 0, destroyed = 0;
  const qaClient = { connectionParameters: { host: `db.${QA_PROJECT}.supabase.co`, user: 'postgres', database: 'postgres' }, release(flag) { if (flag) destroyed++; }, async query() { business++; return { rows: [] }; } };
  const wrapper = createQaGuardedPool({ async connect() { return qaClient; } }, { runtime: { mode: 'production', staging: false }, env: prod });
  await assert.rejects(() => wrapper.query('select 1'), e => e.code === 'PLAYER_SEDE_DB_IDENTITY_INVALID' && e.status === 503 && !String(e.message).includes('supabase'));
  assert.equal(business, 0); assert.equal(destroyed, 1);
});

test('pooler production client is accepted but wrong database/user/read-only metadata is rejected', async () => {
  const { createQaGuardedPool } = await import('./playerSedePortRuntime.js');
  const pooled = { connectionParameters: { host: 'aws-0-us-east-1.pooler.supabase.com', user: `postgres.${PRODUCTION_IDENTITY.project_ref}`, database: 'postgres' }, release() {}, async query(sql) {
    if (sql.startsWith('BEGIN READ ONLY')) return { rows: [] };
    if (sql.includes('current_database()')) return { rows: [{ database_name: 'postgres', sql_role: 'postgres', readonly: 'on' }] };
    if (sql === 'ROLLBACK') return { rows: [] };
    return { rows: [{ ok: true }] };
  } };
  const wrapper = createQaGuardedPool({ async connect() { return pooled; } }, { runtime: { mode: 'production', staging: false }, env: prod });
  assert.deepEqual((await wrapper.query('select 1')).rows, [{ ok: true }]);
});

test('valid production host but read-only/current-user/database metadata mismatch is rejected', async () => {
  const { createQaGuardedPool } = await import('./playerSedePortRuntime.js');
  for (const metadata of [
    { database_name: 'postgres', sql_role: 'postgres', readonly: 'off' },
    { database_name: 'other', sql_role: 'postgres', readonly: 'on' },
    { database_name: 'postgres', sql_role: 'anon', readonly: 'on' },
  ]) {
    let business = 0, rolledBack = 0;
    const client = { connectionParameters: { host: 'db.vpldffhsxhgnmitiikof.supabase.co', user: 'postgres', database: 'postgres' }, release() {}, async query(sql) {
      if (sql.startsWith('BEGIN READ ONLY')) return { rows: [] };
      if (sql.includes('current_database()')) return { rows: [metadata] };
      if (sql === 'ROLLBACK') { rolledBack++; return { rows: [] }; }
      business++; return { rows: [] };
    } };
    const wrapper = createQaGuardedPool({ async connect() { return client; } }, { runtime: { mode: 'production', staging: false }, env: prod });
    await assert.rejects(() => wrapper.query('select 1'), e => e.code === 'PLAYER_SEDE_DB_IDENTITY_INVALID');
    assert.equal(business, 0); assert.equal(rolledBack, 1);
  }
});

test('a failed ROLLBACK destroys the client and rejects without business query or reuse', async () => {
  const { createQaGuardedPool } = await import('./playerSedePortRuntime.js');
  let business = 0, destroyed = 0, releases = 0, rollbacks = 0;
  const client = { connectionParameters: { host: 'db.vpldffhsxhgnmitiikof.supabase.co', user: 'postgres', database: 'postgres' }, destroy() { destroyed++; }, release(flag) { releases++; if (flag) destroyed++; }, async query(sql) {
    if (sql.startsWith('BEGIN READ ONLY')) return { rows: [] };
    if (sql.includes('current_database()')) return { rows: [{ database_name: 'postgres', sql_role: 'postgres', readonly: 'on' }] };
    if (sql === 'ROLLBACK') { rollbacks++; throw new Error('rollback failed'); }
    business++; return { rows: [] };
  } };
  const wrapper = createQaGuardedPool({ async connect() { return client; } }, { runtime: { mode: 'production', staging: false }, env: prod });
  await assert.rejects(() => wrapper.query('select business'), e => e.code === 'PLAYER_SEDE_DB_ROLLBACK_FAILED' && e.status === 503);
  await assert.rejects(() => wrapper.connect(), e => e.code === 'PLAYER_SEDE_DB_ROLLBACK_FAILED');
  assert.equal(business, 0); assert.ok(destroyed >= 1); assert.ok(releases >= 1); assert.ok(rollbacks >= 1);
});

test('verified production pool wrapper is idempotent and is not wrapped twice', async () => {
  const { createQaGuardedPool } = await import('./playerSedePortRuntime.js');
  const client = { connectionParameters: { host: 'db.vpldffhsxhgnmitiikof.supabase.co', user: 'postgres', database: 'postgres' }, release() {}, async query(sql) {
    if (sql.startsWith('BEGIN READ ONLY')) return { rows: [] };
    if (sql.includes('current_database()')) return { rows: [{ database_name: 'postgres', sql_role: 'postgres', readonly: 'on' }] };
    if (sql === 'ROLLBACK') return { rows: [] };
    return { rows: [{ ok: true }] };
  } };
  const first = createQaGuardedPool({ async connect() { return client; } }, { runtime: { mode: 'production', staging: false }, env: prod });
  const second = createQaGuardedPool(first, { runtime: { mode: 'production', staging: false }, env: prod });
  assert.equal(second, first);
  assert.deepEqual((await second.query('select 1')).rows, [{ ok: true }]);
});
