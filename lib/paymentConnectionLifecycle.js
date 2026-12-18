import {
  PAYMENT_PROVIDERS,
  PaymentConnectionError,
  connectionAad,
  connectionHasValidatedCapabilities,
  decryptPaymentSecret,
  encryptPaymentSecret,
  paymentEnvironment,
  providerAvailability,
  readPaymentConnectionConfig,
} from './paymentConnections.js';
import { canBookSedeAlta, isSedeAltaPubliclyVisible } from './sedeAltaLifecycle.js';
import { canReadQaCatalogRow } from './qaCatalogVisibility.js';
import { manualPaymentVenue, normalizeManualPayments } from './miSedeManualPayments.js';

const REFRESH_SKEW_MS = 60 * 1000;
const PROVIDER_TIMEOUT_MS = 10000;
const LEGACY_MANUAL_METHODS = new Set(['manual', 'presencial', 'efectivo', 'pago_en_sede', 'pago en sede', 'transferencia', 'debito', 'credito']);
const CONFIRMATION_WEBHOOK_SECRET = Object.freeze({
  mercadopago: 'MERCADOPAGO_WEBHOOK_SECRET',
  stripe: 'STRIPE_CONNECT_WEBHOOK_SECRET',
});
const clean = value => String(value ?? '').trim();
const dateOrNow = value => value instanceof Date ? value : new Date(value);

function fail(code, status = 503) {
  throw new PaymentConnectionError(code, status);
}

function manualMethodAvailable(method) {
  return String(method || '').toLowerCase().split(',').map(value => value.trim()).some(value => LEGACY_MANUAL_METHODS.has(value));
}

/** Read only the real venue settings; never mutate metodo_pago or cobros_en_sede. */
export function manualAvailableFromVenue(row) {
  if (!row) return false;
  if (row.config != null) {
    try {
      const config = normalizeManualPayments(row.config);
      return config.activo === true && config.medios.length > 0;
    } catch { return false; }
  }
  return manualMethodAvailable(row.metodo_pago);
}

/** Signed deauthorization/invalid_grant helper. No provider HTTP call is made. */
export async function revokePaymentConnection(pool, { provider, accountId, environment, reason = 'REVOKED', now = new Date() } = {}) {
  if (!PAYMENT_PROVIDERS.includes(provider)) fail('UNKNOWN_PAYMENT_PROVIDER', 400);
  const account = clean(accountId);
  if (!account || account.length > 255) fail('PAYMENT_ACCOUNT_INVALID', 400);
  if (!['test', 'live'].includes(environment)) fail('PAYMENT_ENVIRONMENT_INVALID', 400);
  if (!pool) fail('PAYMENT_CONNECTIONS_DATABASE_UNAVAILABLE', 503);
  const safeReason = /^[A-Za-z0-9_]{3,64}$/.test(String(reason || '')) ? String(reason) : 'REVOKED';
  const at = dateOrNow(now);
  const result = await pool.query(
    `UPDATE public.payment_connections
     SET status='revoked', revoked_at=COALESCE(revoked_at,$4), token_enc=NULL, refresh_token_enc=NULL,
         token_expires_at=NULL, capabilities='{}'::jsonb, last_error_code=$5, updated_at=$4
     WHERE provider=$1 AND provider_account_id=$2 AND environment=$3
     RETURNING sede_id`,
    [provider, account, environment, at, safeReason],
  );
  const sedeIds = (result.rows || []).map(row => Number(row.sede_id)).filter(Number.isSafeInteger);
  return { revoked: (result.rowCount || 0) > 0, sedeIds };
}

function providerJson(url, options, fetchImpl) {
  return (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, { ...options, signal: controller.signal, redirect: 'error' });
      const text = await response.text().catch(() => '');
      let data = null;
      if (text) {
        try { data = JSON.parse(text); } catch { data = null; }
      }
      if (!response.ok) {
        if (data && data.error === 'invalid_grant') fail('PROVIDER_INVALID_GRANT', 401);
        fail('PROVIDER_REFRESH_FAILED', 502);
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) fail('PROVIDER_RESPONSE_INVALID', 502);
      return data;
    } catch (error) {
      if (error instanceof PaymentConnectionError) throw error;
      if (error?.name === 'AbortError') fail('PROVIDER_TIMEOUT', 504);
      fail('PROVIDER_UNAVAILABLE', 502);
    } finally {
      clearTimeout(timer);
    }
  })();
}

