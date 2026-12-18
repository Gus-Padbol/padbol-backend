import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Payment } from 'mercadopago';
import Stripe from 'stripe';
import {
  handleStripePagoExitosoReadOnly,
  handleStripeWebhook,
  mountStripeWebhookRoutes,
  procesarStripeCheckoutSession,
  validateVerifiedStripeSessionForReserva,
} from '../routes/stripeWebhook.js';
import { handlePagoExitosoReadOnly, procesarPagoMercadoPago } from '../routes/mercadopagoWebhook.js';
import { connectionAad, encryptPaymentSecret } from './paymentConnections.js';

const KEY = randomBytes(32);
const runtime = { staging: true, outboundDeliveryEnabled: true };
const env = {
  PAYMENT_CONNECTIONS_ENABLED: 'true',
  PAYMENT_CONNECTIONS_ENCRYPTION_KEY: KEY.toString('hex'),
  STRIPE_WEBHOOK_SECRET: 'legacy-secret',
  STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-secret',
  MP_ACCESS_TOKEN: 'platform-token',
};
const response = () => ({
  statusCode: 200, headersSent: false, body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; this.headersSent = true; return this; },
});
const connectPool = (rows = [{ sede_id: 7 }]) => ({ query: async (sql) => {
  if (/FROM public\.payment_connections/.test(sql)) return { rows };
  throw new Error(`unexpected Connect mapping SQL: ${sql}`);
} });
const revocationPool = () => ({
  queries: [],
  async query(sql, params) {
    this.queries.push({ sql, params });
    if (/SELECT sede_id FROM public\.payment_connections/.test(sql)) return { rows: [{ sede_id: 7 }] };
    if (/UPDATE public\.payment_connections[\s\S]*status='revoked'/.test(sql)) return { rowCount: 1, rows: [{ sede_id: 7 }] };
    throw new Error(`unexpected revocation SQL: ${sql}`);
  },
});
const stripeRow = (overrides = {}) => ({
  sede_id: 7, provider: 'stripe', environment: 'test', provider_account_id: 'acct_42', status: 'connected',
  capabilities: { charges_enabled: true, payouts_enabled: true, card_payments: 'active', transfers: 'active' }, token_enc: null, ...overrides,
});
const mpRow = (overrides = {}) => ({
  sede_id: 7, provider: 'mercadopago', environment: 'test', provider_account_id: 'seller-42', status: 'connected',
  capabilities: { site_id: 'MLA' }, token_enc: encryptPaymentSecret('oauth-seller-token', {
    key: KEY, aad: connectionAad({ sedeId: 7, provider: 'mercadopago', environment: 'test', accountId: 'seller-42', purpose: 'access' }),
  }), ...overrides,
});
const reservation = (overrides = {}) => ({
  id: 42, sede: 'Fixture venue', sede_id: 7, estado: 'pendiente', pago_estado: 'pendiente', precio: 100,
  precio_esperado: 100, moneda: 'ARS', monto_pagado: 0, stripe_payment_intent_id: null,
  stripe_checkout_session_id: 'cs_1', payment_provider: 'stripe', user_id: 'user-1', ...overrides,
});
const session = (overrides = {}) => ({
  id: 'cs_1', payment_status: 'paid', amount_total: 10000, currency: 'ars', payment_intent: 'pi_1',
  metadata: { reserva_id: '42', stripe_account_id: 'acct_42' }, ...overrides,
});

function stripePool({ rows = [], reserva = reservation() } = {}) {
  return { queries: [], async query(sql) {
    this.queries.push(sql);
    if (/FROM public\.payment_connections/.test(sql)) return { rows };
    if (/stripe_payment_intent_id = \$1 AND id <> \$2/.test(sql)) return { rows: [] };
    if (/stripe_checkout_session_id = \$1 AND id <> \$2/.test(sql)) return { rows: [] };
    if (/FROM reservas\s+WHERE id = \$1/.test(sql)) return { rows: reserva ? [reserva] : [] };
    if (/FROM reservas\s+WHERE stripe_checkout_session_id = \$1/.test(sql)) return { rows: reserva ? [reserva] : [] };
    if (/UPDATE reservas/.test(sql)) return { rows: [{ ...reserva, estado: 'confirmada', pago_estado: 'pagado' }] };
    throw new Error(`unexpected Stripe SQL: ${sql}`);
  } };
}

