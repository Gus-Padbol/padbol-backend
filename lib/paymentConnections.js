import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const PAYMENT_PROVIDERS = Object.freeze(['mercadopago', 'stripe']);
export const PAYMENT_UI_ORIGIN = 'https://padbol-match-dev-juanpi.vercel.app';
// Known production UI origins; a production deployment must select one explicitly.
const PRODUCTION_UI_ORIGINS = new Set([
  'https://padbolmatch.com', 'https://www.padbolmatch.com',
  'https://padbol.com', 'https://www.padbol.com',
  'https://padbol-match-9abn.vercel.app', 'https://padbol-match-9abn-klwz8xz8w-padbol1.vercel.app',
  'https://padbol-match.netlify.app',
]);
export const PAYMENT_CONNECTION_ENV = Object.freeze({
  ENABLED: 'PAYMENT_CONNECTIONS_ENABLED',
  ENCRYPTION: 'PAYMENT_CONNECTIONS_ENCRYPTION_KEY',
  CALLBACK_ALLOWLIST: 'PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST',
  MP_CLIENT_ID: 'MERCADOPAGO_CONNECT_CLIENT_ID',
  MP_CLIENT_SECRET: 'MERCADOPAGO_CONNECT_CLIENT_SECRET',
  MP_REDIRECT_URI: 'MERCADOPAGO_CONNECT_REDIRECT_URI',
  STRIPE_CLIENT_ID: 'STRIPE_CONNECT_CLIENT_ID',
  STRIPE_SECRET: 'STRIPE_SECRET_KEY',
  STRIPE_TEST_SECRET: 'STRIPE_CONNECT_TEST_SECRET_KEY',
  STRIPE_REDIRECT_URI: 'STRIPE_CONNECT_REDIRECT_URI',
  PRODUCTION_ENABLED: 'PAYMENT_CONNECTIONS_PRODUCTION_ENABLED',
  PRODUCTION_UI_ORIGIN: 'PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN',
  UI_ORIGIN: 'PAYMENT_CONNECTIONS_UI_ORIGIN',
});

const clean = value => String(value ?? '').trim();
const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
const base64url = value => Buffer.from(value).toString('base64url');
const callbackPath = provider => `/api/payments/connections/${provider}/callback`;
const STATE_TTL_MS = 15 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 10000;

export class PaymentConnectionError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = 'PaymentConnectionError';
    this.code = code;
    this.status = status;
  }
}

export function paymentEncryptionKey(raw) {
  const value = clean(raw);
  if (!value) return null;
  if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, 'hex');
  if (/^[A-Za-z0-9+/]{43}=?$/.test(value)) {
    try {
      const key = Buffer.from(value, 'base64');
      return key.length === 32 ? key : null;
    } catch { return null; }
  }
  return null;
}

function callbackAllowlist(raw) {
  const origins = new Set();
  for (const item of String(raw || '').split(',')) {
    const value = item.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) continue;
      if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) continue;
      origins.add(url.origin);
    } catch { /* invalid allowlist entries are ignored, never reflected */ }
  }
  return origins;
}

function productionUiOrigin(env) {
  const value = clean(env[PAYMENT_CONNECTION_ENV.PRODUCTION_UI_ORIGIN] || env[PAYMENT_CONNECTION_ENV.UI_ORIGIN]);
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return PRODUCTION_UI_ORIGINS.has(url.origin) ? url.origin : null;
  } catch { return null; }
}

function validCallbackUri(provider, value, allowlist) {
  const raw = clean(value);
  if (!raw) return false;
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return false;
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) return false;
  if (!allowlist.has(url.origin)) return false;
  return url.pathname === callbackPath(provider);
}

