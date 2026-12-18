import { createHash } from 'node:crypto';
import { requireAuthenticatedUser, requireSedeAdminForId, resolveAuthRoleForUser } from '../lib/authAccess.js';
import { createRateLimiter, clientIp } from '../lib/rateLimit.js';
import { readPaymentCapabilities } from '../lib/paymentConnectionLifecycle.js';
import {
  PAYMENT_PROVIDERS,
  PaymentConnectionError,
  buildPaymentAuthorizationUrl,
  createPaymentConnectionStore,
  encryptPaymentSecret,
  exchangePaymentProviderCode,
  newOAuthState,
  newPkcePair,
  paymentEnvironment,
  paymentUiRedirectUrl,
  providerAvailability,
  publicPaymentConnectionStatuses,
  readPaymentConnectionConfig,
  safeCallbackError,
  stateAad,
} from '../lib/paymentConnections.js';

const PROVIDER = /^[a-z0-9]+$/;
const STATE = /^[A-Za-z0-9_-]{20,200}$/;
const CODE = /^[^\u0000-\u001f\u007f]{1,4096}$/;
const SEDE = /^[1-9]\d*$/;

const errorForAvailability = availability => {
  if (availability.reason === 'feature_disabled') return new PaymentConnectionError('PAYMENT_CONNECTIONS_DISABLED', 403);
  if (availability.reason === 'qa_only') return new PaymentConnectionError('PAYMENT_CONNECTIONS_QA_ONLY', 403);
  if (availability.reason === 'not_allowed') return new PaymentConnectionError('PAYMENT_CONNECTIONS_NOT_ALLOWED', 503);
  return new PaymentConnectionError('PAYMENT_CONNECTIONS_NOT_CONFIGURED', 503);
};

const safeFailure = (res, error) => {
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 503;
  const code = /^[A-Z][A-Z0-9_]{2,63}$/.test(String(error?.code || '')) ? error.code : 'PAYMENT_CONNECTIONS_UNAVAILABLE';
  if (!res.headersSent) res.status(status).json({ error: code });
};

/**
 * OAuth starts and completes through separate authenticated steps. The public
 * callback only stores an encrypted authorization code; it never exchanges it
 * or links an account. This prevents callback-only login CSRF.
 */
