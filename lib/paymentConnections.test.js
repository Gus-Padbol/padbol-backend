import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAYMENT_PROVIDERS,
  PaymentConnectionError,
  buildPaymentAuthorizationUrl,
  decryptPaymentSecret,
  encryptPaymentSecret,
  exchangePaymentProviderCode,
  newOAuthState,
  newPkcePair,
  paymentEncryptionKey,
  paymentEnvironment,
  paymentUiRedirectUrl,
  providerAvailability,
  publicPaymentConnectionStatuses,
  readPaymentConnectionConfig,
} from './paymentConnections.js';

const keyHex = 'a'.repeat(64);
const secret = 'SYNTHETIC_SECRET_VALUE';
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
  STRIPE_CONNECT_REDIRECT_URI: 'https://backend.test/api/payments/connections/stripe/callback',
};
const runtime = { staging: true, outboundDeliveryEnabled: true };

const response = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('payment encryption is AES-GCM and requires the dedicated 32-byte key, never plaintext storage', () => {
  const key = paymentEncryptionKey(keyHex);
  assert.equal(key.length, 32);
  const encrypted = encryptPaymentSecret('APP_USR-secret-token', { key, aad: 'payment-state:abc:code' });
  assert.match(encrypted, /^v1:/);
  assert.equal(encrypted.includes('APP_USR-secret-token'), false);
  assert.equal(decryptPaymentSecret(encrypted, { key, aad: 'payment-state:abc:code' }), 'APP_USR-secret-token');
  assert.throws(() => decryptPaymentSecret(encrypted, { key, aad: 'other-purpose' }), e => e.code === 'PAYMENT_SECRET_INVALID');
  assert.equal(paymentEncryptionKey('not-a-32-byte-key'), null);
  assert.equal(paymentEncryptionKey('a'.repeat(63)), null);
});

