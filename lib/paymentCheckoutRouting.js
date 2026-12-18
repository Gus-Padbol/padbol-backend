import {
  PAYMENT_PROVIDERS,
  connectionAad,
  decryptPaymentSecret,
  paymentEnvironment,
  providerAvailability,
  readPaymentConnectionConfig,
} from './paymentConnections.js';

const clean = value => String(value ?? '').trim();
export const STRIPE_CONNECT_WEBHOOK_SECRET_ENV = 'STRIPE_CONNECT_WEBHOOK_SECRET';
export const STRIPE_CONNECT_TEST_SECRET_ENV = 'STRIPE_CONNECT_TEST_SECRET_KEY';

export class PaymentCheckoutRoutingError extends Error {
  constructor(code, status = 503) {
    super(code);
    this.name = 'PaymentCheckoutRoutingError';
    this.code = code;
    this.status = status;
  }
}

const fail = (code, status = 503) => {
  throw new PaymentCheckoutRoutingError(code, status);
};

function failClosedForAvailability(provider, runtime, config) {
  const availability = providerAvailability(config, provider, runtime);
  if (availability?.can_connect) return;
  if (availability?.reason === 'feature_disabled') fail('PAYMENT_CONNECTIONS_FEATURE_DISABLED', 403);
  if (availability?.reason === 'qa_only') fail('PAYMENT_CONNECTIONS_ENVIRONMENT_NOT_ALLOWED', 403);
  if (availability?.reason === 'not_configured') fail('PAYMENT_CONNECTIONS_NOT_CONFIGURED', 503);
  if (availability?.reason === 'not_allowed') fail('PAYMENT_CONNECTIONS_NOT_ALLOWED', 503);
  if (availability?.reason === 'unknown_provider') fail('UNKNOWN_PAYMENT_PROVIDER', 400);
  fail('PAYMENT_CONNECTIONS_NOT_ALLOWED', 503);
}

function capabilitiesReady(provider, capabilities) {
  const raw = capabilities && typeof capabilities === 'object' ? capabilities : {};
  if (provider === 'stripe') {
    return raw.charges_enabled === true
      && raw.payouts_enabled === true
      && (!raw.card_payments || raw.card_payments === 'active')
      && (!raw.transfers || raw.transfers === 'active');
  }
  if (provider === 'mercadopago') return Boolean(clean(raw.site_id));
  return false;
}

function validAccountId(provider, value) {
  const accountId = clean(value);
  if (provider === 'stripe') return /^acct_[A-Za-z0-9]+$/.test(accountId) ? accountId : null;
  if (provider === 'mercadopago') return accountId && accountId.length <= 255 ? accountId : null;
  return null;
}

function parseCapabilities(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value === 'string' && value) {
    try { return JSON.parse(value); } catch { return {}; }
  }
  return {};
}

async function loadRows({ pgPool, sedeId, provider, runtime, env = process.env }) {
  if (!PAYMENT_PROVIDERS.includes(provider)) fail('UNKNOWN_PAYMENT_PROVIDER', 400);
  const config = readPaymentConnectionConfig(env, runtime);
  if (!pgPool) {
    if (config.enabled) fail('PAYMENT_CONNECTIONS_DATABASE_UNAVAILABLE', 503);
    return { config, rows: [] };
  }
  try {
    const { rows } = await pgPool.query(
      `SELECT provider, provider_account_id, status, capabilities, environment, token_enc, token_expires_at
       FROM public.payment_connections
       WHERE sede_id = $1 AND provider = $2`,
      [Number(sedeId), provider],
    );
    return { config, rows: Array.isArray(rows) ? rows : [] };
  } catch (error) {
    const missingTable = ['42P01', '3F000'].includes(String(error?.code || ''));
    if (missingTable && !config.enabled) return { config, rows: [] };
    if (missingTable) fail('PAYMENT_CONNECTIONS_TABLE_UNAVAILABLE', 503);
    fail('PAYMENT_CONNECTIONS_READ_FAILED', 503);
  }
}

function currentRow(rows, environment) {
  if (!rows.length) return null;
  const match = rows.find(row => row.environment === environment);
  if (!match) fail('PAYMENT_CONNECTION_ENVIRONMENT_MISMATCH', 409);
  return match;
}

function assertAccountRow({ row, provider, sedeId, environment }) {
  const accountId = validAccountId(provider, row?.provider_account_id);
  if (!accountId) fail('PAYMENT_CONNECTION_ACCOUNT_INVALID', 409);
  if (clean(row?.environment) !== environment) fail('PAYMENT_CONNECTION_ENVIRONMENT_MISMATCH', 409);
  return { accountId, environment, provider, sedeId: Number(sedeId), capabilities: parseCapabilities(row?.capabilities) };
}

