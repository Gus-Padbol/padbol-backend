import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  PaymentConnectionError,
  connectionAad,
  createPaymentConnectionStore,
  decryptPaymentSecret,
  encryptPaymentSecret,
  newOAuthState,
  newPkcePair,
  providerAvailability,
  readPaymentConnectionConfig,
  stateAad,
} from './paymentConnections.js';
import {
  manualAvailableFromVenue,
  readPaymentCapabilities,
  refreshPaymentConnection,
  revokePaymentConnection,
} from './paymentConnectionLifecycle.js';

const keyHex = 'd'.repeat(64);
const actorA = '11111111-1111-4111-8111-111111111111';
const env = {
  BACKEND_RUNTIME_MODE: 'staging',
  PAYMENT_CONNECTIONS_ENABLED: 'true',
  PAYMENT_CONNECTIONS_ENCRYPTION_KEY: keyHex,
  PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST: 'https://backend.test',
  MERCADOPAGO_CONNECT_CLIENT_ID: 'mp-client-id',
  MERCADOPAGO_CONNECT_CLIENT_SECRET: 'mp-client-secret',
  MERCADOPAGO_CONNECT_REDIRECT_URI: 'https://backend.test/api/payments/connections/mercadopago/callback',
  STRIPE_CONNECT_CLIENT_ID: 'ca_synthetic_client',
  STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_synthetic_platform_secret',
  MERCADOPAGO_WEBHOOK_SECRET: 'mp_webhook_secret_synthetic',
  STRIPE_CONNECT_WEBHOOK_SECRET: 'stripe_connect_webhook_secret_synthetic',
  STRIPE_CONNECT_REDIRECT_URI: 'https://backend.test/api/payments/connections/stripe/callback',
};
const runtime = { staging: true, mode: 'staging', outboundDeliveryEnabled: true };
const productionEnv = {
  ...env,
  BACKEND_RUNTIME_MODE: 'production',
  PAYMENT_CONNECTIONS_PRODUCTION_ENABLED: 'true',
  PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN: 'https://padbolmatch.com',
  STRIPE_SECRET_KEY: 'sk_live_synthetic_production_secret',
};
const productionRuntime = { staging: false, mode: 'production', outboundDeliveryEnabled: true };

