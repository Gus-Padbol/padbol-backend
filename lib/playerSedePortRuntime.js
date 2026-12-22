// Neutral contract/environment adapter for historically named QA modules.
//
// IMPORTANT: the original ./sedeQaRuntimeGuard.js is NOT modified. QA keeps
// its strict project/service/URL/DB assertions. This shim only lets an
// explicitly validated production deployment run the same historical contract
// names (including `Qa` module/table identifiers) without pretending to be QA.
import {
  qaGuardRequired as originalQaGuardRequired,
  assertQaRuntime as originalAssertQaRuntime,
  createQaGuardedPool as originalCreateQaGuardedPool,
  QA_PROJECT, QA_SERVICE, QA_URL,
} from './sedeQaRuntimeGuard.js';
import { backendRuntime } from './backendRuntime.js';
import { resolvePlayerSedeProductionGate, PRODUCTION_IDENTITY } from './playerSedeProductionGate.js';

export { QA_PROJECT, QA_SERVICE, QA_URL };
export const PORT_CONTRACT = 'player-sede-v2';

export function portRuntime(runtime, env) {
  return runtime || backendRuntime(env);
}
export function productionPortGate(runtime, env = process.env) {
  const gate = resolvePlayerSedeProductionGate(env, portRuntime(runtime, env));
  return gate.enabled ? gate : null;
}
export function qaGuardRequired(runtime, env = process.env) {
  return originalQaGuardRequired(portRuntime(runtime, env), env) || Boolean(productionPortGate(runtime, env));
}
export function assertQaRuntime(runtime, env = process.env) {
  const rt = portRuntime(runtime, env);
  if (originalQaGuardRequired(rt, env)) return originalAssertQaRuntime(rt, env);
  const gate = productionPortGate(rt, env);
  if (gate) return { contract: PORT_CONTRACT, environment: 'production', projectRef: gate.projectRef, serviceId: gate.serviceId };
  throw Object.assign(new Error('PLAYER_SEDE_PRODUCTION_DISABLED'), {
    status: 503, code: 'PLAYER_SEDE_PRODUCTION_DISABLED',
  });
}
const dbIdentityError = () => Object.assign(new Error('PLAYER_SEDE_DB_IDENTITY_INVALID'), {
  status: 503, code: 'PLAYER_SEDE_DB_IDENTITY_INVALID',
});
const verifiedProductionPools = new WeakSet();
const dbRollbackError = () => Object.assign(new Error('PLAYER_SEDE_DB_ROLLBACK_FAILED'), {
  status: 503, code: 'PLAYER_SEDE_DB_ROLLBACK_FAILED', destroyClient: true,
});
// Production PG guard: SUPABASE_URL and DATABASE_URL are independent, so a
// production gate never justifies trusting an arbitrary leased client. The
// actual client connectionParameters must identify the exact production
// project (direct or Supabase pooler) and its database, then a READ ONLY
// transaction verifies database/role/read-only metadata before any business
// query runs. No host, user or credential is placed in the error/log.
export function assertProductionSqlConnection(client) {
  const parameters = client?.connectionParameters;
  if (!parameters || parameters.database !== 'postgres') throw dbIdentityError();
  const direct = parameters.host === `db.${PRODUCTION_IDENTITY.project_ref}.supabase.co` && parameters.user === 'postgres';
  const pooled = typeof parameters.host === 'string' && parameters.host.endsWith('.pooler.supabase.com') && parameters.user === `postgres.${PRODUCTION_IDENTITY.project_ref}`;
  if (!direct && !pooled) throw dbIdentityError();
}
async function verifyProductionSqlClient(client) {
  assertProductionSqlConnection(client);
  let began = false;
  try {
    await client.query('BEGIN READ ONLY');
    began = true;
    const { rows } = await client.query("select current_database() as database_name,current_user as sql_role,current_setting('transaction_read_only') as readonly");
    const row = rows?.[0];
    if (row?.database_name !== 'postgres' || row?.sql_role !== 'postgres' || row?.readonly !== 'on') throw dbIdentityError();
    await client.query('ROLLBACK');
    began = false;
    return client;
  } catch (error) {
    if (began) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // A failed rollback means this connection is unsafe to return/reuse.
        // The caller destroys it; no business query may run on it.
        throw dbRollbackError();
      }
    }
    throw error;
  }
}
export function createQaGuardedPool(pool, { runtime, env = process.env } = {}) {
  const rt = portRuntime(runtime, env);
  if (originalQaGuardRequired(rt, env)) return originalCreateQaGuardedPool(pool, { runtime: rt, env });
  if (!productionPortGate(rt, env)) {
    const fail = () => { throw Object.assign(new Error('PLAYER_SEDE_PRODUCTION_DISABLED'), { status: 503, code: 'PLAYER_SEDE_PRODUCTION_DISABLED' }); };
    return { connect: fail, query: fail };
  }
  if (verifiedProductionPools.has(pool)) return pool;
  if (!pool || typeof pool.connect !== 'function') {
    const fail = () => { throw Object.assign(new Error('PLAYER_SEDE_DB_UNAVAILABLE'), { status: 503, code: 'PLAYER_SEDE_DB_UNAVAILABLE' }); };
    return { connect: fail, query: fail };
  }
  async function acquireVerified() {
    let client;
    try {
      client = await pool.connect();
      await verifyProductionSqlClient(client);
      return client;
    } catch (error) {
      const unsafe = error?.code === 'PLAYER_SEDE_DB_ROLLBACK_FAILED' || error?.destroyClient === true;
      try {
        if (unsafe && typeof client?.destroy === 'function') client.destroy();
      } catch { /* Preserve verification failure. */ }
      try { client?.release?.(true); } catch { /* Preserve verification failure. */ }
      throw error;
    }
  }
  const wrapper = {
    async connect() { return acquireVerified(); },
    async query(...args) {
      const client = await acquireVerified();
      try { return await client.query(...args); }
      finally { client.release(); }
    },
  };
  verifiedProductionPools.add(wrapper);
  return wrapper;
}
export function portEnvironment(runtime, env = process.env) {
  const rt = portRuntime(runtime, env);
  if (originalQaGuardRequired(rt, env)) {
    try { originalAssertQaRuntime(rt, env); return 'qa'; } catch { return 'legacy'; }
  }
  return productionPortGate(rt, env) ? 'production' : 'legacy';
}
export function portContractMarker(runtime, env = process.env) {
  const environment = portEnvironment(runtime, env);
  return { contract: PORT_CONTRACT, environment };
}
