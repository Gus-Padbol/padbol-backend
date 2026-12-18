import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  PaymentCheckoutRoutingError,
  assertStripeConnectWebhookSecret,
  findMercadoPagoConnectionByAccount,
  stripeConnectTestSecret,
  resolveMercadoPagoSellerToken,
  resolvePaymentRouteForCheckout,
  resolvePaymentRouteForRead,
  resolveStripeReturnAccount,
  sameMercadoPagoPayment,
  verifyStripeAccountForSede,
} from './paymentCheckoutRouting.js';
import { connectionAad, encryptPaymentSecret } from './paymentConnections.js';

const KEY = randomBytes(32);
const ENV = {
  PAYMENT_CONNECTIONS_ENABLED: 'true',
  PAYMENT_CONNECTIONS_ENCRYPTION_KEY: KEY.toString('hex'),
  PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST: 'https://padbol-match-dev-juanpi.vercel.app',
  MERCADOPAGO_CONNECT_CLIENT_ID: 'fixture-mp-client',
  MERCADOPAGO_CONNECT_CLIENT_SECRET: 'fixture-mp-secret',
  MERCADOPAGO_CONNECT_REDIRECT_URI: 'https://padbol-match-dev-juanpi.vercel.app/api/payments/connections/mercadopago/callback',
  STRIPE_CONNECT_CLIENT_ID: 'ca_fixture',
  STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_fixture',
  STRIPE_CONNECT_REDIRECT_URI: 'https://padbol-match-dev-juanpi.vercel.app/api/payments/connections/stripe/callback',
};
const runtime = { staging: true, outboundDeliveryEnabled: true };
const mpRow = (overrides = {}) => ({
  sede_id: 7, provider: 'mercadopago', environment: 'test', provider_account_id: 'seller-42', status: 'connected',
  capabilities: { site_id: 'MLA' }, token_enc: encryptPaymentSecret('seller-token', {
    key: KEY, aad: connectionAad({ sedeId: 7, provider: 'mercadopago', environment: 'test', accountId: 'seller-42', purpose: 'access' }),
  }), ...overrides,
});
const stripeRow = (overrides = {}) => ({
  provider: 'stripe', environment: 'test', provider_account_id: 'acct_42', status: 'connected',
  capabilities: { charges_enabled: true, payouts_enabled: true, card_payments: 'active', transfers: 'active' }, token_enc: null, ...overrides,
});
const pool = rows => ({ query: async (sql) => {
  if (/FROM public\.payment_connections/.test(sql)) return { rows };
  if (/FROM sedes/.test(sql)) return { rows: [{ mp_access_token: 'legacy-sede-token' }] };
  throw new Error(`unexpected SQL ${sql}`);
} });

test('QA720-checkout resolves a valid MP OAuth row to the decrypted seller token', async () => {
  const route = await resolvePaymentRouteForCheckout({ pgPool: pool([mpRow()]), sedeId: 7, provider: 'mercadopago', runtime, env: ENV });
  assert.equal(route.mode, 'oauth');
  assert.equal(route.accountId, 'seller-42');
  assert.equal(route.accessToken, 'seller-token');
});

test('QA720-checkout fails closed for revoked, incomplete, environment-mismatched and undecryptable rows', async () => {
  for (const [rows, code] of [
    [[mpRow({ status: 'revoked' })], 'PAYMENT_CONNECTION_NOT_CONNECTED'],
    [[mpRow({ capabilities: {} })], 'PAYMENT_CONNECTION_CAPABILITIES_NOT_READY'],
    [[mpRow({ environment: 'live' })], 'PAYMENT_CONNECTION_ENVIRONMENT_MISMATCH'],
    [[mpRow({ token_enc: 'v1:broken' })], 'PAYMENT_CONNECTION_TOKEN_INVALID'],
  ]) {
    await assert.rejects(() => resolvePaymentRouteForCheckout({ pgPool: pool(rows), sedeId: 7, provider: 'mercadopago', runtime, env: ENV }), error => error instanceof PaymentCheckoutRoutingError && error.code === code);
  }
});

test('R2 checkout blocks an existing OAuth row when the feature is off, without legacy fallback', async () => {
  await assert.rejects(() => resolvePaymentRouteForCheckout({ pgPool: pool([mpRow()]), sedeId: 7, provider: 'mercadopago', runtime, env: { PAYMENT_CONNECTIONS_ENCRYPTION_KEY: KEY.toString('hex') } }), error => error.code === 'PAYMENT_CONNECTIONS_FEATURE_DISABLED');
});

test('R2 checkout blocks an OAuth row in an environment that is not the allowed QA staging environment', async () => {
  await assert.rejects(() => resolvePaymentRouteForCheckout({ pgPool: pool([mpRow()]), sedeId: 7, provider: 'mercadopago', runtime: { staging: false, outboundDeliveryEnabled: true }, env: ENV }), error => error.code === 'PAYMENT_CONNECTIONS_ENVIRONMENT_NOT_ALLOWED');
});

test('R2 checkout blocks an OAuth row when connection configuration is missing', async () => {
  await assert.rejects(() => resolvePaymentRouteForCheckout({ pgPool: pool([mpRow()]), sedeId: 7, provider: 'mercadopago', runtime, env: { PAYMENT_CONNECTIONS_ENABLED: 'true' } }), error => error.code === 'PAYMENT_CONNECTIONS_NOT_CONFIGURED');
});

