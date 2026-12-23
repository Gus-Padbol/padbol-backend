// Neutral production port for the TORNEOS/PLAYER module.
//
// The historical QA guard remains untouched. This adapter delegates to the
// shared Player/Sede production port (agent-2) for admission and verified
// PostgreSQL clients, while keeping the public contract neutral.
import {
  assertQaRuntime as assertPortRuntime,
  createQaGuardedPool,
} from '../playerSedePortRuntime.js';
import { PRODUCTION_IDENTITY } from '../playerSedeProductionGate.js';
import { portEnvironment as playerSedePortEnvironment } from '../playerSedePortRuntime.js';
import { wrapPortResponse } from '../playerSedePortDto.js';

export const TORNEOS_PLAYER_CONTRACT = 'player-sede-v2';
export const TORNEOS_PLAYER_PRODUCTION_IDENTITY = Object.freeze({
  projectRef: 'vpldffhsxhgnmitiikof',
  serviceId: 'srv-d7brh3ea2pns73equ2ug',
  apiOrigin: 'https://padbol-backend.onrender.com',
});
const VERIFIED_POOL = Symbol('torneos-player-verified-pool');

function disabled() {
  return Object.assign(new Error('TORNEOS_PLAYER_PRODUCTION_DISABLED'), {
    status: 503,
    code: 'TORNEOS_PLAYER_PRODUCTION_DISABLED',
  });
}
function identityError() {
  return Object.assign(new Error('TORNEOS_PLAYER_IDENTITY_MISMATCH'), {
    status: 503,
    code: 'TORNEOS_PLAYER_IDENTITY_MISMATCH',
  });
}
function databaseIdentityError() {
  return Object.assign(new Error('TORNEOS_PLAYER_DB_IDENTITY_MISMATCH'), {
    status: 503,
    code: 'TORNEOS_PLAYER_DB_IDENTITY_MISMATCH',
  });
}

function exactProductionGate(runtime, env) {
  if (!playerSedePortEnvironment(runtime, env) || playerSedePortEnvironment(runtime, env) !== 'production') return null;
  // The shared gate has already validated runtime/flag/commit/service/project/API.
  // Re-check immutable exact identities; never admit an arbitrary "non-QA" host.
  if (PRODUCTION_IDENTITY.project_ref !== TORNEOS_PLAYER_PRODUCTION_IDENTITY.projectRef
      || PRODUCTION_IDENTITY.service_id !== TORNEOS_PLAYER_PRODUCTION_IDENTITY.serviceId
      || PRODUCTION_IDENTITY.api_origin !== TORNEOS_PLAYER_PRODUCTION_IDENTITY.apiOrigin) {
    throw identityError();
  }
  const marker = assertPortRuntime(runtime, env);
  if (marker?.projectRef !== TORNEOS_PLAYER_PRODUCTION_IDENTITY.projectRef
      || marker?.serviceId !== TORNEOS_PLAYER_PRODUCTION_IDENTITY.serviceId) {
    throw identityError();
  }
  return marker;
}

export function torneosPlayerEnvironment(runtime, env = process.env) {
  const environment = playerSedePortEnvironment(runtime, env);
  if (environment === 'qa' || environment === 'production' || environment === 'legacy') return environment;
  return 'legacy';
}
export function torneosPlayerProductionEnabled(runtime, env = process.env) {
  return torneosPlayerEnvironment(runtime, env) !== 'legacy';
}
export function assertTorneosPlayerRuntime(runtime, env = process.env) {
  const environment = torneosPlayerEnvironment(runtime, env);
  if (environment === 'qa') {
    assertPortRuntime(runtime, env);
    return { contract: TORNEOS_PLAYER_CONTRACT, environment: 'qa' };
  }
  if (environment === 'production') {
    const marker = exactProductionGate(runtime, env);
    return {
      contract: TORNEOS_PLAYER_CONTRACT,
      environment: 'production',
      projectRef: marker.projectRef,
      serviceId: marker.serviceId,
      apiOrigin: TORNEOS_PLAYER_PRODUCTION_IDENTITY.apiOrigin,
    };
  }
  throw disabled();
}

// Validate any configured PostgreSQL URL against the exact production project
// before leasing. This complements, and never replaces, the per-client check.
export function validateProductionDatabaseEnv(env = process.env) {
  const raw = String(env.DATABASE_URL || '').trim();
  if (!raw) return true;
  let url;
  try { url = new URL(raw); } catch { throw databaseIdentityError(); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname !== '/postgres') throw databaseIdentityError();
  const direct = url.hostname === 'db.vpldffhsxhgnmitiikof.supabase.co' && decodeURIComponent(url.username) === 'postgres';
  const pooled = url.hostname.endsWith('.pooler.supabase.com') && decodeURIComponent(url.username) === 'postgres.vpldffhsxhgnmitiikof';
  if (!direct && !pooled) throw databaseIdentityError();
  return true;
}

// Return a guarded client pool. Production never returns the raw pool: the
// shared guard verifies host/user/database and read-only connection metadata
// before any business query; a QA client against production is rejected.
export function createTorneosPlayerPool(pool, { runtime, env = process.env } = {}) {
  const environment = torneosPlayerEnvironment(runtime, env);
  if (environment === 'legacy') throw disabled();
  if (environment === 'production') {
    validateProductionDatabaseEnv(env);
    exactProductionGate(runtime, env);
    assertTorneosPlayerRuntime(runtime, env);
  } else {
    assertTorneosPlayerRuntime(runtime, env);
  }
  if (pool?.[VERIFIED_POOL]) return pool;
  const guarded = createQaGuardedPool(pool, { runtime, env });
  if (environment === 'production' && guarded === pool) throw databaseIdentityError();
  if (!guarded || typeof guarded.connect !== 'function') throw databaseIdentityError();
  Object.defineProperty(guarded, VERIFIED_POOL, { value: true, enumerable: false });
  return guarded;
}

// Common wire envelope for this module (top-level and nested). Production uses
// player-sede-v2 and removes every historical qa_only marker; QA keeps its
// existing envelope (top-level qa_only:true and nested QA data).
export function wrapTorneosPlayerResponse(environment, body) {
  // Common Player/Sede wire envelope (agent-2 DTO) handles root and nested
  // markers, production qa_only removal, and QA/legacy compatibility.
  return wrapPortResponse(environment, body);
}

export function portContractMarker(runtime, env = process.env) {
  return { contract: TORNEOS_PLAYER_CONTRACT, environment: torneosPlayerEnvironment(runtime, env) };
}

// Exposed for focused offline contract tests; no database access is performed.
export function verifyProductionDatabaseClient(client) {
  const parameters = client?.connectionParameters;
  if (!parameters || parameters.database !== 'postgres') throw databaseIdentityError();
  const direct = parameters.host === 'db.vpldffhsxhgnmitiikof.supabase.co' && parameters.user === 'postgres';
  const pooled = typeof parameters.host === 'string' && parameters.host.endsWith('.pooler.supabase.com')
    && parameters.user === 'postgres.vpldffhsxhgnmitiikof';
  if (!direct && !pooled) throw databaseIdentityError();
  return true;
}