function decryptMercadoPagoToken({ config, row, sedeId, accountId, environment }) {
  if (!config?.key) fail('PAYMENT_CONNECTION_ENCRYPTION_UNAVAILABLE', 503);
  if (!clean(row?.token_enc)) fail('PAYMENT_CONNECTION_TOKEN_UNAVAILABLE', 503);
  try {
    const token = decryptPaymentSecret(row.token_enc, {
      key: config.key,
      aad: connectionAad({ sedeId: Number(sedeId), provider: 'mercadopago', environment, accountId, purpose: 'access' }),
    });
    if (!clean(token)) fail('PAYMENT_CONNECTION_TOKEN_UNAVAILABLE', 503);
    return token;
  } catch (error) {
    if (error instanceof PaymentCheckoutRoutingError) throw error;
    fail('PAYMENT_CONNECTION_TOKEN_INVALID', 503);
  }
}

/**
 * Resolve the real seller/platform account for a venue checkout. Any existing
 * payment_connections row is authoritative: it is never bypassed in favour of
 * the platform legacy account, including when the row is revoked or incomplete.
 * Legacy remains only when the venue has no connection row.
 */
async function resolveRouteFromRows({ pgPool, sedeId, provider, runtime, env = process.env, requireAvailability }) {
  if (!PAYMENT_PROVIDERS.includes(provider)) fail('UNKNOWN_PAYMENT_PROVIDER', 400);
  const environment = paymentEnvironment(runtime);
  const { config, rows } = await loadRows({ pgPool, sedeId, provider, runtime, env });
  if (!rows.length) return { mode: 'legacy', provider, environment, accountId: null, accessToken: null, account: null };
  if (requireAvailability) failClosedForAvailability(provider, runtime, config);

  const row = currentRow(rows, environment);
  if (clean(row.status) !== 'connected') fail('PAYMENT_CONNECTION_NOT_CONNECTED', 409);
  const account = assertAccountRow({ row, provider, sedeId, environment });
  if (!capabilitiesReady(provider, account.capabilities)) fail('PAYMENT_CONNECTION_CAPABILITIES_NOT_READY', 409);
  if (provider === 'mercadopago') {
    return {
      mode: 'oauth',
      provider,
      environment,
      accountId: account.accountId,
      accessToken: decryptMercadoPagoToken({ config, row, sedeId, accountId: account.accountId, environment }),
      tokenExpiresAt: row.token_expires_at || null,
      account,
    };
  }
  return { mode: 'oauth', provider, environment, accountId: account.accountId, accessToken: null, tokenExpiresAt: row.token_expires_at || null, account };
}

export async function resolvePaymentRouteForCheckout({
  pgPool,
  sedeId,
  provider,
  runtime,
  env = process.env,
} = {}) {
  return resolveRouteFromRows({ pgPool, sedeId, provider, runtime, env, requireAvailability: true });
}

/** Read/reconciliation paths may use a signed/known reservation even when the feature kill switch is off. */
export async function resolvePaymentRouteForRead({
  pgPool,
  sedeId,
  provider,
  runtime,
  env = process.env,
} = {}) {
  return resolveRouteFromRows({ pgPool, sedeId, provider, runtime, env, requireAvailability: false });
}

/** Account used by a read-only Stripe return. Revoked rows still identify the original account. */
export async function resolveStripeReturnAccount({
  pgPool,
  sedeId,
  runtime,
  env = process.env,
} = {}) {
  const environment = paymentEnvironment(runtime);
  const { rows } = await loadRows({ pgPool, sedeId, provider: 'stripe', runtime, env });
  if (!rows.length) return { mode: 'legacy', accountId: null, environment };
  const row = currentRow(rows, environment);
  const account = assertAccountRow({ row, provider: 'stripe', sedeId, environment });
  return { mode: 'oauth', accountId: account.accountId, environment };
}

/** Verify a Connect event account is mapped to the reservation venue. */
export async function verifyStripeAccountForSede({
  pgPool,
  sedeId,
  accountId,
  runtime,
  env = process.env,
} = {}) {
  const environment = paymentEnvironment(runtime);
  const expected = clean(accountId);
  if (!/^acct_[A-Za-z0-9]+$/.test(expected)) fail('STRIPE_CONNECT_ACCOUNT_INVALID', 400);
  const { rows } = await loadRows({ pgPool, sedeId, provider: 'stripe', runtime, env });
  if (!rows.length) fail('STRIPE_CONNECT_ACCOUNT_UNKNOWN', 409);
  const row = rows.find(candidate => clean(candidate.environment) === environment && clean(candidate.provider_account_id) === expected);
  if (!row) fail('STRIPE_CONNECT_ACCOUNT_CROSSED', 409);
  return { accountId: expected, environment, sedeId: Number(sedeId) };
}

