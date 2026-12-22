import { backendRuntime } from './backendRuntime.js';

/**
 * Explicit production admission for the Player/Sede port.
 *
 * This is deliberately NOT a QA guard and does not enable QA tables, QA
 * origins, staging credentials or QA-only routes. It requires a production
 * runtime plus an explicit flag and deployment-verified origins. The ACLs of
 * every ported function remain in their existing modules (JWT actor, current
 * DB role/venue scope, licence/lifecycle checks, revision/CAS and audit).
 */
export const PLAYER_SEDE_PRODUCTION_ENV = Object.freeze({
  FLAG: 'PLAYER_SEDE_PRODUCTION_ENABLED',
  UI_ORIGINS: 'PLAYER_SEDE_PRODUCTION_UI_ORIGINS',
});

// REAL production identities fixed by ROOT 163/165. Do not infer production
// merely because an identity is "not QA".
export const PRODUCTION_IDENTITY = Object.freeze({
  project_ref: 'vpldffhsxhgnmitiikof',
  service_id: 'srv-d7brh3ea2pns73equ2ug',
  api_origin: 'https://padbol-backend.onrender.com',
  api_host: 'padbol-backend.onrender.com',
});

// Exact approved production UI origins only. Legacy/extra domains are rejected.
export const PRODUCTION_UI_ORIGINS = Object.freeze([
  'https://padbolmatch.com',
  'https://www.padbolmatch.com',
  'https://padbol-match-9abn.vercel.app',
]);

const clean = value => String(value ?? '').trim();
const COMMIT = /^[a-f0-9]{40}$/;

function origin(value) {
  const raw = clean(value);
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return url.origin;
}
function configuredUiOrigins(value) {
  const raw = clean(value);
  if (!raw) return [...PRODUCTION_UI_ORIGINS];
  const result = [];
  for (const item of raw.split(',')) {
    const parsed = origin(item);
    if (!parsed || !PRODUCTION_UI_ORIGINS.includes(parsed)) return [];
    if (!result.includes(parsed)) result.push(parsed);
  }
  return result;
}

export function resolvePlayerSedeProductionGate(env = process.env, runtime = backendRuntime(env)) {
  const reasons = [];
  if (clean(env[PLAYER_SEDE_PRODUCTION_ENV.FLAG]).toLowerCase() !== 'true') reasons.push('flag_off');
  if (!runtime || runtime.mode !== 'production' || runtime.staging !== false) reasons.push('runtime_not_production');
  if (!COMMIT.test(clean(env.RENDER_GIT_COMMIT))) reasons.push('commit_provenance_missing');
  if (clean(env.BACKEND_RUNTIME_MODE).toLowerCase() !== 'production') reasons.push('production_mode_missing');

  const projectRef = clean(env.PRODUCTION_SUPABASE_PROJECT_REF || env.SUPABASE_PROJECT_REF || '');
  // SUPABASE_URL is the authoritative deployed project URL. Constants below
  // are the exact production identities; env may only confirm, never widen.
  const urlProject = (() => {
    try {
      const parsed = origin(env.SUPABASE_URL);
      if (!parsed) return '';
      const url = new URL(parsed);
      if (url.origin !== `https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`) return '';
      return url.hostname.slice(0, -'.supabase.co'.length);
    } catch { return ''; }
  })();
  if (urlProject !== PRODUCTION_IDENTITY.project_ref || (projectRef && projectRef !== PRODUCTION_IDENTITY.project_ref)) reasons.push('production_project_identity_mismatch');

  if (clean(env.RENDER_SERVICE_ID) !== PRODUCTION_IDENTITY.service_id) reasons.push('production_service_identity_mismatch');
  if (origin(env.RENDER_EXTERNAL_URL) !== PRODUCTION_IDENTITY.api_origin) reasons.push('production_api_identity_mismatch');

  const allowedUi = configuredUiOrigins(env[PLAYER_SEDE_PRODUCTION_ENV.UI_ORIGINS]);
  if (!allowedUi.length) reasons.push('production_ui_origins_invalid');

  const unique = [...new Set(reasons)];
  return {
    enabled: unique.length === 0,
    reasons: unique,
    runtime: runtime?.mode || 'unknown',
    projectRef: PRODUCTION_IDENTITY.project_ref,
    serviceId: PRODUCTION_IDENTITY.service_id,
    apiOrigin: PRODUCTION_IDENTITY.api_origin,
    uiOrigins: allowedUi,
    contract: 'player-sede-v2',
    environment: 'production',
  };
}

export function playerSedeProductionEnabled(env = process.env, runtime = backendRuntime(env)) {
  return resolvePlayerSedeProductionGate(env, runtime).enabled;
}

export function playerSedeProductionGuard({ env = process.env, runtime = backendRuntime(env), expose = false } = {}) {
  const gate = resolvePlayerSedeProductionGate(env, runtime);
  return (_req, res, next) => {
    if (gate.enabled) return next();
    if (expose) return res.status(503).json({ code: 'PLAYER_SEDE_PRODUCTION_DISABLED' });
    return res.status(404).json({ code: 'NOT_FOUND' });
  };
}

export function assertPlayerSedeProduction(env = process.env, runtime = backendRuntime(env)) {
  const gate = resolvePlayerSedeProductionGate(env, runtime);
  if (!gate.enabled) {
    throw Object.assign(new Error('PLAYER_SEDE_PRODUCTION_DISABLED'), {
      status: 503,
      code: 'PLAYER_SEDE_PRODUCTION_DISABLED',
      reasons: gate.reasons,
    });
  }
  return gate;
}