export function mountPaymentConnectionsRoutes(app, {
  pool,
  env = process.env,
  runtime,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails = [],
  fetchImpl,
  now = () => new Date(),
  store: injectedStore,
} = {}) {
  let store = injectedStore || null;
  const getStore = () => {
    if (!store) store = createPaymentConnectionStore({ pool });
    return store;
  };
  const auth = (req, res, sedeId) => requireSedeAdminForId(req, res, sedeId, {
    getAuthenticatedUser,
    fetchUserRoleRowForAuthUser,
    legacySuperAdminEmails,
  });
  const fetchProvider = fetchImpl || ((...args) => fetch(...args));
  const unavailable = availability => errorForAvailability(availability);
  // Separate from the checkout payments limiter; 30 requests / 5 minutes per IP.
  const paymentConnectionsRateLimit = createRateLimiter({
    name: 'payment-connections',
    windowMs: 5 * 60 * 1000,
    max: 30,
    keyGenerator: req => clientIp(req),
    message: 'Demasiadas solicitudes de conexión de pagos. Esperá unos minutos e intentá de nuevo.',
  });

  app.get('/api/admin/sedes/:id/payment-connections', async (req, res) => {
    try {
      if (!SEDE.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) return res.status(400).json({ error: 'ID_INVALID' });
      const sedeId = Number(req.params.id);
      const actor = await auth(req, res, sedeId);
      if (!actor) return;
      const config = readPaymentConnectionConfig(env, runtime);
      const entries = {};
      const environment = paymentEnvironment(runtime);
      for (const provider of PAYMENT_PROVIDERS) {
        const availability = providerAvailability(config, provider, runtime);
        if (!availability.can_connect) continue;
        await getStore().pruneExpiredStates();
        const connection = await getStore().findConnection({ sedeId, provider, environment });
        const state = await getStore().findLatestCallbackState({ sedeId, provider, environment, actorId: actor.user.id });
        entries[provider] = { connection, state };
      }
      res.set('Cache-Control', 'private, no-store');
      return res.json({ providers: publicPaymentConnectionStatuses(config, runtime, entries) });
    } catch (error) {
      return safeFailure(res, error);
    }
  });

  app.get('/api/sedes/:id/payment-capabilities', async (req, res) => {
    try {
      if (!SEDE.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) return res.status(400).json({ error: 'ID_INVALID' });
      const actor = await requireAuthenticatedUser(req, res, getAuthenticatedUser);
      if (!actor) return;
      const role = await resolveAuthRoleForUser(actor, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails: [] });
      const result = await readPaymentCapabilities({
        pool,
        env,
        runtime,
        sedeId: Number(req.params.id),
        actor,
        audience: { user: actor, role },
        now: now(),
      });
      res.set('Cache-Control', 'private, no-store');
      return res.json(result);
    } catch (error) {
      return safeFailure(res, error);
    }
  });

  app.post('/api/admin/sedes/:id/payment-connections/:provider/connect', paymentConnectionsRateLimit, async (req, res) => {
    try {
      if (!SEDE.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) return res.status(400).json({ error: 'ID_INVALID' });
      const provider = String(req.params.provider || '').toLowerCase();
      if (!PROVIDER.test(provider) || !PAYMENT_PROVIDERS.includes(provider)) return res.status(400).json({ error: 'UNKNOWN_PAYMENT_PROVIDER' });
      const sedeId = Number(req.params.id);
      const actor = await auth(req, res, sedeId);
      if (!actor) return;
      if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) return res.status(400).json({ error: 'UNEXPECTED_BODY' });
      const config = readPaymentConnectionConfig(env, runtime);
      const availability = providerAvailability(config, provider, runtime);
      if (!availability.can_connect) {
        const error = unavailable(availability);
        if (availability.missing?.length) {
          res.set('Cache-Control', 'private, no-store');
          return res.status(error.status).json({ error: error.code, missing: availability.missing });
        }
        throw error;
      }
      if (!config.key) throw new PaymentConnectionError('PAYMENT_ENCRYPTION_UNAVAILABLE', 503);
      const environment = paymentEnvironment(runtime);
      const { state, hash } = newOAuthState();
      const pkce = newPkcePair();
      const verifier = { enc: encryptPaymentSecret(pkce.verifier, { key: config.key, aad: stateAad(hash, 'pkce') }) };
      await getStore().createState({
        stateHash: hash,
        actorId: actor.user.id,
        sedeId,
        provider,
        environment,
        verifier,
        now: now(),
      });
      const authorizationUrl = buildPaymentAuthorizationUrl({
        provider,
        config,
        state,
        pkceChallenge: pkce.challenge,
        environment,
      });
      res.set('Cache-Control', 'private, no-store');
      return res.json({ authorization_url: authorizationUrl });
    } catch (error) {
      return safeFailure(res, error);
    }
  });

  app.get('/api/payments/connections/:provider/callback', paymentConnectionsRateLimit, async (req, res) => {
    const provider = String(req.params.provider || '').toLowerCase();
    if (!PROVIDER.test(provider) || !PAYMENT_PROVIDERS.includes(provider)) return res.status(404).json({ error: 'UNKNOWN_PAYMENT_PROVIDER' });
    const rawState = String(req.query?.state || '');
    const state = STATE.test(rawState) ? rawState : '';
    const errorParam = req.query?.error;
    const codeParam = req.query?.code;
    const config = readPaymentConnectionConfig(env, runtime);
    const uiOrigin = config.uiOrigin || null;
    const fail = (error, stateValue = state) => {
      res.set('Cache-Control', 'no-store');
      if (!uiOrigin) return res.status(503).json({ error: 'PAYMENT_CONNECTIONS_NOT_CONFIGURED' });
      return res.redirect(302, paymentUiRedirectUrl({ provider, state: stateValue || undefined, error, uiOrigin }));
    };
    try {
      const availability = providerAvailability(config, provider, runtime);
      if (!availability.can_connect) return fail('provider_unavailable');
      if (!state) return fail('invalid_state', '');
      // The callback never uses a state-shaped value without hashing the received state.
      const stateHash = createHash('sha256').update(state).digest('hex');
      if (errorParam != null) {
        const safeError = safeCallbackError(errorParam);
        await getStore().acceptCallback({ stateHash, provider, codeEnc: null, errorCode: safeError, now: now() });
        return fail(safeError);
      }
      if (!codeParam || !CODE.test(String(codeParam)) || !config.key) return fail('invalid_code');
      const codeEnc = encryptPaymentSecret(String(codeParam), { key: config.key, aad: stateAad(stateHash, 'code') });
      const accepted = await getStore().acceptCallback({ stateHash, provider, codeEnc, errorCode: null, now: now() });
      if (!accepted) return fail('state_invalid_or_expired');
      return fail(null);
    } catch {
      return fail('state_store_unavailable');
    }
  });

  app.post('/api/admin/sedes/:id/payment-connections/:provider/complete', paymentConnectionsRateLimit, async (req, res) => {
    try {
      if (!SEDE.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) return res.status(400).json({ error: 'ID_INVALID' });
      const provider = String(req.params.provider || '').toLowerCase();
      if (!PROVIDER.test(provider) || !PAYMENT_PROVIDERS.includes(provider)) return res.status(400).json({ error: 'UNKNOWN_PAYMENT_PROVIDER' });
      const sedeId = Number(req.params.id);
      const actor = await auth(req, res, sedeId);
      if (!actor) return;
      if (!req.body || typeof req.body !== 'object' || Object.keys(req.body).some(key => key !== 'state')) return res.status(400).json({ error: 'STATE_REQUIRED' });
      const state = String(req.body.state || '');
      if (!STATE.test(state)) return res.status(400).json({ error: 'STATE_INVALID' });
      const config = readPaymentConnectionConfig(env, runtime);
      const availability = providerAvailability(config, provider, runtime);
      if (!availability.can_connect) throw unavailable(availability);
      const environment = paymentEnvironment(runtime);
      const stateHash = createHash('sha256').update(state).digest('hex');
      const result = await getStore().completeState({
        stateHash,
        sedeId,
        provider,
        actorId: actor.user.id,
        environment,
        config,
        exchange: ({ code, codeVerifier }) => exchangePaymentProviderCode({
          provider,
          code,
          codeVerifier,
          config,
          environment,
          fetchImpl: fetchProvider,
        }),
        now: now(),
      });
      res.set('Cache-Control', 'private, no-store');
      return res.json({ status: result.status, provider });
    } catch (error) {
      return safeFailure(res, error);
    }
  });
}