function serializedPool(db) {
  let tail = Promise.resolve();
  return {
    query: (...args) => { const next = tail.then(() => db.query(...args)); tail = next.catch(() => {}); return next; },
    connect: async () => {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const prior = tail;
      tail = prior.then(() => gate);
      await prior;
      return { query: (...args) => db.query(...args), release: () => { release(); } };
    },
  };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

function providerFetch({ tokenBody = {}, tokenStatus = 200, meBody = { id: '42', site_id: 'MLA', country_id: 'AR' }, meStatus = 200, delay = 0, abort = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (abort) throw Object.assign(new Error('aborted synthetic'), { name: 'AbortError' });
    if (String(url).endsWith('/oauth/token')) {
      return response(tokenStatus, tokenStatus === 200 ? {
        access_token: 'new-access', refresh_token: 'new-refresh', live_mode: false, expires_in: 3600, ...tokenBody,
      } : tokenBody);
    }
    if (String(url).endsWith('/users/me')) return response(meStatus, meBody);
    return response(404, {});
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function fixture() {
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated; create role service_role; create table public.sedes(id bigint primary key); insert into public.sedes values (4), (5);');
  await db.exec(await readFile('sql/candidates/20261218_payment_connections_oauth.sql', 'utf8'));
  await db.exec(await readFile('sql/candidates/20261218_payment_connection_lifecycle.sql', 'utf8'));
  return { db, config: readPaymentConnectionConfig(env, runtime), pool: serializedPool(db) };
}

async function insertConnection(db, config, { sede = 4, now = new Date(), tokenExpiresAt = new Date(now.getTime() - 1000), accessToken = 'old-access', refreshToken = 'old-refresh', status = 'connected', capabilities = { site_id: 'MLA' } } = {}) {
  const accountId = '42';
  const tokenEnc = encryptPaymentSecret(accessToken, {
    key: config.key, aad: connectionAad({ sedeId: sede, provider: 'mercadopago', environment: 'test', accountId, purpose: 'access' }),
  });
  const refreshEnc = refreshToken ? encryptPaymentSecret(refreshToken, {
    key: config.key, aad: connectionAad({ sedeId: sede, provider: 'mercadopago', environment: 'test', accountId, purpose: 'refresh' }),
  }) : null;
  await db.query(
    `INSERT INTO public.payment_connections
      (sede_id, provider, environment, provider_account_id, status, capabilities, token_enc, refresh_token_enc, scope, token_expires_at, connected_by, connected_at, last_validated_at, updated_at)
     VALUES ($1,'mercadopago','test',$2,$3,$4,$5,$6,'read_write',$7,$8,$9,$9,$9)`,
    [sede, accountId, status, JSON.stringify(capabilities), tokenEnc, refreshEnc, tokenExpiresAt, actorA, now],
  );
  return { accountId, tokenEnc, refreshEnc };
}

function tokenConfig(config) {
  return { ...config, providers: { ...config.providers, mercadopago: { ...config.providers.mercadopago } } };
}

test('production opt-in is explicit, defaults off, and rejects config/runtime mode crossings', () => {
  const defaultProd = { ...productionEnv };
  delete defaultProd.PAYMENT_CONNECTIONS_PRODUCTION_ENABLED;
  const defaultConfig = readPaymentConnectionConfig(defaultProd, productionRuntime);
  assert.equal(defaultConfig.productionEnabled, false);
  const defaultAvailability = providerAvailability(defaultConfig, 'mercadopago', productionRuntime);
  assert.equal(defaultAvailability.can_connect, false);
  assert.equal(defaultAvailability.reason, 'qa_only');

  const explicitConfig = readPaymentConnectionConfig(productionEnv, productionRuntime);
  assert.equal(explicitConfig.productionEnabled, true);
  assert.equal(explicitConfig.uiOrigin, 'https://padbolmatch.com');
  assert.equal(providerAvailability(explicitConfig, 'mercadopago', productionRuntime).can_connect, true);
  assert.equal(providerAvailability(explicitConfig, 'stripe', productionRuntime).can_connect, true);

  const stagingConfig = readPaymentConnectionConfig(env, runtime);
  assert.equal(stagingConfig.uiOrigin, 'https://padbol-match-dev-juanpi.vercel.app');
  assert.equal(providerAvailability(stagingConfig, 'mercadopago', productionRuntime).reason, 'qa_only');
  assert.equal(providerAvailability(explicitConfig, 'mercadopago', { ...productionRuntime, staging: true }).reason, 'qa_only');

  const noOrigin = { ...productionEnv, PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN: '' };
  const missingOrigin = readPaymentConnectionConfig(noOrigin, productionRuntime);
  assert.equal(providerAvailability(missingOrigin, 'mercadopago', productionRuntime).can_connect, false);
  assert.ok(missingOrigin.providers.mercadopago.missing.includes('PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN'));

  const unknownOrigin = readPaymentConnectionConfig({ ...productionEnv, PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN: 'https://evil.example' }, productionRuntime);
  assert.ok(unknownOrigin.providers.mercadopago.missing.includes('PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN'));

  const wrongKey = readPaymentConnectionConfig({ ...productionEnv, STRIPE_SECRET_KEY: 'sk_test_wrong_mode' }, productionRuntime);
  assert.ok(wrongKey.providers.stripe.missing.includes('STRIPE_SECRET_KEY'));
  assert.equal(providerAvailability(wrongKey, 'stripe', productionRuntime).can_connect, false);
});

test('manual availability reads real settings and never mutates them', () => {
  assert.equal(manualAvailableFromVenue({ config: { activo: true, medios: ['efectivo'] } }), true);
  assert.equal(manualAvailableFromVenue({ config: { activo: false, medios: ['efectivo'] } }), false);
  assert.equal(manualAvailableFromVenue({ config: { activo: true, medios: [] } }), false);
  assert.equal(manualAvailableFromVenue({ config: null, metodo_pago: 'manual' }), true);
  assert.equal(manualAvailableFromVenue({ config: null, metodo_pago: 'stripe' }), false);
});

test('OAuth completion persists Mercado Pago expires_in as token_expires_at UTC', async () => {
  const { db, config, pool } = await fixture();
  try {
    const store = createPaymentConnectionStore({ pool });
    const now = new Date('2026-12-18T18:00:00.000Z');
    const { state, hash } = newOAuthState();
    const pkce = newPkcePair();
    await store.createState({ stateHash: hash, actorId: actorA, sedeId: 4, provider: 'mercadopago', environment: 'test', verifier: { enc: encryptPaymentSecret(pkce.verifier, { key: config.key, aad: stateAad(hash, 'pkce') }) }, now });
    await store.acceptCallback({ stateHash: hash, provider: 'mercadopago', codeEnc: encryptPaymentSecret('code_synthetic', { key: config.key, aad: stateAad(hash, 'code') }), now });
    await store.completeState({
      stateHash: hash, sedeId: 4, provider: 'mercadopago', actorId: actorA, environment: 'test', config, now,
      exchange: async () => ({ provider: 'mercadopago', providerAccountId: '42', environment: 'test', capabilities: { site_id: 'MLA' }, accessToken: 'access-new', refreshToken: 'refresh-new', scope: 'read_write', expiresIn: 3600 }),
    });
    const row = (await db.query('SELECT token_expires_at, refresh_token_enc FROM public.payment_connections WHERE sede_id=4')).rows[0];
    assert.equal(new Date(row.token_expires_at).toISOString(), '2026-12-18T19:00:00.000Z');
    assert.ok(row.refresh_token_enc.startsWith('v1:'));
  } finally { await db.close(); }
});

test('refresh serializes FOR UPDATE, rotates tokens with AAD and is idempotent while fresh', async () => {
  const { db, config, pool } = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    await insertConnection(db, config, { now });
    const fetchImpl = providerFetch();
    const result = await refreshPaymentConnection(pool, { provider: 'mercadopago', sedeId: 4, accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now });
    assert.equal(result.refreshed, true);
    assert.equal(result.expiresAt, '2026-12-18T19:00:00.000Z');
    assert.equal(fetchImpl.calls.length, 2);
    const tokenBody = JSON.parse(fetchImpl.calls[0].options.body);
    assert.equal(tokenBody.grant_type, 'refresh_token');
    assert.equal(tokenBody.test_token, true);
    const row = (await db.query('SELECT token_enc, refresh_token_enc, token_expires_at, refresh_rotated_at, capabilities FROM public.payment_connections WHERE sede_id=4')).rows[0];
    assert.equal(new Date(row.token_expires_at).toISOString(), '2026-12-18T19:00:00.000Z');
    assert.ok(row.refresh_rotated_at);
    assert.equal(row.token_enc.includes('new-access'), false);
    assert.equal(row.refresh_token_enc.includes('new-refresh'), false);
    const access = decryptPaymentSecret(row.token_enc, { key: config.key, aad: connectionAad({ sedeId: 4, provider: 'mercadopago', environment: 'test', accountId: '42', purpose: 'access' }) });
    const refresh = decryptPaymentSecret(row.refresh_token_enc, { key: config.key, aad: connectionAad({ sedeId: 4, provider: 'mercadopago', environment: 'test', accountId: '42', purpose: 'refresh' }) });
    assert.equal(access, 'new-access');
    assert.equal(refresh, 'new-refresh');
    const second = await refreshPaymentConnection(pool, { provider: 'mercadopago', sedeId: 4, accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now });
    assert.equal(second.refreshed, false);
    assert.equal(fetchImpl.calls.length, 2);
  } finally { await db.close(); }
});


test('refresh requires an exact sedeId and rotates only that venue when the same account is linked twice', async () => {
  const { db, config, pool } = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    const initial4 = await insertConnection(db, config, { sede: 4, now, accessToken: 'access-sede-4', refreshToken: 'refresh-sede-4' });
    await insertConnection(db, config, { sede: 5, now, accessToken: 'access-sede-5', refreshToken: 'refresh-sede-5' });
    const fetchImpl = providerFetch();
    await assert.rejects(
      refreshPaymentConnection(pool, { accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now }),
      error => error instanceof PaymentConnectionError && error.code === 'PAYMENT_SEDE_ID_REQUIRED',
    );
    assert.equal(fetchImpl.calls.length, 0);
    const rotated = await refreshPaymentConnection(pool, { sedeId: 5, accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now });
    assert.equal(rotated.sedeId, 5);
    assert.equal(rotated.refreshed, true);
    const row4 = (await db.query('SELECT token_enc, refresh_token_enc, token_expires_at FROM public.payment_connections WHERE sede_id=4')).rows[0];
    const row5 = (await db.query('SELECT token_enc, refresh_token_enc, token_expires_at FROM public.payment_connections WHERE sede_id=5')).rows[0];
    assert.equal(row4.token_enc, initial4.tokenEnc);
    assert.equal(row4.refresh_token_enc, initial4.refreshEnc);
    assert.equal(new Date(row4.token_expires_at).toISOString(), '2026-12-18T17:59:59.000Z');
    assert.equal(row5.token_enc.includes('new-access'), false);
    assert.equal(row5.refresh_token_enc.includes('new-refresh'), false);
    assert.notEqual(row5.refresh_token_enc, row4.refresh_token_enc);
  } finally { await db.close(); }
});

test('concurrent refresh has one provider roundtrip; timeout rolls back and allows retry', async () => {
  const { db, config, pool } = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    await insertConnection(db, config, { now });
    const fetchImpl = providerFetch({ delay: 10 });
    const [left, right] = await Promise.all([
      refreshPaymentConnection(pool, { sedeId: 4, accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now }),
      refreshPaymentConnection(pool, { sedeId: 4, accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now }),
    ]);
    assert.deepEqual([left.refreshed, right.refreshed].sort(), [false, true]);
    assert.equal(fetchImpl.calls.filter(call => call.url.endsWith('/oauth/token')).length, 1);
    assert.equal(fetchImpl.calls.filter(call => call.url.endsWith('/users/me')).length, 1);
  } finally { await db.close(); }

  const timeoutFixture = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    const initial = await insertConnection(timeoutFixture.db, timeoutFixture.config, { now });
    await assert.rejects(
      refreshPaymentConnection(timeoutFixture.pool, { sedeId: 4, accountId: '42', environment: 'test', config: timeoutFixture.config, runtime, fetchImpl: providerFetch({ abort: true }), now: () => now }),
      error => error instanceof PaymentConnectionError && error.code === 'PROVIDER_TIMEOUT',
    );
    const rolledBack = (await timeoutFixture.db.query('SELECT status, token_enc, token_expires_at FROM public.payment_connections WHERE sede_id=4')).rows[0];
    assert.equal(rolledBack.status, 'connected');
    assert.equal(rolledBack.token_enc, initial.tokenEnc);
    assert.equal(new Date(rolledBack.token_expires_at).toISOString(), '2026-12-18T17:59:59.000Z');
    const retry = await refreshPaymentConnection(timeoutFixture.pool, { sedeId: 4, accountId: '42', environment: 'test', config: timeoutFixture.config, runtime, fetchImpl: providerFetch(), now: () => now });
    assert.equal(retry.refreshed, true);
  } finally { await timeoutFixture.db.close(); }
});

