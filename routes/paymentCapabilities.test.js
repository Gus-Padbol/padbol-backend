import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { mountPaymentConnectionsRoutes } from './paymentConnections.js';
import {
  connectionAad,
  encryptPaymentSecret,
  readPaymentConnectionConfig,
} from '../lib/paymentConnections.js';

const actorA = '11111111-1111-4111-8111-111111111111';
const env = {
  BACKEND_RUNTIME_MODE: 'staging',
  PAYMENT_CONNECTIONS_ENABLED: 'true',
  PAYMENT_CONNECTIONS_ENCRYPTION_KEY: 'e'.repeat(64),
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
const NOW = new Date('2026-12-18T18:00:00.000Z');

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

async function startApp({ appEnv = env, appRuntime = runtime, storedRole = null } = {}) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.sedes(
      id bigint primary key, alta_estado text, provisoria_hasta timestamptz, tipo_sede text,
      licencia_activa boolean, es_prueba boolean, metodo_pago text, pago_manual_instrucciones text,
      mp_access_token text, stripe_account_id text
    );
    create table public.sedes_mi_sede_settings(sede_id bigint primary key, revision int, settings jsonb);
    insert into public.sedes values
      (4,'habilitada',null,'reservable',true,false,'manual',null,'legacy-platform-token','acct_legacy'),
      (5,'habilitada',null,'reservable',true,false,'stripe',null,null,null),
      (6,'suspendida',null,'reservable',true,false,'manual',null,null,null),
      (7,'habilitada',null,'reservable',true,true,'manual',null,null,null);
    insert into public.sedes_mi_sede_settings values
      (4,1,'{"cobros_en_sede":{"activo":true,"medios":["efectivo"]}}'),
      (5,1,'{"cobros_en_sede":{"activo":false,"medios":["efectivo"]}}');
  `);
  await db.exec(await readFile('sql/candidates/20261218_payment_connections_oauth.sql', 'utf8'));
  await db.exec(await readFile('sql/candidates/20261218_payment_connection_lifecycle.sql', 'utf8'));
  const pool = serializedPool(db);
  const app = express();
  app.use(express.json());
  let providerCalls = 0;
  mountPaymentConnectionsRoutes(app, {
    pool,
    env: appEnv,
    runtime: appRuntime,
    getAuthenticatedUser: async req => {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      return token === 'A'
        ? { user: { id: actorA, email: 'player@example.invalid' }, status: null, error: null }
        : { user: null, status: 401, error: 'Se requiere Authorization Bearer token' };
    },
    fetchUserRoleRowForAuthUser: async () => storedRole,
    fetchImpl: async () => { providerCalls += 1; throw new Error('capabilities must not call provider'); },
    now: () => NOW,
  });
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db, base, providerCalls: () => providerCalls,
    close: async () => { await new Promise(resolve => server.close(resolve)); await db.close(); },
  };
}

async function insertConnection(db, config, { provider, sede = 4, status = 'connected', capabilities, tokenExpiresAt, accountId } = {}) {
  const selectedProvider = provider || 'mercadopago';
  const id = accountId || (selectedProvider === 'stripe' ? 'acct_synthetic' : 'seller-42');
  const caps = capabilities || (selectedProvider === 'stripe'
    ? { charges_enabled: true, payouts_enabled: true, details_submitted: true, capabilities: { card_payments: 'active', transfers: 'active' } }
    : { site_id: 'MLA', country_id: 'AR' });
  const tokenEnc = selectedProvider === 'mercadopago'
    ? encryptPaymentSecret('seller-token-synthetic', { key: config.key, aad: connectionAad({ sedeId: sede, provider: selectedProvider, environment: 'test', accountId: id, purpose: 'access' }) })
    : null;
  const refreshEnc = selectedProvider === 'mercadopago'
    ? encryptPaymentSecret('refresh-token-synthetic', { key: config.key, aad: connectionAad({ sedeId: sede, provider: selectedProvider, environment: 'test', accountId: id, purpose: 'refresh' }) })
    : null;
  await db.query(
    `INSERT INTO public.payment_connections
      (sede_id, provider, environment, provider_account_id, status, capabilities, token_enc, refresh_token_enc, scope, token_expires_at, connected_by, connected_at, last_validated_at, updated_at)
     VALUES ($1,$2,'test',$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$11)`,
    [sede, selectedProvider, id, status, JSON.stringify(caps), tokenEnc, refreshEnc,
      selectedProvider === 'mercadopago' ? 'read_write' : null,
      tokenExpiresAt === undefined ? new Date(NOW.getTime() + 3600_000) : tokenExpiresAt,
      actorA, NOW],
  );
}

test('payment capabilities preserve historical and current provisional venue booking policy', async () => {
  const app = await startApp();
  try {
    await app.db.query("UPDATE sedes SET alta_estado=NULL,tipo_sede='provisoria' WHERE id=4");
    const historical = await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } });
    assert.equal(historical.status, 200);
    assert.equal((await historical.json()).manual_available, true);
    await app.db.query("UPDATE sedes SET alta_estado='provisoria',provisoria_hasta=$1 WHERE id=4", [new Date(NOW.getTime() + 3600000)]);
    assert.equal((await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).status, 200);
    await app.db.query("UPDATE sedes SET provisoria_hasta=$1 WHERE id=4", [new Date(NOW.getTime() - 1)]);
    assert.equal((await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).status, 404);
  } finally { await app.close(); }
});

test('QA venue visibility uses the persisted venue role, with no grant to unrelated venues', async () => {
  const owner = await startApp({ storedRole: { role: 'admin_club', sede_id: 7 } });
  const other = await startApp({ storedRole: { role: 'admin_club', sede_id: 4 } });
  try {
    const options = { headers: { Authorization: 'Bearer A' } };
    assert.equal((await fetch(`${owner.base}/api/sedes/7/payment-capabilities`, options)).status, 200);
    assert.equal((await fetch(`${other.base}/api/sedes/7/payment-capabilities`, options)).status, 404);
  } finally { await owner.close(); await other.close(); }
});

test('payment capabilities require bearer, known visible bookable venue and never expose account IDs or secrets', async () => {
  const app = await startApp();
  try {
    assert.equal((await fetch(`${app.base}/api/sedes/4/payment-capabilities`)).status, 401);
    const body = await (await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.manual_available, true);
    assert.equal(JSON.stringify(body).includes('legacy-platform-token'), false);
    assert.equal(JSON.stringify(body).includes('acct_legacy'), false);
    assert.deepEqual(body.providers, [
      { provider: 'mercadopago', available: false, reason: 'not_connected' },
      { provider: 'stripe', available: false, reason: 'not_connected' },
    ]);
    const inactive = await (await fetch(`${app.base}/api/sedes/5/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(inactive.manual_available, false);
    assert.equal((await fetch(`${app.base}/api/sedes/6/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).status, 404);
    assert.equal((await fetch(`${app.base}/api/sedes/7/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).status, 404);
    assert.equal((await fetch(`${app.base}/api/sedes/999/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).status, 404);
    assert.equal(app.providerCalls(), 0);
    const settings = (await app.db.query('SELECT settings FROM public.sedes_mi_sede_settings WHERE sede_id=4')).rows[0].settings;
    assert.deepEqual(settings, { cobros_en_sede: { activo: true, medios: ['efectivo'] } });
  } finally { await app.close(); }
});

test('provider availability reflects connection status/capabilities/token expiry and never falls back to legacy or platform data', async () => {
  const config = readPaymentConnectionConfig(env, runtime);
  const app = await startApp();
  try {
    await insertConnection(app.db, config, {});
    await insertConnection(app.db, config, { provider: 'stripe' });
    let body = await (await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.deepEqual(body.providers, [
      { provider: 'mercadopago', available: true, reason: null },
      { provider: 'stripe', available: true, reason: null },
    ]);
    const serialized = JSON.stringify(body);
    for (const secret of ['seller-token-synthetic', 'refresh-token-synthetic', 'acct_synthetic', 'seller-42', 'v1:']) {
      assert.equal(serialized.includes(secret), false);
    }

    await app.db.query("UPDATE public.payment_connections SET token_expires_at=$1 WHERE provider='mercadopago'", [new Date(NOW.getTime() - 1000)]);
    body = await (await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.providers.find(p => p.provider === 'mercadopago').reason, 'token_expired');

    await app.db.query("UPDATE public.payment_connections SET token_expires_at=$1, capabilities='{}'::jsonb WHERE provider='mercadopago'", [new Date(NOW.getTime() + 3600_000)]);
    body = await (await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.providers.find(p => p.provider === 'mercadopago').reason, 'capabilities_invalid');

    await app.db.query("UPDATE public.payment_connections SET capabilities='{}'::jsonb WHERE provider='stripe'");
    body = await (await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.providers.find(p => p.provider === 'stripe').reason, 'capabilities_invalid');

    await app.db.query("UPDATE public.payment_connections SET status='revoked' WHERE provider='mercadopago'");
    body = await (await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.providers.find(p => p.provider === 'mercadopago').reason, 'revoked');
    assert.equal(app.providerCalls(), 0);
  } finally { await app.close(); }
});

test('capabilities fail closed for disabled flags, missing config and blocked outbound', async () => {
  const disabled = await startApp({ appEnv: {} });
  try {
    const body = await (await fetch(`${disabled.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.manual_available, true);
    for (const provider of body.providers) assert.equal(provider.reason, 'feature_disabled');
  } finally { await disabled.close(); }

  const blocked = await startApp({ appRuntime: { ...runtime, outboundDeliveryEnabled: false } });
  try {
    const body = await (await fetch(`${blocked.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.manual_available, true);
    for (const provider of body.providers) assert.equal(provider.reason, 'not_allowed');
  } finally { await blocked.close(); }
});

test('capabilities require confirmation webhook secrets and report a safe reason without exposing env names', async () => {
  const withoutBoth = { ...env };
  delete withoutBoth.MERCADOPAGO_WEBHOOK_SECRET;
  delete withoutBoth.STRIPE_CONNECT_WEBHOOK_SECRET;
  const config = readPaymentConnectionConfig(env, runtime);
  const app = await startApp({ appEnv: withoutBoth });
  try {
    await insertConnection(app.db, config, {});
    await insertConnection(app.db, config, { provider: 'stripe' });
    const body = await (await fetch(`${app.base}/api/sedes/4/payment-capabilities`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.deepEqual(body.providers, [
      { provider: 'mercadopago', available: false, reason: 'confirmation_unavailable' },
      { provider: 'stripe', available: false, reason: 'confirmation_unavailable' },
    ]);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes('WEBHOOK_SECRET'), false);
    assert.equal(serialized.includes('mp_webhook'), false);
    assert.equal(app.providerCalls(), 0);
  } finally { await app.close(); }
});

test('start, complete and callback share a separate 30-per-5-minute limiter and log paths without query or codes', async () => {
  const app = await startApp();
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' '));
  try {
    const state = 'state_secret_value_1234567890';
    let statuses = [];
    for (let index = 0; index < 31; index += 1) {
      const res = await fetch(`${app.base}/api/payments/connections/mercadopago/callback?code=SECRET_CODE&state=${state}`, { redirect: 'manual' });
      statuses.push(res.status);
    }
    assert.equal(statuses.slice(0, 30).every(status => status === 302), true);
    assert.equal(statuses[30], 429);
    assert.equal(warnings.length > 0, true);
    const logged = warnings.join('\n');
    assert.equal(logged.includes('SECRET_CODE'), false);
    assert.equal(logged.includes('state_secret_value_1234567890'), false);
    assert.equal(logged.includes('?code='), false);
    assert.equal(logged.includes('?state='), false);
    assert.equal(logged.includes('/api/payments/connections/mercadopago/callback'), true);
    assert.equal(app.providerCalls(), 0);
  } finally {
    console.warn = originalWarn;
    await app.close();
  }
});