export function readPaymentConnectionConfig(env = process.env, runtime = null) {
  const envMode = String(env.BACKEND_RUNTIME_MODE || '').trim().toLowerCase();
  const staging = runtime?.staging === true || (!runtime && (envMode ? envMode === 'staging' : Boolean(clean(env[PAYMENT_CONNECTION_ENV.STRIPE_TEST_SECRET]))));
  const allowlist = callbackAllowlist(env[PAYMENT_CONNECTION_ENV.CALLBACK_ALLOWLIST]);
  const key = paymentEncryptionKey(env[PAYMENT_CONNECTION_ENV.ENCRYPTION]);
  const productionOrigin = productionUiOrigin(env);
  const uiOrigin = staging ? PAYMENT_UI_ORIGIN : productionOrigin;
  const sharedMissing = [];
  if (!staging && !productionOrigin) sharedMissing.push(PAYMENT_CONNECTION_ENV.PRODUCTION_UI_ORIGIN);
  if (!key) sharedMissing.push(PAYMENT_CONNECTION_ENV.ENCRYPTION);
  if (!allowlist.size) sharedMissing.push(PAYMENT_CONNECTION_ENV.CALLBACK_ALLOWLIST);

  const provider = (name, values, redirectName) => {
    const missing = [...sharedMissing];
    if (!clean(values.clientId)) missing.push(values.clientIdName);
    if (!clean(values.clientSecret)) missing.push(values.clientSecretName);
    if (!validCallbackUri(name, values.redirectUri, allowlist)) missing.push(redirectName);
    return {
      clientId: clean(values.clientId),
      clientSecret: clean(values.clientSecret),
      redirectUri: clean(values.redirectUri),
      missing: [...new Set(missing)],
    };
  };

  return {
    enabled: env[PAYMENT_CONNECTION_ENV.ENABLED] === 'true',
    productionEnabled: env[PAYMENT_CONNECTION_ENV.PRODUCTION_ENABLED] === 'true',
    staging,
    uiOrigin,
    productionUiOrigin: productionOrigin,
    allowlist,
    key,
    providers: {
      mercadopago: provider('mercadopago', {
        clientId: env[PAYMENT_CONNECTION_ENV.MP_CLIENT_ID],
        clientIdName: PAYMENT_CONNECTION_ENV.MP_CLIENT_ID,
        clientSecret: env[PAYMENT_CONNECTION_ENV.MP_CLIENT_SECRET],
        clientSecretName: PAYMENT_CONNECTION_ENV.MP_CLIENT_SECRET,
        redirectUri: env[PAYMENT_CONNECTION_ENV.MP_REDIRECT_URI],
      }, PAYMENT_CONNECTION_ENV.MP_REDIRECT_URI),
      stripe: (() => {
        const testKey = clean(env[PAYMENT_CONNECTION_ENV.STRIPE_TEST_SECRET]);
        const liveKey = clean(env[PAYMENT_CONNECTION_ENV.STRIPE_SECRET]);
        const useTestKey = staging;
        const clientSecret = useTestKey ? testKey : liveKey;
        const clientSecretName = useTestKey ? PAYMENT_CONNECTION_ENV.STRIPE_TEST_SECRET : PAYMENT_CONNECTION_ENV.STRIPE_SECRET;
        const invalidTestPrefix = useTestKey && clientSecret && !clientSecret.startsWith('sk_test_');
        const invalidLivePrefix = !useTestKey && clientSecret && !clientSecret.startsWith('sk_live_');
        return provider('stripe', {
          clientId: env[PAYMENT_CONNECTION_ENV.STRIPE_CLIENT_ID],
          clientIdName: PAYMENT_CONNECTION_ENV.STRIPE_CLIENT_ID,
          clientSecret: invalidTestPrefix || invalidLivePrefix ? '' : clientSecret,
          clientSecretName,
          redirectUri: env[PAYMENT_CONNECTION_ENV.STRIPE_REDIRECT_URI],
        }, PAYMENT_CONNECTION_ENV.STRIPE_REDIRECT_URI);
      })(),
    },
  };
}

export function paymentEnvironment(runtime) {
  return runtime?.staging === true ? 'test' : 'live';
}