test('invalid_grant revokes and clears capabilities/tokens; missing refresh never falls back to a platform token', async () => {
  const { db, config, pool } = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    await insertConnection(db, config, { now });
    const fetchImpl = providerFetch({ tokenStatus: 400, tokenBody: { error: 'invalid_grant', error_description: 'RAW_DESCRIPTION_SECRET' } });
    await assert.rejects(
      refreshPaymentConnection(pool, { sedeId: 4, accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now }),
      error => error instanceof PaymentConnectionError && error.code === 'PROVIDER_INVALID_GRANT',
    );
    const row = (await db.query('SELECT status, token_enc, refresh_token_enc, capabilities, last_error_code, token_expires_at FROM public.payment_connections WHERE sede_id=4')).rows[0];
    assert.equal(row.status, 'revoked');
    assert.equal(row.token_enc, null);
    assert.equal(row.refresh_token_enc, null);
    assert.deepEqual(row.capabilities, {});
    assert.equal(row.last_error_code, 'INVALID_GRANT');
    assert.equal(row.token_expires_at, null);
    assert.equal(JSON.stringify(row).includes('RAW_DESCRIPTION_SECRET'), false);
  } finally { await db.close(); }

  const noRefresh = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    await insertConnection(noRefresh.db, noRefresh.config, { now, refreshToken: null });
    const fetchImpl = providerFetch();
    await assert.rejects(
      refreshPaymentConnection(noRefresh.pool, { sedeId: 4, accountId: '42', environment: 'test', config: noRefresh.config, runtime, fetchImpl, now: () => now }),
      error => error instanceof PaymentConnectionError && error.code === 'PAYMENT_REFRESH_TOKEN_UNAVAILABLE',
    );
    assert.equal(fetchImpl.calls.length, 0);
  } finally { await noRefresh.db.close(); }
});