/** Verify a Connect event account is mapped to at least one venue in the current environment. */
export async function verifyStripeAccountIsMapped({
  pgPool,
  accountId,
  runtime,
  env = process.env,
} = {}) {
  const environment = paymentEnvironment(runtime);
  const expected = clean(accountId);
  if (!/^acct_[A-Za-z0-9]+$/.test(expected)) fail('STRIPE_CONNECT_ACCOUNT_INVALID', 400);
  if (!pgPool) fail('PAYMENT_CONNECTIONS_DATABASE_UNAVAILABLE', 503);
  const config = readPaymentConnectionConfig(env, runtime);
  try {
    const { rows } = await pgPool.query(
      `SELECT sede_id FROM public.payment_connections
       WHERE provider='stripe' AND environment=$1 AND provider_account_id=$2
       LIMIT 1`,
      [environment, expected],
    );
    if (!rows?.length) fail('STRIPE_CONNECT_ACCOUNT_UNKNOWN', 409);
    return { accountId: expected, environment, sedeId: Number(rows[0].sede_id) };
  } catch (error) {
    if (error instanceof PaymentCheckoutRoutingError) throw error;
    fail(config.enabled ? 'PAYMENT_CONNECTIONS_TABLE_UNAVAILABLE' : 'STRIPE_CONNECT_ACCOUNT_UNKNOWN', config.enabled ? 503 : 409);
  }
}

/** Bounded MP seller lookup from the notification user_id hint; the payment API remains authoritative. */
export async function findMercadoPagoConnectionByAccount({
  pgPool,
  accountId,
  runtime,
  env = process.env,
} = {}) {
  const expected = clean(accountId);
  if (!expected || !pgPool) return null;
  const environment = paymentEnvironment(runtime);
  const config = readPaymentConnectionConfig(env, runtime);
  try {
    const { rows } = await pgPool.query(
      `SELECT sede_id, provider_account_id, status, capabilities, environment, token_enc, token_expires_at
       FROM public.payment_connections
       WHERE provider='mercadopago' AND environment=$1 AND provider_account_id=$2
       LIMIT 1`,
      [environment, expected],
    );
    if (!rows?.length) return null;
    const row = rows[0];
    const accountIdValue = validAccountId('mercadopago', row.provider_account_id);
    if (!accountIdValue) fail('PAYMENT_CONNECTION_ACCOUNT_INVALID', 409);
    return { sedeId: Number(row.sede_id), accountId: accountIdValue, environment, row };
  } catch (error) {
    if (error instanceof PaymentCheckoutRoutingError) throw error;
    const missingTable = ['42P01', '3F000'].includes(String(error?.code || ''));
    if (missingTable && !config.enabled) return null;
    fail(missingTable ? 'PAYMENT_CONNECTIONS_TABLE_UNAVAILABLE' : 'PAYMENT_CONNECTIONS_READ_FAILED', 503);
  }
}

/** Whether a venue already has a Stripe OAuth row, used to reject legacy platform webhooks. */
export async function stripeSedeHasOAuthRow({
  pgPool,
  sedeId,
  runtime,
  env = process.env,
} = {}) {
  const { rows } = await loadRows({ pgPool, sedeId, provider: 'stripe', runtime, env });
  return rows.length > 0;
}

/** The seller token for an MP venue. OAuth rows are authoritative; legacy has no row. */
export async function resolveMercadoPagoSellerToken({
  pgPool,
  sedeId,
  runtime,
  env = process.env,
  defaultToken,
} = {}) {
  const route = await resolvePaymentRouteForRead({
    pgPool, sedeId, provider: 'mercadopago', runtime, env,
  });
  if (route.mode === 'oauth') return { token: route.accessToken, mode: 'oauth', accountId: route.accountId, sedeId: Number(sedeId) };
  let legacyToken = '';
  if (pgPool) {
    try {
      const { rows } = await pgPool.query('SELECT mp_access_token FROM sedes WHERE id = $1 LIMIT 1', [Number(sedeId)]);
      legacyToken = clean(rows?.[0]?.mp_access_token);
    } catch {
      fail('MP_SELLER_TOKEN_LOOKUP_FAILED', 503);
    }
  }
  const token = legacyToken || clean(defaultToken) || clean(env?.MP_ACCESS_TOKEN);
  if (!token) fail('MP_SELLER_TOKEN_UNAVAILABLE', 503);
  return { token, mode: 'legacy', accountId: null, sedeId: Number(sedeId) };
}

export function stripeConnectTestSecret(env = process.env, runtime) {
  if (runtime?.staging !== true) return '';
  const key = clean(env?.[STRIPE_CONNECT_TEST_SECRET_ENV]);
  return key.startsWith('sk_test_') ? key : '';
}

export function assertStripeConnectWebhookSecret(env = process.env) {
  if (!clean(env?.[STRIPE_CONNECT_WEBHOOK_SECRET_ENV])) {
    fail('STRIPE_CONNECT_WEBHOOK_SECRET_NOT_CONFIGURED', 503);
  }
}

export function stripeAccountRequestOptions(route) {
  return route?.mode === 'oauth' && clean(route.accountId) ? { stripeAccount: clean(route.accountId) } : undefined;
}

export function sameMercadoPagoPayment(left, right) {
  if (!left || !right) return false;
  const fields = ['id', 'external_reference', 'currency_id', 'transaction_amount', 'collector_id', 'live_mode'];
  return fields.every(field => String(left[field] ?? '') === String(right[field] ?? ''));
}
