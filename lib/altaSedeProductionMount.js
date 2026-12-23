import { backendRuntime } from './backendRuntime.js';
import { resolvePlayerSedeProductionGate } from './playerSedeProductionGate.js';
import { createQaGuardedPool } from './playerSedePortRuntime.js';
import { assertAltaSedeSchemaReady } from './altaSedeSchema.js';
import { createAltaSedePostgresRepository } from './altaSedePostgresRepository.js';
import { createAltaSedeHost } from './altaSedeHost.js';
import { strictSuperAdminRole } from './fipaDocumentLibrary.js';
import { registerAltaSedePublicRoutes } from '../routes/altaSedePublic.js';
import { registerSedeAltaEstadoRoute } from '../routes/sedeAltaEstado.js';

/**
 * Production alta-sede public composition. Gate OFF -> no route/pool/schema.
 * No admin/review/CRM routes are mounted here.
 */
export async function mountAltaSedeProductionPort(app, deps = {}) {
  const env = deps.env || process.env;
  const runtime = backendRuntime(env);
  const gate = resolvePlayerSedeProductionGate(env, runtime);
  if (!gate.enabled) return { mounted: false, reasons: gate.reasons, contract: gate.contract, environment: gate.environment };
  if (!deps.authUserFromBearer || !deps.supabaseAdmin || typeof deps.getAuthenticatedUser !== 'function' || typeof deps.fetchUserRoleRowForAuthUser !== 'function') {
    throw new TypeError('Explicit production alta host bindings required');
  }
  const pool = createQaGuardedPool(deps.pgPool, { runtime, env });
  // Fail closed before exposing routes if the exact additive schema/triggers are absent.
  await assertAltaSedeSchemaReady(pool);
  const repository = createAltaSedePostgresRepository({ pool });
  const resolveRole = async identity => await deps.fetchUserRoleRowForAuthUser(identity);
  const host = createAltaSedeHost({
    repository, authUserFromBearer: deps.authUserFromBearer, resolveRole,
    strictSuperAdminRole, supabaseAdmin: deps.supabaseAdmin,
  });
  registerAltaSedePublicRoutes({ app, authenticate: host.authenticate, service: host.service });
  registerSedeAltaEstadoRoute({ app, pool, authUserFromBearer: deps.authUserFromBearer, supabaseAdmin: deps.supabaseAdmin });
  return { mounted: true, modes: ['alta-sede-public'], contract: gate.contract, environment: gate.environment };
}