test('refresh rejects a provider mode mismatch and leaves the row untouched', async () => {
  const { db, config, pool } = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    const initial = await insertConnection(db, config, { now });
    const fetchImpl = providerFetch({ tokenBody: { live_mode: true } });
    await assert.rejects(
      refreshPaymentConnection(pool, { sedeId: 4, accountId: '42', environment: 'test', config, runtime, fetchImpl, now: () => now }),
      error => error instanceof PaymentConnectionError && error.code === 'PROVIDER_MODE_MISMATCH',
    );
    const row = (await db.query('SELECT status, token_enc, refresh_token_enc FROM public.payment_connections WHERE sede_id=4')).rows[0];
    assert.equal(row.status, 'connected');
    assert.equal(row.token_enc, initial.tokenEnc);
    assert.equal(row.refresh_token_enc, initial.refreshEnc);
    assert.equal(fetchImpl.calls.some(call => call.url.endsWith('/users/me')), false);
  } finally { await db.close(); }
});

test('refresh invalidates capabilities when the provider account lacks site_id', async () => {
  const { db, config, pool } = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    await insertConnection(db, config, { now });
    await assert.rejects(
      refreshPaymentConnection(pool, { sedeId: 4, accountId: '42', environment: 'test', config, runtime, fetchImpl: providerFetch({ meBody: { id: '42' } }), now: () => now }),
      error => error instanceof PaymentConnectionError && error.code === 'PROVIDER_CAPABILITIES_INVALID',
    );
    const row = (await db.query('SELECT status, capabilities, last_error_code FROM public.payment_connections WHERE sede_id=4')).rows[0];
    assert.equal(row.status, 'connected');
    assert.deepEqual(row.capabilities, {});
    assert.equal(row.last_error_code, 'CAPABILITIES_INVALID');
  } finally { await db.close(); }
});

