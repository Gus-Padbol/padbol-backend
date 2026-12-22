import { backendRuntime } from './backendRuntime.js';
import { createQaGuardedPool } from './playerSedePortRuntime.js';
import { resolvePlayerSedeProductionGate } from './playerSedeProductionGate.js';
import { mountSedeMiSedeSettingsRoutes } from '../routes/sedeMiSedeSettings.js';
import { mountSedeMiSedeHorarioRoutes } from '../routes/sedeMiSedeHorario.js';
import { mountSedeInstructorRequestsQa } from '../routes/sedeInstructorRequestsQa.js';
import { playerSedePortContractMiddleware } from './playerSedePortContract.js';

/**
 * Production mount composition. Only explicitly enabled production identities
 * reach this path; legacy/QA mounts remain in their existing hosts.
 */
export function mountPlayerSedeProductionPort(app, deps = {}) {
  const env = deps.env || process.env;
  const gate = resolvePlayerSedeProductionGate(env, backendRuntime(env));
  if (!gate.enabled) return { mounted: false, reasons: gate.reasons, contract: gate.contract, environment: gate.environment };
  const runtime = backendRuntime(env);
  const productionPool = createQaGuardedPool(deps.pgPool, { runtime, env });
  app.use(playerSedePortContractMiddleware({ env, runtime }));
  mountSedeMiSedeSettingsRoutes(app, {
    supabaseAdmin: deps.supabaseAdmin,
    pgPool: productionPool,
    getAuthenticatedUser: deps.getAuthenticatedUser,
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
    qaCatalogAudience: deps.qaCatalogAudience,
    env,
  });
  mountSedeMiSedeHorarioRoutes(app, {
    supabaseAdmin: deps.supabaseAdmin,
    pgPool: productionPool,
    getAuthenticatedUser: deps.getAuthenticatedUser,
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
    legacySuperAdminEmails: deps.legacySuperAdminEmails || [],
  });
  mountSedeInstructorRequestsQa(app, {
    pool: productionPool,
    runtime,
    env,
    getAuthenticatedUser: deps.getAuthenticatedUser,
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
  });
  return { mounted: true, modes: ['mi-sede-settings', 'mi-sede-horario', 'mi-sede-instructor-requests'], contract: gate.contract, environment: gate.environment };
}
