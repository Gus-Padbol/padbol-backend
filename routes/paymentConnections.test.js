import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { mountPaymentConnectionsRoutes } from './paymentConnections.js';
import { createPaymentConnectionStore } from '../lib/paymentConnections.js';

const actorA = '11111111-1111-4111-8111-111111111111';
const actorB = '22222222-2222-4222-8222-222222222222';
const actorC = '33333333-3333-4333-8333-333333333333';
const AUTH = { A: actorA, B: actorB, C: actorC };
const ROLES = {
  [actorA]: { role: 'admin_club', sede_id: 4 },
  [actorB]: { role: 'admin_club', sede_id: 4 },
  [actorC]: { role: 'admin_club', sede_id: 5 },
};
const env = {
  BACKEND_RUNTIME_MODE: 'staging',
  PAYMENT_CONNECTIONS_ENABLED: 'true',
  PAYMENT_CONNECTIONS_ENCRYPTION_KEY: 'c'.repeat(64),
  PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST: 'https://backend.test',
  MERCADOPAGO_CONNECT_CLIENT_ID: 'mp-client-id',
  MERCADOPAGO_CONNECT_CLIENT_SECRET: 'mp-client-secret',
  MERCADOPAGO_CONNECT_REDIRECT_URI: 'https://backend.test/api/payments/connections/mercadopago/callback',
  STRIPE_CONNECT_CLIENT_ID: 'ca_synthetic_client',
  STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_synthetic_platform_secret',
  STRIPE_CONNECT_REDIRECT_URI: 'https://backend.test/api/payments/connections/stripe/callback',
};
const runtime = { staging: true, outboundDeliveryEnabled: true };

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

async function startApp({ env: appEnv = env, appRuntime = runtime, fetchImpl = async () => ({ ok: false, status: 500, text: async () => '{}' }) } = {}) {
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated; create role service_role; create table public.sedes(id bigint primary key); insert into public.sedes values (4), (5);');
  await db.exec(await readFile('sql/candidates/20261218_payment_connections_oauth.sql', 'utf8'));
  await db.exec(await readFile('sql/candidates/20261218_payment_connection_lifecycle.sql', 'utf8'));
  const pool = serializedPool(db);
  const store = createPaymentConnectionStore({ pool });
  const app = express();
  app.use(express.json());
  mountPaymentConnectionsRoutes(app, {
    pool,
    store,
    env: appEnv,
    runtime: appRuntime,
    getAuthenticatedUser: async req => {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      const id = AUTH[token];
      return id ? { user: { id, email: `${token}@example.invalid` }, status: null, error: null } : { user: null, status: 401, error: 'Se requiere Authorization Bearer token' };
    },
    fetchUserRoleRowForAuthUser: async user => ROLES[user.id] || null,
    fetchImpl,
  });
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, server, base, store, close: async () => { await new Promise(resolve => server.close(resolve)); await db.close(); } };
}