test('revokePaymentConnection is idempotent, makes no provider call and clears tokens/capabilities', async () => {
  const { db, config, pool } = await fixture();
  try {
    const now = new Date('2026-12-18T18:00:00.000Z');
    await insertConnection(db, config, { sede: 4, now });
    await insertConnection(db, config, { sede: 5, now });
    const first = await revokePaymentConnection(pool, { provider: 'mercadopago', accountId: '42', environment: 'test', now });
    assert.equal(first.revoked, true);
    assert.deepEqual(first.sedeIds.sort(), [4, 5]);
    const rows = (await db.query('SELECT sede_id, status, revoked_at, token_enc, refresh_token_enc, capabilities, last_error_code FROM public.payment_connections ORDER BY sede_id')).rows;
    for (const row of rows) {
      assert.equal(row.status, 'revoked');
      assert.ok(row.revoked_at);
      assert.equal(row.token_enc, null);
      assert.equal(row.refresh_token_enc, null);
      assert.deepEqual(row.capabilities, {});
      assert.equal(row.last_error_code, 'REVOKED');
    }
    const second = await revokePaymentConnection(pool, { provider: 'mercadopago', accountId: '42', environment: 'test', now: new Date(now.getTime() + 1000) });
    assert.equal(second.revoked, true);
    const again = (await db.query('SELECT revoked_at FROM public.payment_connections ORDER BY sede_id')).rows;
    assert.equal(new Date(again[0].revoked_at).toISOString(), new Date(now).toISOString());
    assert.equal(new Date(again[1].revoked_at).toISOString(), new Date(now).toISOString());
  } finally { await db.close(); }
});