const mpApproved = (overrides = {}) => ({
  id: 'mp-1', status: 'approved', external_reference: '42', transaction_amount: 100,
  currency_id: 'ARS', collector_id: 'seller-42', live_mode: false, ...overrides,
});
function mpPool({ rows = [mpRow()], reserva = reservation({ mp_payment_id: null }) } = {}) {
  return { queries: [], async query(sql, params = []) {
    this.queries.push({ sql, params });
    if (/FROM public\.payment_connections/.test(sql)) {
      if (/provider_account_id\s*=\s*\$2/.test(sql)) {
        return { rows: rows.filter(row => String(row.provider_account_id) === String(params[1])) };
      }
      return { rows: rows.filter(row => Number(row.sede_id) === Number(params[0])) };
    }
    if (/SELECT DISTINCT mp_access_token[\s\S]*FROM sedes/.test(sql)) return { rows: [{ mp_access_token: 'legacy-sede-token' }] };
    if (/SELECT mp_access_token FROM sedes WHERE id = \$1/.test(sql)) return { rows: [{ mp_access_token: 'legacy-sede-token' }] };
    if (/FROM reservas WHERE id = \$1/.test(sql)) return { rows: [reserva] };
    if (/mp_payment_id = \$1 AND id <> \$2/.test(sql)) return { rows: [] };
    if (/UPDATE reservas/.test(sql)) return { rows: [{ ...reserva, estado: 'confirmada', pago_estado: 'pagado', mp_payment_id: params[2] || 'mp-1' }] };
    throw new Error(`unexpected MP SQL: ${sql}`);
  } };
}

test('QA720 Stripe validates a signed Connect session with the venue-mapped account', async () => {
  const result = await validateVerifiedStripeSessionForReserva(stripePool({ rows: [stripeRow()] }), session(), null, { eventAccount: 'acct_42', runtime, env });
  assert.equal(result.reservaId, 42);
  assert.equal(result.stripeAccountId, 'acct_42');
});

test('QA720 Stripe rejects crossed/unknown Connect accounts and legacy platform fallback for a connected venue', async () => {
  await assert.rejects(() => validateVerifiedStripeSessionForReserva(stripePool({ rows: [stripeRow()] }), session({ metadata: { reserva_id: '42' } }), null, { eventAccount: 'acct_other', runtime, env }), error => error.code === 'STRIPE_CONNECT_ACCOUNT_CROSSED');
  await assert.rejects(() => validateVerifiedStripeSessionForReserva(stripePool({ rows: [] }), session({ metadata: { reserva_id: '42' } }), null, { eventAccount: 'acct_42', runtime, env }), error => error.code === 'STRIPE_CONNECT_ACCOUNT_UNKNOWN');
  await assert.rejects(() => validateVerifiedStripeSessionForReserva(stripePool({ rows: [stripeRow()] }), session({ metadata: { reserva_id: '42' } }), null, { runtime, env }), error => error.code === 'STRIPE_CONNECT_ACCOUNT_REQUIRED');
  await assert.rejects(() => validateVerifiedStripeSessionForReserva(stripePool({ rows: [stripeRow()] }), session({ metadata: { reserva_id: '42', stripe_account_id: 'acct_42', sede_id: '8' } }), null, { eventAccount: 'acct_42', runtime, env }), error => error.code === 'STRIPE_SEDE_MISMATCH');
});

test('QA720 Stripe Connect webhook uses its own secret; legacy webhook refuses Connect events', async () => {
  const calls = [];
  const stripeClient = {
    webhooks: { constructEvent: (body, signature, secret) => { calls.push(secret); return { type: 'charge.updated', account: 'acct_42', data: { object: {} } }; } },
  };
  const connectRes = response();
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, connectRes, connectPool(), { stripeClient, runtime, env }, { connect: true });
  assert.equal(connectRes.statusCode, 200);
  assert.equal(calls[0], 'connect-secret');
  const legacyRes = response();
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, legacyRes, {}, { stripeClient, runtime, env });
  assert.equal(legacyRes.statusCode, 400);
  assert.match(legacyRes.body.error, /Connect/);
});