export function providerAvailability(config, provider, runtime) {
  if (!config?.enabled) return { status: 'not_configured', can_connect: false, reason: 'feature_disabled', missing: [] };
  if (runtime?.staging === true) {
    if (config.staging !== true) return { status: 'restricted', can_connect: false, reason: 'qa_only', missing: [] };
    const entry = config.providers?.[provider];
    if (!entry) return { status: 'not_configured', can_connect: false, reason: 'unknown_provider', missing: [] };
    if (entry.missing.length) return { status: 'not_configured', can_connect: false, reason: 'not_configured', missing: entry.missing };
    if (runtime?.outboundDeliveryEnabled !== true) return { status: 'restricted', can_connect: false, reason: 'not_allowed', missing: [] };
    return { status: null, can_connect: true, reason: null, missing: [] };
  }
  if (String(runtime?.mode || '').trim().toLowerCase() !== 'production') return { status: 'restricted', can_connect: false, reason: 'qa_only', missing: [] };
  if (config.staging !== false) return { status: 'restricted', can_connect: false, reason: 'qa_only', missing: [] };
  if (!config.productionEnabled) return { status: 'restricted', can_connect: false, reason: 'qa_only', missing: [] };
  const entry = config.providers?.[provider];
  if (!entry) return { status: 'not_configured', can_connect: false, reason: 'unknown_provider', missing: [] };
  if (entry.missing.length) return { status: 'not_configured', can_connect: false, reason: 'not_configured', missing: entry.missing };
  if (runtime?.outboundDeliveryEnabled !== true) return { status: 'restricted', can_connect: false, reason: 'not_allowed', missing: [] };
  return { status: null, can_connect: true, reason: null, missing: [] };
}

export function connectionHasValidatedCapabilities(connection) {
  if (!connection || !connection.provider_account_id) return false;
  const caps = connection.capabilities && typeof connection.capabilities === 'object' ? connection.capabilities : {};
  if (connection.provider === 'stripe') {
    return caps.charges_enabled === true
      && caps.payouts_enabled === true
      && (!caps.card_payments || caps.card_payments === 'active')
      && (!caps.transfers || caps.transfers === 'active');
  }
  if (connection.provider === 'mercadopago') return Boolean(caps.site_id);
  return false;
}

function providerStatus(availability, entry) {
  if (!availability.can_connect) return availability;
  const connection = entry?.connection || null;
  const callbackState = entry?.state || null;
  if (connection) {
    if (connectionHasValidatedCapabilities(connection)) {
      return { status: 'connected', can_connect: true, reason: null, missing: [] };
    }
    return { status: 'restricted', can_connect: true, reason: 'capabilities_not_verified', missing: [] };
  }
  if (callbackState && ['code_pending', 'exchanging'].includes(callbackState.status)) {
    return { status: 'pending', can_connect: true, reason: null, missing: [] };
  }
  if (callbackState && ['error', 'failed'].includes(callbackState.status)) {
    return { status: 'error', can_connect: true, reason: 'callback_error', missing: [] };
  }
  return { status: 'ready', can_connect: true, reason: null, missing: [] };
}

export function publicPaymentConnectionStatuses(config, runtime, entries = {}) {
  const out = {};
  for (const provider of PAYMENT_PROVIDERS) {
    const availability = providerAvailability(config, provider, runtime);
    out[provider] = providerStatus(availability, entries[provider]);
  }
  return out;
}

function requireEncryptionKey(config) {
  if (!config?.key) throw new PaymentConnectionError('PAYMENT_ENCRYPTION_UNAVAILABLE', 503);
}