test('payment capabilities fail closed for revoked, expired, invalid-capability and unconnected rows', async () => {
  const { db, config, pool } = await fixture();
  try {
    await db.exec("create table public.sedes_mi_sede_settings(sede_id bigint primary key, revision int, settings jsonb);");
    await db.query("ALTER TABLE public.sedes ADD COLUMN alta_estado text, ADD COLUMN provisoria_hasta timestamptz, ADD COLUMN tipo_sede text, ADD COLUMN licencia_activa boolean, ADD COLUMN es_prueba boolean, ADD COLUMN metodo_pago text, ADD COLUMN pago_manual_instrucciones text");
    await db.query("UPDATE public.sedes SET alta_estado='habilitada', tipo_sede='reservable', licencia_activa=true, es_prueba=false, metodo_pago='manual' WHERE id=4");
    const now = new Date('2026-12-18T18:00:00.000Z');
    const caps = await readPaymentCapabilities({ pool, env, runtime, sedeId: 4, actor: { id: actorA }, now });
    assert.equal(caps.manual_available, true);
    assert.deepEqual(caps.providers, [
      { provider: 'mercadopago', available: false, reason: 'not_connected' },
      { provider: 'stripe', available: false, reason: 'not_connected' },
    ]);
    await insertConnection(db, config, { now, tokenExpiresAt: new Date(now.getTime() + 3600_000) });
    const ready = await readPaymentCapabilities({ pool, env, runtime, sedeId: 4, actor: { id: actorA }, now });
    assert.equal(ready.providers.find(p => p.provider === 'mercadopago').available, true);
    assert.equal(ready.providers.find(p => p.provider === 'mercadopago').reason, null);
    assert.equal(JSON.stringify(ready).includes('APP_USR'), false);
    assert.equal(JSON.stringify(ready).includes('42'), false);
    await db.query("UPDATE public.payment_connections SET token_expires_at=$1 WHERE sede_id=4", [new Date(now.getTime() - 1000)]);
    const expired = await readPaymentCapabilities({ pool, env, runtime, sedeId: 4, actor: { id: actorA }, now });
    assert.equal(expired.providers.find(p => p.provider === 'mercadopago').reason, 'token_expired');
    await db.query("UPDATE public.payment_connections SET token_expires_at=$1, capabilities='{}'::jsonb WHERE sede_id=4", [new Date(now.getTime() + 3600_000)]);
    const invalid = await readPaymentCapabilities({ pool, env, runtime, sedeId: 4, actor: { id: actorA }, now });
    assert.equal(invalid.providers.find(p => p.provider === 'mercadopago').reason, 'capabilities_invalid');
    await db.query("UPDATE public.payment_connections SET status='revoked', capabilities='{}'::jsonb WHERE sede_id=4");
    const revoked = await readPaymentCapabilities({ pool, env, runtime, sedeId: 4, actor: { id: actorA }, now });
    assert.equal(revoked.providers.find(p => p.provider === 'mercadopago').reason, 'revoked');
  } finally { await db.close(); }
});