test('QA720 Stripe Connect webhook refuses to start without the separate Connect secret', async () => {
  const res = response();
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, res, {}, { stripeClient: {}, runtime, env: { ...env, STRIPE_CONNECT_WEBHOOK_SECRET: '' } }, { connect: true });
  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /STRIPE_CONNECT_WEBHOOK_SECRET/);
});

test('QA720 Stripe return retrieves in the reservation venue account and never confirms a booking', async () => {
  const retrieved = [];
  const stripeClient = { checkout: { sessions: { retrieve: async (id, params, options) => { retrieved.push({ id, options }); return session(); } } } };
  const pool = stripePool({ rows: [stripeRow({ status: 'revoked' })] });
  const res = response();
  await handleStripePagoExitosoReadOnly({ query: { session_id: 'cs_1' } }, res, pool, { stripeClient, runtime, env });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(retrieved[0], { id: 'cs_1', options: { stripeAccount: 'acct_42' } });
  assert.equal(pool.queries.some(sql => /UPDATE reservas/.test(sql)), false);
});

test('QA720 Stripe already-confirmed session is idempotent and does not create a second confirmation', async () => {
  const pool = stripePool({ rows: [stripeRow()], reserva: reservation({ estado: 'confirmada', pago_estado: 'pagado', stripe_payment_intent_id: 'pi_1' }) });
  const result = await procesarStripeCheckoutSession(pool, session(), { stripeClient: null, runtime, env, eventAccount: 'acct_42' });
  assert.equal(result.already, true);
  assert.equal(pool.queries.some(sql => /UPDATE reservas/.test(sql)), false);
});