async function startState(base, provider = 'mercadopago', token = 'A') {
  const res = await fetch(`${base}/api/admin/sedes/4/payment-connections/${provider}/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(res.status, 200);
  return new URL((await res.json()).authorization_url).searchParams.get('state');
}

async function callback(base, state, { code = 'code_synthetic', provider = 'mercadopago', extra = '' } = {}) {
  const query = new URLSearchParams({ code, state });
  return fetch(`${base}/api/payments/connections/${provider}/callback?${query}${extra}`, { redirect: 'manual' });
}

function mpProviderFetch() {
  const fetchProvider = async (url) => {
    fetchProvider.calls += 1;
    if (String(url).endsWith('/oauth/token')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'APP_USR-synthetic-access', refresh_token: 'APP_USR-synthetic-refresh', live_mode: false, user_id: 9, scope: 'read_write', expires_in: 3600 }) };
    if (String(url).endsWith('/users/me')) return { ok: true, status: 200, text: async () => JSON.stringify({ id: 9, site_id: 'MLA', country_id: 'AR' }) };
    return { ok: false, status: 500, text: async () => '{}' };
  };
  fetchProvider.calls = 0;
  return fetchProvider;
}

test('payment connection endpoints require bearer auth and reject browser accessToken/body injection', async () => {
  const app = await startApp();
  try {
    assert.equal((await fetch(`${app.base}/api/admin/sedes/4/payment-connections`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/connect`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal((await fetch(`${app.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } })).status, 200);
    const injected = await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/connect`, {
      method: 'POST', headers: { Authorization: 'Bearer A', 'Content-Type': 'application/json' }, body: JSON.stringify({ access_token: 'browser-token' }),
    });
    assert.equal(injected.status, 400);
    assert.equal((await injected.json()).error, 'UNEXPECTED_BODY');
    const state = await startState(app.base);
    const complete = await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/complete`, {
      method: 'POST', headers: { Authorization: 'Bearer A', 'Content-Type': 'application/json' }, body: JSON.stringify({ state, access_token: 'browser-token' }),
    });
    assert.equal(complete.status, 400);
    assert.equal((await complete.json()).error, 'STATE_REQUIRED');
  } finally { await app.close(); }
});

test('feature flag off and missing configuration fail closed with named missing variables and no fake connected status', async () => {
  const off = await startApp({ env: {} });
  try {
    const res = await fetch(`${off.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } });
    assert.equal(res.status, 200);
    const body = await res.json();
    for (const provider of ['mercadopago', 'stripe']) {
      assert.equal(body.providers[provider].status, 'not_configured');
      assert.equal(body.providers[provider].can_connect, false);
    }
    const connect = await fetch(`${off.base}/api/admin/sedes/4/payment-connections/mercadopago/connect`, { method: 'POST', headers: { Authorization: 'Bearer A' } });
    assert.equal(connect.status, 403);
  } finally { await off.close(); }

  const missing = await startApp({ env: { PAYMENT_CONNECTIONS_ENABLED: 'true' } });
  try {
    const body = await (await fetch(`${missing.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.providers.stripe.status, 'not_configured');
    assert.equal(body.providers.stripe.can_connect, false);
    assert.ok(body.providers.stripe.missing.includes('STRIPE_CONNECT_CLIENT_ID'));
    assert.ok(body.providers.stripe.missing.includes('PAYMENT_CONNECTIONS_ENCRYPTION_KEY'));
    const connect = await fetch(`${missing.base}/api/admin/sedes/4/payment-connections/stripe/connect`, { method: 'POST', headers: { Authorization: 'Bearer A' } });
    assert.equal(connect.status, 503);
    const connectBody = await connect.json();
    assert.equal(connectBody.error, 'PAYMENT_CONNECTIONS_NOT_CONFIGURED');
    assert.ok(connectBody.missing.includes('STRIPE_CONNECT_CLIENT_ID'));
  } finally { await missing.close(); }

  const notAllowed = await startApp({ appRuntime: { ...runtime, outboundDeliveryEnabled: false } });
  try {
    const body = await (await fetch(`${notAllowed.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(body.providers.mercadopago.reason, 'not_allowed');
    assert.equal(body.providers.mercadopago.status, 'restricted');
    assert.equal(body.providers.mercadopago.can_connect, false);
    const connect = await fetch(`${notAllowed.base}/api/admin/sedes/4/payment-connections/mercadopago/connect`, { method: 'POST', headers: { Authorization: 'Bearer A' } });
    assert.equal(connect.status, 503);
    assert.equal((await connect.json()).error, 'PAYMENT_CONNECTIONS_NOT_ALLOWED');
  } finally { await notAllowed.close(); }
});

test('public callback stores the code encrypted for finalization, never exchanges it, and redirects fixed DEV without code/token', async () => {
  let providerCalls = 0;
  const app = await startApp({ fetchImpl: async () => { providerCalls += 1; throw new Error('callback must not call provider'); } });
  try {
    const state = await startState(app.base);
    const before = await (await fetch(`${app.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(before.providers.mercadopago.status, 'ready');

    const res = await callback(app.base, state, { extra: '&redirect_uri=https://evil.example/steal' });
    assert.equal(res.status, 302);
    const location = new URL(res.headers.get('location'));
    assert.equal(location.origin, 'https://padbol-match-dev-juanpi.vercel.app');
    assert.equal(location.pathname, '/admin');
    assert.equal(location.searchParams.get('tab'), 'mi_sede');
    assert.equal(location.searchParams.get('payment_provider'), 'mercadopago');
    assert.equal(location.searchParams.get('payment_connection_state'), state);
    assert.equal(location.searchParams.has('code'), false);
    assert.equal(location.searchParams.has('access_token'), false);
    assert.equal(res.headers.get('location').includes('code_synthetic'), false);
    assert.equal(providerCalls, 0);

    const stateHash = createHash('sha256').update(state).digest('hex');
    const row = (await app.db.query('SELECT status, code_enc FROM public.payment_connection_oauth_states WHERE state_hash=$1', [stateHash])).rows[0];
    assert.equal(row.status, 'code_pending');
    assert.equal(row.code_enc.includes('code_synthetic'), false);
    assert.equal((await app.db.query('SELECT count(*)::int AS n FROM public.payment_connections')).rows[0].n, 0);

    const afterCallback = await (await fetch(`${app.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(afterCallback.providers.mercadopago.status, 'pending');
    const replay = await callback(app.base, state, { code: 'other_code' });
    assert.equal(replay.status, 302);
    assert.equal(new URL(replay.headers.get('location')).searchParams.get('payment_connection_error'), 'state_invalid_or_expired');
    assert.equal((await app.db.query('SELECT status FROM public.payment_connection_oauth_states WHERE state_hash=$1', [stateHash])).rows[0].status, 'code_pending');
  } finally { await app.close(); }
});

test('callback error and invalid state redirect safely without code; authenticated completion is required', async () => {
  const app = await startApp();
  try {
    const state = await startState(app.base);
    const error = await fetch(`${app.base}/api/payments/connections/mercadopago/callback?error=access_denied&error_description=sk_test_RAW_DESCRIPTION&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    assert.equal(error.status, 302);
    const errorLocation = new URL(error.headers.get('location'));
    assert.equal(errorLocation.searchParams.get('payment_connection_error'), 'access_denied');
    assert.equal(errorLocation.searchParams.has('code'), false);
    assert.equal(error.headers.get('location').includes('sk_test_RAW_DESCRIPTION'), false);
    const afterError = await (await fetch(`${app.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(afterError.providers.mercadopago.status, 'error');
    assert.equal(afterError.providers.mercadopago.reason, 'callback_error');
    const invalid = await fetch(`${app.base}/api/payments/connections/mercadopago/callback?code=x&state=not-a-valid-state`, { redirect: 'manual' });
    assert.equal(invalid.status, 302);
    assert.equal(new URL(invalid.headers.get('location')).origin, 'https://padbol-match-dev-juanpi.vercel.app');
    assert.equal(new URL(invalid.headers.get('location')).searchParams.has('code'), false);
  } finally { await app.close(); }
});

test('complete requires the exact state actor, current venue role, consumes once and stores no raw tokens in response', async () => {
  const provider = mpProviderFetch();
  const app = await startApp({ fetchImpl: provider });
  try {
    const state = await startState(app.base);
    await callback(app.base, state);
    const wrongActor = await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/complete`, {
      method: 'POST', headers: { Authorization: 'Bearer B', 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
    });
    assert.equal(wrongActor.status, 403);
    assert.equal((await wrongActor.json()).error, 'STATE_SCOPE_MISMATCH');
    const wrongVenue = await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/complete`, {
      method: 'POST', headers: { Authorization: 'Bearer C', 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
    });
    assert.equal(wrongVenue.status, 403);
    assert.equal(provider.calls, 0);

    const ok = await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/complete`, {
      method: 'POST', headers: { Authorization: 'Bearer A', 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
    });
    assert.equal(ok.status, 200);
    const okBody = await ok.json();
    assert.deepEqual(okBody, { status: 'connected', provider: 'mercadopago' });
    assert.equal(JSON.stringify(okBody).includes('APP_USR-synthetic-access'), false);
    assert.equal(provider.calls, 2);
    const connected = await (await fetch(`${app.base}/api/admin/sedes/4/payment-connections`, { headers: { Authorization: 'Bearer A' } })).json();
    assert.equal(connected.providers.mercadopago.status, 'connected');
    const replay = await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/complete`, {
      method: 'POST', headers: { Authorization: 'Bearer A', 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
    });
    assert.equal(replay.status, 409);
    assert.equal((await replay.json()).error, 'STATE_EXPIRED_OR_USED');
    assert.equal(provider.calls, 2);
  } finally { await app.close(); }
});

test('provider failure is safe, rolls back connection, and does not expose provider secret/body', async () => {
  const app = await startApp({ fetchImpl: async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant', error_description: 'sk_test_synthetic_platform_secret' }) }) });
  try {
    const state = await startState(app.base);
    await callback(app.base, state);
    const res = await fetch(`${app.base}/api/admin/sedes/4/payment-connections/mercadopago/complete`, {
      method: 'POST', headers: { Authorization: 'Bearer A', 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
    });
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.error, 'PROVIDER_EXCHANGE_FAILED');
    assert.equal(JSON.stringify(body).includes('sk_test_synthetic_platform_secret'), false);
    assert.equal((await app.db.query('SELECT count(*)::int AS n FROM public.payment_connections')).rows[0].n, 0);
  } finally { await app.close(); }
});