test('R2 signed read reconciliation may use an OAuth row while checkout is feature-off', async () => {
  const route = await resolvePaymentRouteForRead({ pgPool: pool([mpRow()]), sedeId: 7, provider: 'mercadopago', runtime, env: { PAYMENT_CONNECTIONS_ENCRYPTION_KEY: KEY.toString('hex') } });
  assert.equal(route.mode, 'oauth');
  assert.equal(route.accessToken, 'seller-token');
});

test('QA720-checkout falls back to explicit legacy only when the table is absent and flag is off', async () => {
  const missing = { query: async () => { const error = new Error('missing'); error.code = '42P01'; throw error; } };
  const route = await resolvePaymentRouteForCheckout({ pgPool: missing, sedeId: 7, provider: 'stripe', runtime, env: {} });
  assert.equal(route.mode, 'legacy');
});

test('QA720-checkout uses legacy only when there is no OAuth row', async () => {
  const route = await resolvePaymentRouteForCheckout({ pgPool: pool([]), sedeId: 7, provider: 'mercadopago', runtime, env: ENV });
  assert.equal(route.mode, 'legacy');
  assert.equal(route.accountId, null);
});

test('QA720-checkout returns the server DB Stripe account for direct charge without a client account', async () => {
  const route = await resolvePaymentRouteForCheckout({ pgPool: pool([stripeRow()]), sedeId: 7, provider: 'stripe', runtime, env: ENV });
  assert.equal(route.mode, 'oauth');
  assert.equal(route.accountId, 'acct_42');
  assert.equal(route.accessToken, null);
});

test('QA720-checkout verifies Stripe event accounts against the venue connection and rejects crossed/unknown accounts', async () => {
  assert.deepEqual(await verifyStripeAccountForSede({ pgPool: pool([stripeRow()]), sedeId: 7, accountId: 'acct_42', runtime, env: ENV }), { accountId: 'acct_42', environment: 'test', sedeId: 7 });
  await assert.rejects(() => verifyStripeAccountForSede({ pgPool: pool([stripeRow({ provider_account_id: 'acct_other' })]), sedeId: 7, accountId: 'acct_42', runtime, env: ENV }), error => error.code === 'STRIPE_CONNECT_ACCOUNT_CROSSED');
  await assert.rejects(() => verifyStripeAccountForSede({ pgPool: pool([]), sedeId: 7, accountId: 'acct_42', runtime, env: ENV }), error => error.code === 'STRIPE_CONNECT_ACCOUNT_UNKNOWN');
});

test('QA720 Stripe return keeps the original account for revoked rows and does not choose platform', async () => {
  const route = await resolveStripeReturnAccount({ pgPool: pool([stripeRow({ status: 'revoked' })]), sedeId: 7, runtime, env: ENV });
  assert.equal(route.mode, 'oauth');
  assert.equal(route.accountId, 'acct_42');
});

test('QA720 MP exact seller token refuses OAuth fallback but preserves explicit legacy seller', async () => {
  const oauth = await resolveMercadoPagoSellerToken({ pgPool: pool([mpRow()]), sedeId: 7, runtime, env: ENV, defaultToken: 'platform-token' });
  assert.equal(oauth.token, 'seller-token');
  assert.equal(oauth.mode, 'oauth');
  const legacy = await resolveMercadoPagoSellerToken({ pgPool: pool([]), sedeId: 7, runtime, env: ENV, defaultToken: 'platform-token' });
  assert.equal(legacy.token, 'legacy-sede-token');
  assert.equal(legacy.mode, 'legacy');
  await assert.rejects(() => resolveMercadoPagoSellerToken({ pgPool: pool([mpRow({ status: 'revoked' })]), sedeId: 7, runtime, env: ENV, defaultToken: 'platform-token' }), error => error.code === 'PAYMENT_CONNECTION_NOT_CONNECTED');
});

test('R2 MP seller lookup is bounded to the notification account and final comparison includes collector and mode', async () => {
  const found = await findMercadoPagoConnectionByAccount({ pgPool: pool([mpRow()]), accountId: 'seller-42', runtime, env: ENV });
  assert.equal(found.sedeId, 7);
  assert.equal(found.accountId, 'seller-42');
  assert.equal(await findMercadoPagoConnectionByAccount({ pgPool: pool([]), accountId: 'seller-42', runtime, env: ENV }), null);
  assert.equal(sameMercadoPagoPayment({ id: 1, external_reference: '42', currency_id: 'ARS', transaction_amount: 100, collector_id: 'seller-42', live_mode: false }, { id: 1, external_reference: '42', currency_id: 'ARS', transaction_amount: 100, collector_id: 'seller-42', live_mode: false }), true);
  assert.equal(sameMercadoPagoPayment({ id: 1, external_reference: '42', currency_id: 'ARS', transaction_amount: 100, collector_id: 'seller-42', live_mode: false }, { id: 1, external_reference: '42', currency_id: 'ARS', transaction_amount: 100, collector_id: 'seller-99', live_mode: false }), false);
});

test('QA720 Stripe Connect webhook requires a separate secret', () => {
  assert.throws(() => assertStripeConnectWebhookSecret({}), error => error.code === 'STRIPE_CONNECT_WEBHOOK_SECRET_NOT_CONFIGURED');
  assert.doesNotThrow(() => assertStripeConnectWebhookSecret({ STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-secret' }));
});


test('QA720 Stripe Connect QA secret requires staging and an sk_test_ key', () => {
  assert.equal(stripeConnectTestSecret({ STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_fixture' }, { staging: true }), 'sk_test_fixture');
  assert.equal(stripeConnectTestSecret({ STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_live_fixture' }, { staging: true }), '');
  assert.equal(stripeConnectTestSecret({ STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_fixture' }, { staging: false }), '');
});