export function encryptPaymentSecret(value, { key, aad } = {}) {
  const plain = String(value ?? '');
  if (!plain) return null;
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new PaymentConnectionError('PAYMENT_ENCRYPTION_UNAVAILABLE', 503);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(aad || ''), 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${base64url(iv)}:${base64url(tag)}:${base64url(encrypted)}`;
}

export function decryptPaymentSecret(stored, { key, aad } = {}) {
  const value = String(stored ?? '').trim();
  if (!value) return null;
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new PaymentConnectionError('PAYMENT_ENCRYPTION_UNAVAILABLE', 503);
  const parts = value.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new PaymentConnectionError('PAYMENT_SECRET_INVALID', 503);
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const encrypted = Buffer.from(parts[3], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(String(aad || ''), 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    throw new PaymentConnectionError('PAYMENT_SECRET_INVALID', 503);
  }
}

export function newOAuthState() {
  const state = randomBytes(32).toString('base64url');
  return { state, hash: sha256(state) };
}

export function newPkcePair() {
  const verifier = randomBytes(64).toString('base64url');
  return {
    verifier,
    challenge: base64url(createHash('sha256').update(verifier).digest()),
  };
}

export function buildPaymentAuthorizationUrl({ provider, config, state, pkceChallenge, environment }) {
  const entry = config?.providers?.[provider];
  if (!entry || entry.missing.length) throw new PaymentConnectionError('PAYMENT_CONNECTION_NOT_CONFIGURED', 503);
  if (provider === 'mercadopago') {
    const url = new URL('https://auth.mercadopago.com/authorization');
    url.searchParams.set('client_id', entry.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('platform_id', 'mp');
    url.searchParams.set('state', state);
    url.searchParams.set('redirect_uri', entry.redirectUri);
    url.searchParams.set('code_challenge', pkceChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }
  if (provider === 'stripe') {
    const url = new URL('https://connect.stripe.com/oauth/authorize');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', entry.clientId);
    url.searchParams.set('scope', 'read_write');
    url.searchParams.set('redirect_uri', entry.redirectUri);
    url.searchParams.set('state', state);
    return url.toString();
  }
  throw new PaymentConnectionError('UNKNOWN_PAYMENT_PROVIDER', 400);
}

export function paymentUiRedirectUrl({ provider, state, error, uiOrigin = PAYMENT_UI_ORIGIN }) {
  const url = new URL('/admin', uiOrigin);
  url.searchParams.set('tab', 'mi_sede');
  if (PAYMENT_PROVIDERS.includes(provider)) url.searchParams.set('payment_provider', provider);
  if (state) url.searchParams.set('payment_connection_state', state);
  if (error) url.searchParams.set('payment_connection_error', error);
  return url.toString();
}

function safeCallbackError(value) {
  const allowed = new Set([
    'access_denied', 'invalid_request', 'invalid_scope', 'invalid_redirect_uri',
    'unsupported_response_type', 'unauthorized_client', 'server_error',
    'temporarily_unavailable', 'provider_error',
  ]);
  const code = clean(value);
  return allowed.has(code) ? code : 'provider_error';
}

export function safeProviderErrorCode(error, fallback = 'PROVIDER_ERROR') {
  const code = clean(error?.code);
  return /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : fallback;
}

async function providerJson(url, options, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { ...options, signal: controller.signal, redirect: 'error' });
    const text = await response.text().catch(() => '');
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (!response.ok) throw new PaymentConnectionError('PROVIDER_EXCHANGE_FAILED', 502);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PaymentConnectionError('PROVIDER_RESPONSE_INVALID', 502);
    return data;
  } catch (error) {
    if (error instanceof PaymentConnectionError) throw error;
    if (error?.name === 'AbortError') throw new PaymentConnectionError('PROVIDER_TIMEOUT', 504);
    throw new PaymentConnectionError('PROVIDER_UNAVAILABLE', 502);
  } finally {
    clearTimeout(timer);
  }
}

function providerModeMatches(flag, environment) {
  return typeof flag === 'boolean' && flag === (environment === 'live');
}

function accountCapabilities(source) {
  const caps = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
  const out = {};
  for (const key of ['card_payments', 'transfers', 'charges_enabled', 'payouts_enabled', 'details_submitted', 'site_id', 'country_id']) {
    if (Object.prototype.hasOwnProperty.call(source || {}, key)) out[key] = source[key];
  }
  if (Object.prototype.hasOwnProperty.call(caps, 'card_payments')) out.card_payments = caps.card_payments;
  if (Object.prototype.hasOwnProperty.call(caps, 'transfers')) out.transfers = caps.transfers;
  return out;
}

export async function exchangePaymentProviderCode({ provider, code, codeVerifier, config, environment, fetchImpl = (...args) => fetch(...args) }) {
  const entry = config?.providers?.[provider];
  if (!entry || entry.missing.length) throw new PaymentConnectionError('PAYMENT_CONNECTION_NOT_CONFIGURED', 503);
  if (!clean(code)) throw new PaymentConnectionError('PROVIDER_CODE_MISSING', 400);
  if (provider === 'mercadopago') {
    const token = await providerJson('https://api.mercadopago.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_id: entry.clientId,
        client_secret: entry.clientSecret,
        code,
        redirect_uri: entry.redirectUri,
        code_verifier: codeVerifier,
        grant_type: 'authorization_code',
        ...(environment === 'test' ? { test_token: true } : {}),
      }),
    }, fetchImpl);
    if (!providerModeMatches(token.live_mode, environment)) throw new PaymentConnectionError('PROVIDER_MODE_MISMATCH', 409);
    const expiresIn = Number(token.expires_in);
    if (!Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isInteger(expiresIn)) throw new PaymentConnectionError('PROVIDER_TOKEN_EXPIRY_INVALID', 502);
    if (typeof token.access_token !== 'string' || !token.access_token.trim()) throw new PaymentConnectionError('PROVIDER_TOKEN_INVALID', 502);
    const me = await providerJson('https://api.mercadopago.com/users/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
    }, fetchImpl);
    const accountId = clean(me.id);
    if (!accountId || (token.user_id != null && clean(token.user_id) !== accountId)) throw new PaymentConnectionError('PROVIDER_ACCOUNT_INVALID', 502);
    return {
      provider,
      providerAccountId: accountId,
      environment,
      capabilities: accountCapabilities({ site_id: me.site_id, country_id: me.country_id }),
      accessToken: token.access_token,
      refreshToken: typeof token.refresh_token === 'string' && token.refresh_token ? token.refresh_token : null,
      scope: clean(token.scope) || null,
      expiresIn,
    };
  }
  if (provider === 'stripe') {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, client_secret: entry.clientSecret });
    const token = await providerJson('https://connect.stripe.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    }, fetchImpl);
    if (!providerModeMatches(token.livemode, environment)) throw new PaymentConnectionError('PROVIDER_MODE_MISMATCH', 409);
    if (typeof token.scope !== 'string' || !token.scope.includes('read_write')) throw new PaymentConnectionError('PROVIDER_SCOPE_MISMATCH', 409);
    const accountId = clean(token.stripe_user_id);
    if (!/^acct_[A-Za-z0-9]+$/.test(accountId)) throw new PaymentConnectionError('PROVIDER_ACCOUNT_INVALID', 502);
    const account = await providerJson(`https://api.stripe.com/v1/accounts/${encodeURIComponent(accountId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${entry.clientSecret}`, Accept: 'application/json' },
    }, fetchImpl);
    if (clean(account.id) !== accountId || account.type !== 'standard') throw new PaymentConnectionError('PROVIDER_ACCOUNT_INVALID', 502);
    if (account.charges_enabled !== true || account.payouts_enabled !== true) throw new PaymentConnectionError('PROVIDER_CAPABILITIES_INVALID', 409);
    const caps = account.capabilities && typeof account.capabilities === 'object' ? account.capabilities : {};
    if ((caps.card_payments && caps.card_payments !== 'active') || (caps.transfers && caps.transfers !== 'active')) {
      throw new PaymentConnectionError('PROVIDER_CAPABILITIES_INVALID', 409);
    }
    return {
      provider,
      providerAccountId: accountId,
      environment,
      capabilities: accountCapabilities({
        charges_enabled: account.charges_enabled,
        payouts_enabled: account.payouts_enabled,
        details_submitted: account.details_submitted,
        capabilities: caps,
      }),
      accessToken: typeof token.access_token === 'string' && token.access_token ? token.access_token : null,
      refreshToken: typeof token.refresh_token === 'string' && token.refresh_token ? token.refresh_token : null,
      scope: token.scope,
    };
  }
  throw new PaymentConnectionError('UNKNOWN_PAYMENT_PROVIDER', 400);
}