async function refreshMercadoPagoToken({ config, environment, refreshToken, fetchImpl }) {
  const entry = config?.providers?.mercadopago;
  if (!entry || entry.missing.length || !entry.clientId || !entry.clientSecret) fail('PAYMENT_CONNECTION_NOT_CONFIGURED', 503);
  if (!clean(refreshToken)) fail('PAYMENT_REFRESH_TOKEN_UNAVAILABLE', 409);
  const token = await providerJson('https://api.mercadopago.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: entry.clientId,
      client_secret: entry.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      ...(environment === 'test' ? { test_token: true } : {}),
    }),
  }, fetchImpl);
  if (typeof token.live_mode !== 'boolean' || token.live_mode !== (environment === 'live')) fail('PROVIDER_MODE_MISMATCH', 409);
  if (typeof token.access_token !== 'string' || !token.access_token.trim()) fail('PROVIDER_TOKEN_INVALID', 502);
  if (typeof token.refresh_token !== 'string' || !token.refresh_token.trim()) fail('PROVIDER_REFRESH_TOKEN_MISSING', 502);
  if (typeof token.refresh_token === 'string' && token.refresh_token === refreshToken) {
    // Rotation is required by the lifecycle contract.
    fail('PROVIDER_REFRESH_NOT_ROTATED', 502);
  }
  const expiresIn = Number(token.expires_in);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isInteger(expiresIn)) fail('PROVIDER_TOKEN_EXPIRY_INVALID', 502);
  const me = await providerJson('https://api.mercadopago.com/users/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
  }, fetchImpl);
  const accountId = clean(me.id);
  if (!accountId) fail('PROVIDER_ACCOUNT_INVALID', 502);
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresIn,
    accountId,
    capabilities: { site_id: clean(me.site_id) || null, country_id: clean(me.country_id) || null },
  };
}

/**
 * Serialized Mercado Pago refresh scoped to one exact venue. The caller must
 * provide sedeId because the same provider account can be linked to several
 * venues with different AAD. A second caller waiting on FOR UPDATE sees the
 * rotated expiry and returns cached metadata without touching the provider.
 * Timeout/transport failures roll back (retryable); invalid_grant revokes.
 */