test('feature flag is OFF by default and missing provider configuration fails closed without pretending connected', () => {
  const config = readPaymentConnectionConfig({});
  assert.equal(config.enabled, false);
  const statuses = publicPaymentConnectionStatuses(config, runtime);
  for (const provider of PAYMENT_PROVIDERS) {
    assert.equal(statuses[provider].status, 'not_configured');
    assert.equal(statuses[provider].can_connect, false);
    assert.equal(statuses[provider].reason, 'feature_disabled');
  }

  const enabledMissing = readPaymentConnectionConfig({ BACKEND_RUNTIME_MODE: 'staging', PAYMENT_CONNECTIONS_ENABLED: 'true' });
  for (const provider of PAYMENT_PROVIDERS) {
    const availability = providerAvailability(enabledMissing, provider, runtime);
    assert.equal(availability.can_connect, false);
    assert.equal(availability.status, 'not_configured');
    assert.ok(availability.missing.includes('PAYMENT_CONNECTIONS_ENCRYPTION_KEY'));
    assert.ok(availability.missing.includes('PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST'));
  }
  assert.equal(providerAvailability(readPaymentConnectionConfig(env), 'stripe', { ...runtime, outboundDeliveryEnabled: false }).reason, 'not_allowed');
  assert.equal(providerAvailability(readPaymentConnectionConfig(env), 'stripe', { ...runtime, outboundDeliveryEnabled: false }).status, 'restricted');
  assert.equal(providerAvailability(readPaymentConnectionConfig(env), 'stripe', { ...runtime, staging: false }).reason, 'qa_only');
  assert.equal(providerAvailability(readPaymentConnectionConfig(env), 'stripe', { ...runtime, staging: false }).status, 'restricted');
  assert.equal(providerAvailability(readPaymentConnectionConfig({ ...env, STRIPE_CONNECT_TEST_SECRET_KEY: '' }), 'stripe', runtime).can_connect, false);
  assert.equal(providerAvailability(readPaymentConnectionConfig({ ...env, STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_live_wrong_mode' }), 'stripe', runtime).can_connect, false);
  assert.equal(readPaymentConnectionConfig({ ...env, STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_live_wrong_mode' }).providers.stripe.missing.includes('STRIPE_CONNECT_TEST_SECRET_KEY'), true);
  assert.equal(providerAvailability(readPaymentConnectionConfig({ ...env, STRIPE_CONNECT_TEST_SECRET_KEY: '', STRIPE_SECRET_KEY: 'sk_live_production_only' }, { staging: true }), 'stripe', runtime).can_connect, false);
  assert.equal(readPaymentConnectionConfig({ ...env, PAYMENT_CONNECTIONS_ENCRYPTION_KEY: '', IDENTIDAD_ENCRYPTION_KEY: 'd'.repeat(64) }).providers.stripe.missing.includes('PAYMENT_CONNECTIONS_ENCRYPTION_KEY'), true);
});

test('authorization URLs use PKCE for Mercado Pago and read_write for Stripe; secrets never enter the URL', () => {
  const config = readPaymentConnectionConfig(env);
  const { state } = newOAuthState();
  const pkce = newPkcePair();
  const mp = new URL(buildPaymentAuthorizationUrl({ provider: 'mercadopago', config, state, pkceChallenge: pkce.challenge, environment: 'test' }));
  assert.equal(mp.origin, 'https://auth.mercadopago.com');
  assert.equal(mp.searchParams.get('response_type'), 'code');
  assert.equal(mp.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(mp.searchParams.get('code_challenge'), pkce.challenge);
  assert.equal(mp.searchParams.get('state'), state);
  assert.equal(mp.searchParams.has('test_token'), false);
  assert.equal(mp.searchParams.get('redirect_uri'), env.MERCADOPAGO_CONNECT_REDIRECT_URI);
  assert.equal(mp.toString().includes(env.MERCADOPAGO_CONNECT_CLIENT_SECRET), false);

  const stripe = new URL(buildPaymentAuthorizationUrl({ provider: 'stripe', config, state, environment: 'test' }));
  assert.equal(stripe.origin, 'https://connect.stripe.com');
  assert.equal(stripe.searchParams.get('scope'), 'read_write');
  assert.equal(stripe.searchParams.get('state'), state);
  assert.equal(stripe.searchParams.get('redirect_uri'), env.STRIPE_CONNECT_REDIRECT_URI);
  assert.equal(stripe.toString().includes(env.STRIPE_SECRET_KEY), false);
});

test('payment UI redirect is fixed to DEV admin and never contains provider codes or tokens', () => {
  const url = new URL(paymentUiRedirectUrl({ provider: 'mercadopago', state: 'random_state', error: 'access_denied' }));
  assert.equal(url.origin, 'https://padbol-match-dev-juanpi.vercel.app');
  assert.equal(url.pathname, '/admin');
  assert.equal(url.searchParams.get('tab'), 'mi_sede');
  assert.equal(url.searchParams.get('payment_provider'), 'mercadopago');
  assert.equal(url.searchParams.get('payment_connection_state'), 'random_state');
  assert.equal(url.searchParams.get('payment_connection_error'), 'access_denied');
  assert.equal(url.searchParams.has('code'), false);
  assert.equal(url.searchParams.has('access_token'), false);
});

test('Mercado Pago exchange validates token mode and provider account, and keeps PKCE in the server request', async () => {
  const config = readPaymentConnectionConfig(env);
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/oauth/token')) {
      return response(200, { access_token: secret, refresh_token: 'refresh-synthetic', live_mode: false, user_id: 123, scope: 'read_write', expires_in: 3600 });
    }
    if (String(url).endsWith('/users/me')) return response(200, { id: 123, site_id: 'MLA', country_id: 'AR' });
    return response(404, {});
  };
  const exchanged = await exchangePaymentProviderCode({ provider: 'mercadopago', code: 'code_synthetic', codeVerifier: 'verifier_synthetic', config, environment: 'test', fetchImpl });
  assert.equal(exchanged.providerAccountId, '123');
  assert.equal(exchanged.environment, 'test');
  assert.equal(exchanged.capabilities.site_id, 'MLA');
  assert.equal(exchanged.accessToken, secret);
  const tokenBody = JSON.parse(calls[0].options.body);
  assert.equal(tokenBody.code_verifier, 'verifier_synthetic');
  assert.equal(tokenBody.redirect_uri, env.MERCADOPAGO_CONNECT_REDIRECT_URI);
  assert.equal(tokenBody.test_token, true);
});

test('Stripe exchange requires Standard capability readiness and mode match; no account is created', async () => {
  const config = readPaymentConnectionConfig(env);
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url) === 'https://connect.stripe.com/oauth/token') return response(200, { access_token: secret, refresh_token: 'refresh-synthetic', livemode: false, scope: 'read_write', stripe_user_id: 'acct_synthetic' });
    if (String(url).endsWith('/v1/accounts/acct_synthetic')) return response(200, { id: 'acct_synthetic', type: 'standard', charges_enabled: true, payouts_enabled: true, details_submitted: true, capabilities: { card_payments: 'active', transfers: 'active' } });
    return response(404, {});
  };
  const exchanged = await exchangePaymentProviderCode({ provider: 'stripe', code: 'code_synthetic', codeVerifier: 'unused', config, environment: 'test', fetchImpl });
  assert.equal(exchanged.providerAccountId, 'acct_synthetic');
  assert.equal(exchanged.environment, 'test');
  assert.equal(exchanged.capabilities.payouts_enabled, true);
  assert.equal(calls.some(call => call.url === 'https://api.stripe.com/v1/accounts' && call.options.method === 'POST'), false);
  assert.equal(calls[0].options.method, 'POST');
});

test('provider failures and capability failures expose safe codes only and no provider error body/secret', async () => {
  const config = readPaymentConnectionConfig(env);
  const fetchImpl = async () => response(400, { error: 'invalid_grant', error_description: 'raw sk_test_synthetic_platform_secret' });
  await assert.rejects(
    exchangePaymentProviderCode({ provider: 'stripe', code: 'code_synthetic', codeVerifier: 'unused', config, environment: 'test', fetchImpl }),
    error => {
      assert.equal(error.code, 'PROVIDER_EXCHANGE_FAILED');
      assert.equal(String(error.message).includes('sk_test_synthetic_platform_secret'), false);
      return true;
    },
  );
  const mpLiveMismatch = async (url) => String(url).endsWith('/oauth/token')
    ? response(200, { access_token: secret, live_mode: true, user_id: 9 })
    : response(200, { id: 9, site_id: 'MLA' });
  await assert.rejects(
    exchangePaymentProviderCode({ provider: 'mercadopago', code: 'code_synthetic', codeVerifier: 'verifier_synthetic', config, environment: 'test', fetchImpl: mpLiveMismatch }),
    error => error.code === 'PROVIDER_MODE_MISMATCH',
  );
  const liveMismatch = async (url) => String(url) === 'https://connect.stripe.com/oauth/token'
    ? response(200, { access_token: secret, livemode: true, scope: 'read_write', stripe_user_id: 'acct_synthetic' })
    : response(200, { id: 'acct_synthetic', type: 'standard', charges_enabled: true, payouts_enabled: true, capabilities: { card_payments: 'active', transfers: 'active' } });
  await assert.rejects(
    exchangePaymentProviderCode({ provider: 'stripe', code: 'code_synthetic', config, environment: 'test', fetchImpl: liveMismatch }),
    error => error.code === 'PROVIDER_MODE_MISMATCH',
  );
  const noCapabilities = async (url) => String(url) === 'https://connect.stripe.com/oauth/token'
    ? response(200, { access_token: secret, livemode: false, scope: 'read_write', stripe_user_id: 'acct_synthetic' })
    : response(200, { id: 'acct_synthetic', type: 'standard', charges_enabled: false, payouts_enabled: false, capabilities: { card_payments: 'inactive' } });
  await assert.rejects(
    exchangePaymentProviderCode({ provider: 'stripe', code: 'code_synthetic', config, environment: 'test', fetchImpl: noCapabilities }),
    error => error.code === 'PROVIDER_CAPABILITIES_INVALID',
  );
});

test('frontend state contract maps configured, pending, connected and restricted states without false connected', () => {
  const config = readPaymentConnectionConfig(env);
  const states = publicPaymentConnectionStatuses(config, runtime, {
    mercadopago: { connection: null, state: { status: 'code_pending' } },
    stripe: { connection: { provider: 'stripe', provider_account_id: 'acct_synthetic', capabilities: { charges_enabled: false, payouts_enabled: true } }, state: null },
  });
  assert.equal(states.mercadopago.status, 'pending');
  assert.equal(states.mercadopago.can_connect, true);
  assert.equal(states.stripe.status, 'restricted');
  assert.equal(states.stripe.reason, 'capabilities_not_verified');
  assert.equal(publicPaymentConnectionStatuses(config, runtime, {
    mercadopago: { connection: null, state: null },
    stripe: { connection: { provider: 'stripe', provider_account_id: 'acct_synthetic', capabilities: { charges_enabled: true, payouts_enabled: true, card_payments: 'active', transfers: 'active' } }, state: null },
  }).stripe.status, 'connected');
  assert.equal(publicPaymentConnectionStatuses(config, runtime, {
    mercadopago: { connection: null, state: { status: 'error' } },
  }).mercadopago.status, 'error');
  assert.equal(publicPaymentConnectionStatuses(config, runtime, {
    mercadopago: { connection: null, state: null },
  }).mercadopago.status, 'ready');
});