function stateAad(stateHash, purpose) { return `payment-state:${stateHash}:${purpose}`; }
function connectionAad({ sedeId, provider, environment, accountId, purpose }) {
  return `payment-connection:${sedeId}:${provider}:${environment}:${accountId}:${purpose}`;
}

export function createPaymentConnectionStore({ pool } = {}) {
  if (!pool) throw new PaymentConnectionError('PAYMENT_CONNECTIONS_DATABASE_UNAVAILABLE', 503);

  async function createState({ stateHash, actorId, sedeId, provider, environment, verifier, now = new Date() }) {
    if (!/^[0-9a-f]{64}$/.test(String(stateHash || ''))) throw new PaymentConnectionError('STATE_INVALID', 400);
    if (!PAYMENT_PROVIDERS.includes(provider)) throw new PaymentConnectionError('UNKNOWN_PAYMENT_PROVIDER', 400);
    const createdAt = now instanceof Date ? now : new Date(now);
    const expiresAt = new Date(createdAt.getTime() + STATE_TTL_MS);
    // The verifier ciphertext is supplied by the route; never store the raw PKCE verifier.
    const enc = verifier?.enc;
    if (!enc) throw new PaymentConnectionError('STATE_INVALID', 400);
    const result = await pool.query(
      `INSERT INTO public.payment_connection_oauth_states
       (state_hash, actor_id, sede_id, provider, environment, status, pkce_verifier_enc, created_at, expires_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8,$7)
       RETURNING state_hash`,
      [stateHash, actorId, Number(sedeId), provider, environment, enc, createdAt, expiresAt],
    );
    return { stateHash: result.rows?.[0]?.state_hash || stateHash, expiresAt };
  }

  async function acceptCallback({ stateHash, provider, codeEnc, errorCode, now = new Date() }) {
    const status = errorCode ? 'error' : 'code_pending';
    const current = now instanceof Date ? now : new Date(now);
    const codeExpiresAt = new Date(current.getTime() + (provider === 'stripe' ? 5 * 60 * 1000 : CODE_TTL_MS));
    const result = await pool.query(
      `UPDATE public.payment_connection_oauth_states
       SET status=$3, code_enc=$4, code_expires_at=$5, error_code=$6, callback_at=$7, updated_at=$7
       WHERE state_hash=$1 AND provider=$2 AND status='pending' AND expires_at > $7
       RETURNING state_hash`,
      [stateHash, provider, status, codeEnc || null, errorCode ? null : codeExpiresAt, errorCode || null, current],
    );
    return result.rowCount === 1;
  }

  async function findConnection({ sedeId, provider, environment }) {
    const result = await pool.query(
      `SELECT provider, provider_account_id, status, capabilities, environment, token_expires_at, connected_at, last_validated_at
       FROM public.payment_connections
       WHERE sede_id=$1 AND provider=$2 AND environment=$3 AND status='connected'
       LIMIT 1`,
      [Number(sedeId), provider, environment],
    );
    return result.rows?.[0] || null;
  }

  async function findLatestCallbackState({ sedeId, provider, environment, actorId }) {
    const result = await pool.query(
      `SELECT status, error_code
       FROM public.payment_connection_oauth_states
       WHERE sede_id=$1 AND provider=$2 AND environment=$3 AND actor_id=$4
         AND status IN ('code_pending','exchanging','error','failed')
         AND expires_at > now()
         AND (status IN ('error','failed') OR code_expires_at > now())
       ORDER BY created_at DESC
       LIMIT 1`,
      [Number(sedeId), provider, environment, actorId],
    );
    return result.rows?.[0] || null;
  }

  async function pruneExpiredStates() {
    const result = await pool.query(
      `DELETE FROM public.payment_connection_oauth_states WHERE expires_at < now()`,
    );
    return Number(result.rowCount) || 0;
  }

  async function completeState({ stateHash, sedeId, provider, actorId, environment, config, exchange, now = new Date() }) {
    requireEncryptionKey(config);
    const client = await pool.connect();
    let attempted = false;
    let state = null;
    try {
      await client.query('begin');
      const selected = await client.query(
        `SELECT state_hash, actor_id, sede_id, provider, environment, status, pkce_verifier_enc,
                code_enc, code_expires_at, expires_at
         FROM public.payment_connection_oauth_states
         WHERE state_hash=$1
         FOR UPDATE`,
        [stateHash],
      );
      state = selected.rows?.[0] || null;
      if (!state) throw new PaymentConnectionError('STATE_UNAVAILABLE', 409);
      if (String(state.provider) !== provider || Number(state.sede_id) !== Number(sedeId) || state.actor_id !== actorId || state.environment !== environment) {
        throw new PaymentConnectionError('STATE_SCOPE_MISMATCH', 403);
      }
      const current = now instanceof Date ? now : new Date(now);
      if (state.status !== 'code_pending' || new Date(state.expires_at) <= current || !state.code_expires_at || new Date(state.code_expires_at) <= current || !state.code_enc) {
        throw new PaymentConnectionError('STATE_EXPIRED_OR_USED', 409);
      }
      await client.query(
        `UPDATE public.payment_connection_oauth_states SET status='exchanging', updated_at=$2 WHERE state_hash=$1`,
        [stateHash, current],
      );
      attempted = true;
      const code = decryptPaymentSecret(state.code_enc, { key: config.key, aad: stateAad(stateHash, 'code') });
      const verifier = decryptPaymentSecret(state.pkce_verifier_enc, { key: config.key, aad: stateAad(stateHash, 'pkce') });
      const exchanged = await exchange({ code, codeVerifier: verifier });
      if (!exchanged || typeof exchanged !== 'object' || exchanged.provider !== provider || !clean(exchanged.providerAccountId) || exchanged.environment !== environment) {
        throw new PaymentConnectionError('PROVIDER_ACCOUNT_INVALID', 502);
      }
      const accountId = clean(exchanged.providerAccountId);
      const tokenEnc = exchanged.accessToken
        ? encryptPaymentSecret(exchanged.accessToken, { key: config.key, aad: connectionAad({ sedeId, provider, environment, accountId, purpose: 'access' }) })
        : null;
      const refreshEnc = exchanged.refreshToken
        ? encryptPaymentSecret(exchanged.refreshToken, { key: config.key, aad: connectionAad({ sedeId, provider, environment, accountId, purpose: 'refresh' }) })
        : null;
      const expiresIn = Number(exchanged.expiresIn);
      const tokenExpiresAt = provider === 'mercadopago' && Number.isFinite(expiresIn) && expiresIn > 0
        ? new Date(current.getTime() + expiresIn * 1000)
        : null;
      await client.query(
        `INSERT INTO public.payment_connections
          (sede_id, provider, environment, provider_account_id, status, capabilities, token_enc, refresh_token_enc, scope, token_expires_at, connected_by, connected_at, last_validated_at, updated_at)
         VALUES ($1,$2,$3,$4,'connected',$5,$6,$7,$8,$9,$10,$11,$11,$11)
         ON CONFLICT (sede_id, provider, environment) DO UPDATE SET
           provider_account_id=EXCLUDED.provider_account_id, status='connected', capabilities=EXCLUDED.capabilities,
           token_enc=EXCLUDED.token_enc, refresh_token_enc=EXCLUDED.refresh_token_enc, scope=EXCLUDED.scope,
           token_expires_at=EXCLUDED.token_expires_at,
           connected_by=EXCLUDED.connected_by, connected_at=EXCLUDED.connected_at,
           last_validated_at=EXCLUDED.last_validated_at, updated_at=EXCLUDED.updated_at`,
        [Number(sedeId), provider, environment, accountId, JSON.stringify(exchanged.capabilities || {}), tokenEnc, refreshEnc, exchanged.scope || null, tokenExpiresAt, actorId, current],
      );
      await client.query(
        `UPDATE public.payment_connection_oauth_states
         SET status='consumed', consumed_at=$2, code_enc=NULL, pkce_verifier_enc=NULL, error_code=NULL, updated_at=$2
         WHERE state_hash=$1`,
        [stateHash, current],
      );
      await client.query('commit');
      return { status: 'connected', provider, providerAccountId: accountId, capabilities: exchanged.capabilities || {} };
    } catch (error) {
      try { await client.query('rollback'); } catch { /* ignore */ }
      if (attempted) {
        try {
          await client.query(
            `UPDATE public.payment_connection_oauth_states
             SET status='failed', error_code=$2, code_enc=NULL, pkce_verifier_enc=NULL, consumed_at=now(), updated_at=now()
             WHERE state_hash=$1 AND status IN ('code_pending','exchanging')`,
            [stateHash, safeProviderErrorCode(error, 'CONNECTION_FAILED')],
          );
        } catch { /* no raw provider error is ever persisted */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return { createState, acceptCallback, findConnection, findLatestCallbackState, pruneExpiredStates, completeState };
}

export { sha256, stateAad, connectionAad, CODE_TTL_MS, STATE_TTL_MS, safeCallbackError };