export async function refreshPaymentConnection(pool, {
  provider = 'mercadopago',
  sedeId,
  accountId,
  environment,
  config,
  runtime,
  env = process.env,
  fetchImpl = (...args) => fetch(...args),
  now = () => new Date(),
} = {}) {
  if (provider !== 'mercadopago') fail('PAYMENT_REFRESH_PROVIDER_UNSUPPORTED', 400);
  const requestedSedeId = Number(sedeId);
  if (!Number.isSafeInteger(requestedSedeId) || requestedSedeId <= 0) fail('PAYMENT_SEDE_ID_REQUIRED', 400);
  const account = clean(accountId);
  if (!account || account.length > 255) fail('PAYMENT_ACCOUNT_INVALID', 400);
  if (!['test', 'live'].includes(environment)) fail('PAYMENT_ENVIRONMENT_INVALID', 400);
  if (!pool) fail('PAYMENT_CONNECTIONS_DATABASE_UNAVAILABLE', 503);
  const resolvedConfig = config || readPaymentConnectionConfig(env, runtime);
  const availability = providerAvailability(resolvedConfig, provider, runtime);
  if (!availability.can_connect) {
    const code = availability.reason === 'not_allowed' ? 'PAYMENT_CONNECTIONS_NOT_ALLOWED'
      : availability.reason === 'qa_only' ? 'PAYMENT_CONNECTIONS_QA_ONLY'
        : availability.reason === 'feature_disabled' ? 'PAYMENT_CONNECTIONS_DISABLED'
          : 'PAYMENT_CONNECTIONS_NOT_CONFIGURED';
    fail(code, 503);
  }
  if (!resolvedConfig.key) fail('PAYMENT_ENCRYPTION_UNAVAILABLE', 503);
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query('begin');
    const selected = await client.query(
      `SELECT id, sede_id, provider, environment, provider_account_id, status, capabilities, token_enc,
              refresh_token_enc, token_expires_at
       FROM public.payment_connections
       WHERE provider=$1 AND provider_account_id=$2 AND environment=$3 AND sede_id=$4
       FOR UPDATE`,
      [provider, account, environment, requestedSedeId],
    );
    const row = selected.rows?.[0];
    if (!row) fail('PAYMENT_CONNECTION_NOT_FOUND', 404);
    if (clean(row.status) !== 'connected') fail('PAYMENT_CONNECTION_NOT_CONNECTED', 409);
    const scopedSedeId = Number(row.sede_id);
    if (scopedSedeId !== requestedSedeId) fail('PAYMENT_SEDE_SCOPE_MISMATCH', 409);
    if (!connectionHasValidatedCapabilities({ ...row, provider })) fail('PAYMENT_CONNECTION_CAPABILITIES_INVALID', 409);
    const nowDate = dateOrNow(now());
    const expiresAt = row.token_expires_at ? new Date(row.token_expires_at) : null;
    const stillFresh = Boolean(row.token_enc && expiresAt && Number.isFinite(expiresAt.getTime())
      && expiresAt.getTime() > nowDate.getTime() + REFRESH_SKEW_MS);
    if (stillFresh) {
      await client.query('commit');
      committed = true;
      return { refreshed: false, expiresAt: expiresAt.toISOString(), provider, environment, sedeId: scopedSedeId };
    }
    if (!row.refresh_token_enc) fail('PAYMENT_REFRESH_TOKEN_UNAVAILABLE', 409);
    const refreshToken = decryptPaymentSecret(row.refresh_token_enc, {
      key: resolvedConfig.key,
      aad: connectionAad({ sedeId: scopedSedeId, provider, environment, accountId: account, purpose: 'refresh' }),
    });
    let refreshed;
    try {
      refreshed = await refreshMercadoPagoToken({ config: resolvedConfig, environment, refreshToken, fetchImpl });
    } catch (error) {
      if (error?.code === 'PROVIDER_INVALID_GRANT') {
        await client.query(
          `UPDATE public.payment_connections
           SET status='revoked', revoked_at=COALESCE(revoked_at,$2), token_enc=NULL, refresh_token_enc=NULL,
               token_expires_at=NULL, capabilities='{}'::jsonb, last_error_code='INVALID_GRANT', updated_at=$2
           WHERE id=$1 AND status='connected'`,
          [row.id, nowDate],
        );
        await client.query('commit');
        committed = true;
        throw error;
      }
      throw error;
    }
    if (refreshed.accountId !== account) fail('PROVIDER_ACCOUNT_INVALID', 409);
    if (!refreshed.capabilities.site_id) {
      await client.query(
        `UPDATE public.payment_connections
         SET capabilities='{}'::jsonb, last_error_code='CAPABILITIES_INVALID', updated_at=$2
         WHERE id=$1`,
        [row.id, nowDate],
      );
      await client.query('commit');
      committed = true;
      fail('PROVIDER_CAPABILITIES_INVALID', 409);
    }
    const nextExpiry = new Date(nowDate.getTime() + refreshed.expiresIn * 1000);
    const accessEnc = encryptPaymentSecret(refreshed.accessToken, {
      key: resolvedConfig.key,
      aad: connectionAad({ sedeId: scopedSedeId, provider, environment, accountId: account, purpose: 'access' }),
    });
    const refreshEnc = encryptPaymentSecret(refreshed.refreshToken, {
      key: resolvedConfig.key,
      aad: connectionAad({ sedeId: scopedSedeId, provider, environment, accountId: account, purpose: 'refresh' }),
    });
    await client.query(
      `UPDATE public.payment_connections
       SET token_enc=$2, refresh_token_enc=$3, token_expires_at=$4, refresh_rotated_at=$5,
           capabilities=$6::jsonb, status='connected', last_error_code=NULL,
           last_validated_at=$5, updated_at=$5
       WHERE id=$1`,
      [row.id, accessEnc, refreshEnc, nextExpiry, nowDate, JSON.stringify(refreshed.capabilities)],
    );
    await client.query('commit');
    committed = true;
    return { refreshed: true, expiresAt: nextExpiry.toISOString(), provider, environment, sedeId: scopedSedeId };
  } catch (error) {
    if (!committed) {
      try { await client.query('rollback'); } catch { /* ignore */ }
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Player-facing availability for an explicit SKU selection. It performs no
 * provider HTTP call and returns no account ID, token, capability detail or
 * raw provider reason. Manual payment availability is read from real settings.
 */
export async function readPaymentCapabilities({ pool, env = process.env, runtime, sedeId, actor, now = new Date() } = {}) {
  if (!pool) fail('PAYMENT_CONNECTIONS_DATABASE_UNAVAILABLE', 503);
  const current = dateOrNow(now);
  const venueResult = await pool.query(
    `SELECT id, alta_estado, provisoria_hasta, tipo_sede, licencia_activa, es_prueba
     FROM public.sedes WHERE id=$1`,
    [Number(sedeId)],
  );
  const venue = venueResult.rows?.[0];
  const visible = venue
    && isSedeAltaPubliclyVisible(venue, { now: current })
    && canBookSedeAlta(venue, { now: current })
    && String(venue.tipo_sede || '') === 'reservable'
    && canReadQaCatalogRow(venue, { user: actor }, { env, now: current });
  if (!visible) fail('VENUE_NOT_AVAILABLE', 404);
  let manual_available = false;
  try { manual_available = manualAvailableFromVenue(await manualPaymentVenue(pool, Number(sedeId))); } catch { manual_available = false; }
  const config = readPaymentConnectionConfig(env, runtime);
  const environment = paymentEnvironment(runtime);
  const providers = [];
  for (const provider of PAYMENT_PROVIDERS) {
    const availability = providerAvailability(config, provider, runtime);
    if (!availability.can_connect) {
      providers.push({ provider, available: false, reason: availability.reason || availability.status || 'not_configured' });
      continue;
    }
    if (!clean(env[CONFIRMATION_WEBHOOK_SECRET[provider]])) {
      providers.push({ provider, available: false, reason: 'confirmation_unavailable' });
      continue;
    }
    let row = null;
    try {
      const result = await pool.query(
        `SELECT provider, provider_account_id, status, capabilities, token_enc, token_expires_at
         FROM public.payment_connections
         WHERE sede_id=$1 AND provider=$2 AND environment=$3
         LIMIT 1`,
        [Number(sedeId), provider, environment],
      );
      row = result.rows?.[0] || null;
    } catch {
      providers.push({ provider, available: false, reason: 'unavailable' });
      continue;
    }
    if (!row) { providers.push({ provider, available: false, reason: 'not_connected' }); continue; }
    if (clean(row.status) === 'revoked') { providers.push({ provider, available: false, reason: 'revoked' }); continue; }
    if (clean(row.status) !== 'connected') { providers.push({ provider, available: false, reason: 'not_connected' }); continue; }
    if (!connectionHasValidatedCapabilities(row)) { providers.push({ provider, available: false, reason: 'capabilities_invalid' }); continue; }
    if (provider === 'mercadopago') {
      if (!clean(row.token_enc)) { providers.push({ provider, available: false, reason: 'token_unavailable' }); continue; }
      const expiry = row.token_expires_at ? new Date(row.token_expires_at) : null;
      if (!expiry || !Number.isFinite(expiry.getTime()) || expiry.getTime() <= current.getTime()) {
        providers.push({ provider, available: false, reason: 'token_expired' });
        continue;
      }
      try {
        const token = decryptPaymentSecret(row.token_enc, {
          key: config.key,
          aad: connectionAad({ sedeId: Number(sedeId), provider, environment, accountId: clean(row.provider_account_id), purpose: 'access' }),
        });
        if (!clean(token)) throw new Error('empty');
      } catch {
        providers.push({ provider, available: false, reason: 'token_invalid' });
        continue;
      }
    }
    providers.push({ provider, available: true, reason: null });
  }
  return { manual_available, providers };
}

export { REFRESH_SKEW_MS };