test('R2 MP notification uses a bounded user_id lookup and never scans all OAuth tokens', async () => {
  const originalGet = Payment.prototype.get;
  const usedTokens = [];
  Payment.prototype.get = async function get() {
    usedTokens.push(this.config.accessToken);
    return mpApproved();
  };
  const pool = mpPool();
  try {
    const result = await procesarPagoMercadoPago(pool, 'mp-1', { defaultMpToken: 'platform-token', runtime, env, mpUserId: 'seller-42' });
    assert.equal(result.confirmed, true);
    assert.deepEqual(usedTokens, ['oauth-seller-token']);
    assert.ok(pool.queries.some(query => /provider_account_id\s*=\s*\$2/.test(query.sql)));
    assert.equal(pool.queries.some(query => /SELECT DISTINCT mp_access_token/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 MP notification without user_id never scans OAuth tokens or confirms through platform fallback', async () => {
  const originalGet = Payment.prototype.get;
  const usedTokens = [];
  Payment.prototype.get = async function get() {
    usedTokens.push(this.config.accessToken);
    return mpApproved();
  };
  const pool = mpPool();
  try {
    await assert.rejects(() => procesarPagoMercadoPago(pool, 'mp-1', { defaultMpToken: 'platform-token', runtime, env }), error => error.code === 'MP_OAUTH_USER_HINT_REQUIRED');
    assert.equal(usedTokens.includes('oauth-seller-token'), false);
    assert.equal(pool.queries.some(query => /UPDATE reservas/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 MP false user_id hint does not bypass the mapped seller or trigger OAuth scanning', async () => {
  const originalGet = Payment.prototype.get;
  const usedTokens = [];
  Payment.prototype.get = async function get() {
    usedTokens.push(this.config.accessToken);
    return mpApproved();
  };
  const pool = mpPool();
  try {
    await assert.rejects(() => procesarPagoMercadoPago(pool, 'mp-1', { defaultMpToken: 'platform-token', runtime, env, mpUserId: 'seller-other' }), error => error.code === 'MP_OAUTH_USER_HINT_REQUIRED');
    assert.equal(usedTokens.includes('oauth-seller-token'), false);
    assert.equal(pool.queries.some(query => /UPDATE reservas/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 MP OAuth collector_id mismatch is rejected', async () => {
  const originalGet = Payment.prototype.get;
  Payment.prototype.get = async function get() { return mpApproved({ collector_id: 'seller-99' }); };
  const pool = mpPool();
  try {
    await assert.rejects(() => procesarPagoMercadoPago(pool, 'mp-1', { defaultMpToken: 'platform-token', runtime, env, mpUserId: 'seller-42' }), error => error.code === 'MP_COLLECTOR_MISMATCH');
    assert.equal(pool.queries.some(query => /UPDATE reservas/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 MP OAuth seller venue mismatch is rejected', async () => {
  const originalGet = Payment.prototype.get;
  Payment.prototype.get = async function get() { return mpApproved(); };
  const crossRow = mpRow({ sede_id: 8, token_enc: encryptPaymentSecret('oauth-seller-token', {
    key: KEY, aad: connectionAad({ sedeId: 8, provider: 'mercadopago', environment: 'test', accountId: 'seller-42', purpose: 'access' }),
  }) });
  const pool = mpPool({ rows: [crossRow] });
  try {
    await assert.rejects(() => procesarPagoMercadoPago(pool, 'mp-1', { defaultMpToken: 'platform-token', runtime, env, mpUserId: 'seller-42' }), error => error.code === 'MP_SELLER_VENUE_MISMATCH');
    assert.equal(pool.queries.some(query => /UPDATE reservas/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('MP shared seller hint reconsults the exact reservation venue grant without scanning accounts', async () => {
  const originalGet = Payment.prototype.get;
  const usedTokens = [];
  Payment.prototype.get = async function get() { usedTokens.push(this.config.accessToken); return mpApproved(); };
  const first = mpRow({ sede_id: 8, token_enc: encryptPaymentSecret('other-venue-grant', {
    key: KEY, aad: connectionAad({ sedeId: 8, provider: 'mercadopago', environment: 'test', accountId: 'seller-42', purpose: 'access' }),
  }) });
  const pool = mpPool({ rows: [first, mpRow()] });
  try {
    const result = await procesarPagoMercadoPago(pool, 'mp-1', { defaultMpToken: 'platform-token', runtime, env, mpUserId: 'seller-42' });
    assert.equal(result.confirmed, true);
    assert.deepEqual(usedTokens, ['other-venue-grant', 'oauth-seller-token']);
    assert.equal(pool.queries.some(query => /SELECT DISTINCT mp_access_token/.test(query.sql)), false);
  } finally { Payment.prototype.get = originalGet; }
});

test('R2 MP OAuth live_mode mismatch is rejected', async () => {
  const originalGet = Payment.prototype.get;
  Payment.prototype.get = async function get() { return mpApproved({ live_mode: true }); };
  const pool = mpPool();
  try {
    await assert.rejects(() => procesarPagoMercadoPago(pool, 'mp-1', { defaultMpToken: 'platform-token', runtime, env, mpUserId: 'seller-42' }), error => error.code === 'MP_MODE_MISMATCH');
    assert.equal(pool.queries.some(query => /UPDATE reservas/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 MP signed webhook can reconcile an OAuth payment while the feature flag is OFF', async () => {
  const originalGet = Payment.prototype.get;
  const usedTokens = [];
  Payment.prototype.get = async function get() {
    usedTokens.push(this.config.accessToken);
    return mpApproved();
  };
  const pool = mpPool();
  try {
    const result = await procesarPagoMercadoPago(pool, 'mp-1', {
      defaultMpToken: 'platform-token', runtime, env: { ...env, PAYMENT_CONNECTIONS_ENABLED: 'false' }, mpUserId: 'seller-42',
    });
    assert.equal(result.confirmed, true);
    assert.deepEqual(usedTokens, ['oauth-seller-token']);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 MP success return re-consults the seller token and remains read-only', async () => {
  const originalGet = Payment.prototype.get;
  const usedTokens = [];
  Payment.prototype.get = async function get() {
    usedTokens.push(this.config.accessToken);
    return mpApproved({ id: 'mp-3' });
  };
  const pool = mpPool();
  try {
    const res = response();
    await handlePagoExitosoReadOnly({ query: { payment_id: 'mp-3', reserva_id: '42' }, body: {} }, res, pool, { defaultMpToken: 'platform-token', runtime, env });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(usedTokens, ['oauth-seller-token']);
    assert.equal(pool.queries.some(query => /UPDATE reservas/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 legacy MP notification without an OAuth row keeps legacy discovery and confirms', async () => {
  const originalGet = Payment.prototype.get;
  const usedTokens = [];
  Payment.prototype.get = async function get() {
    usedTokens.push(this.config.accessToken);
    return mpApproved({ id: 'mp-legacy' });
  };
  const pool = mpPool({ rows: [] });
  try {
    const result = await procesarPagoMercadoPago(pool, 'mp-legacy', { defaultMpToken: 'platform-token', runtime, env });
    assert.equal(result.confirmed, true);
    assert.ok(usedTokens.includes('platform-token'));
    assert.ok(usedTokens.includes('legacy-sede-token'));
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('R2 MP notification with a revoked mapped OAuth seller fails closed', async () => {
  const originalGet = Payment.prototype.get;
  const pool = mpPool({ rows: [mpRow({ status: 'revoked' })] });
  Payment.prototype.get = async function get() { return mpApproved({ id: 'mp-2' }); };
  try {
    await assert.rejects(() => procesarPagoMercadoPago(pool, 'mp-2', { defaultMpToken: 'platform-token', runtime, env, mpUserId: 'seller-42' }), error => error.code === 'PAYMENT_CONNECTION_NOT_CONNECTED');
    assert.equal(pool.queries.some(query => /UPDATE reservas/.test(query.sql)), false);
  } finally {
    Payment.prototype.get = originalGet;
  }
});

test('QA720 Stripe Connect expired session is acknowledged without confirming the reservation', async () => {
  const stripeClient = { webhooks: { constructEvent: () => ({ type: 'checkout.session.expired', account: 'acct_42', data: { object: { id: 'cs_1' } } }) } };
  const res = response();
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, res, connectPool(), { stripeClient, runtime, env }, { connect: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.processed, false);
});


test('QA720 mounts the Connect webhook separately from the legacy endpoint', () => {
  const routes = [];
  const app = {
    get: path => routes.push(`GET ${path}`),
    post: path => routes.push(`POST ${path}`),
  };
  mountStripeWebhookRoutes(app, { pgPool: {}, stripeClient: {}, runtime, env });
  assert.ok(routes.includes('POST /api/webhooks/stripe'));
  assert.ok(routes.includes('POST /api/webhooks/stripe/connect'));
});


test('QA720 Stripe Connect endpoint verifies the real signature with the Connect secret', async () => {
  const client = new Stripe('sk_test_fixture');
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'charge.updated', account: 'acct_42', data: { object: {} } });
  const goodHeader = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'connect-secret' });
  const good = response();
  await handleStripeWebhook({ rawBody: payload, headers: { 'stripe-signature': goodHeader } }, good, connectPool(), { stripeClient: client, runtime, env }, { connect: true });
  assert.equal(good.statusCode, 200);
  const badHeader = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'legacy-secret' });
  const bad = response();
  await handleStripeWebhook({ rawBody: payload, headers: { 'stripe-signature': badHeader } }, bad, connectPool(), { stripeClient: client, runtime, env }, { connect: true });
  assert.equal(bad.statusCode, 400);
});


test('QA720 Connect event with an unmapped account is rejected', async () => {
  const stripeClient = { webhooks: { constructEvent: () => ({ type: 'charge.updated', account: 'acct_unknown', data: { object: {} } }) } };
  const res = response();
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, res, connectPool([]), { stripeClient, runtime, env }, { connect: true });
  assert.equal(res.statusCode, 409);
});


test('QA720 QA Stripe Connect webhook and return use the separate test-secret client', async () => {
  const connectClient = {
    webhooks: { constructEvent: () => ({ type: 'charge.updated', account: 'acct_42', data: { object: {} } }) },
    checkout: { sessions: { retrieve: async (id, params, options) => ({ id, payment_status: 'paid', metadata: { stripe_account_id: 'acct_42' }, options }) } },
  };
  const webhookRes = response();
  await handleStripeWebhook(
    { rawBody: '{}', headers: { 'stripe-signature': 'sig' } },
    webhookRes,
    connectPool(),
    { stripeClient: null, stripeConnectClient: connectClient, runtime, env },
    { connect: true },
  );
  assert.equal(webhookRes.statusCode, 200);
  const returnRes = response();
  await handleStripePagoExitosoReadOnly(
    { query: { session_id: 'cs_1' } },
    returnRes,
    stripePool({ rows: [stripeRow()] }),
    { stripeClient: null, stripeConnectClient: connectClient, runtime, env },
  );
  assert.equal(returnRes.statusCode, 200);
});


test('R2 signed Stripe Connect webhooks and read-only returns reconcile while the feature flag is OFF', async () => {
  const envOff = { ...env, PAYMENT_CONNECTIONS_ENABLED: 'false' };
  const connectRes = response();
  await handleStripeWebhook(
    { rawBody: '{}', headers: { 'stripe-signature': 'sig' } },
    connectRes,
    connectPool(),
    { stripeClient: { webhooks: { constructEvent: () => ({ type: 'charge.updated', account: 'acct_42', data: { object: {} } }) } }, runtime, env: envOff },
    { connect: true },
  );
  assert.equal(connectRes.statusCode, 200);
  const returnRes = response();
  await handleStripePagoExitosoReadOnly(
    { query: { session_id: 'cs_1' } },
    returnRes,
    stripePool({ rows: [stripeRow()] }),
    { stripeClient: { checkout: { sessions: { retrieve: async () => session() } } }, runtime, env: envOff },
  );
  assert.equal(returnRes.statusCode, 200);
});


test('R2 signed Stripe application.deauthorized revokes the mapped connection account across venues', async () => {
  const pool = revocationPool();
  const res = response();
  const stripeClient = { webhooks: { constructEvent: () => ({ type: 'application.deauthorized', account: 'acct_42', data: { object: {} } }) } };
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, res, pool, { stripeClient, runtime, env: { ...env, PAYMENT_CONNECTIONS_ENABLED: 'false' } }, { connect: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.revoked, true);
  const revoke = pool.queries.find(query => /UPDATE public\.payment_connections/.test(query.sql));
  assert.ok(revoke);
  assert.deepEqual(revoke.params.slice(0, 3), ['stripe', 'acct_42', 'test']);
});

test('R2 signed Stripe account.updated revokes when the account loses required capabilities', async () => {
  const pool = revocationPool();
  const res = response();
  const stripeClient = { webhooks: { constructEvent: () => ({ type: 'account.updated', account: 'acct_42', data: { object: { id: 'acct_42', charges_enabled: true, payouts_enabled: false, capabilities: {} } } }) } };
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, res, pool, { stripeClient, runtime, env: { ...env, PAYMENT_CONNECTIONS_ENABLED: 'false' } }, { connect: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.revoked, true);
});

test('R2 signed Stripe account.updated keeps an active account connected', async () => {
  const pool = revocationPool();
  const res = response();
  const stripeClient = { webhooks: { constructEvent: () => ({ type: 'account.updated', account: 'acct_42', data: { object: { id: 'acct_42', charges_enabled: true, payouts_enabled: true, capabilities: { card_payments: 'active', transfers: 'active' } } } }) } };
  await handleStripeWebhook({ rawBody: '{}', headers: { 'stripe-signature': 'sig' } }, res, pool, { stripeClient, runtime, env: { ...env, PAYMENT_CONNECTIONS_ENABLED: 'false' } }, { connect: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.revoked, false);
  assert.equal(pool.queries.some(query => /UPDATE public\.payment_connections/.test(query.sql)), false);
});
