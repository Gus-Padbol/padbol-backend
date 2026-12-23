import { backendRuntime } from './backendRuntime.js';
import { resolvePlayerSedeProductionGate } from './playerSedeProductionGate.js';
import { createQaGuardedPool, portEnvironment } from './playerSedePortRuntime.js';
import { playerSedePortContractMiddleware } from './playerSedePortContract.js';
import { portResponseMiddleware } from './playerSedePortDto.js';

const ID = '[1-9][0-9]*';
const OPERATION_PATHS = [
  new RegExp(`^/api/sedes/${ID}/fotos/portada-qa/?$`),
  new RegExp(`^/api/admin/sedes/${ID}/reservas-manuales-qa/?$`),
  new RegExp(`^/api/admin/sedes/${ID}/reservas-acciones-qa/${ID}/?$`),
  new RegExp(`^/api/reservas/${ID}/scoreboard-config/?$`),
  new RegExp(`^/api/reservas/${ID}/scoreboard-release-completed/?$`),
  new RegExp(`^/api/reservas/${ID}/scoreboard-release-prepared/?$`),
  new RegExp(`^/api/reservas/${ID}/scoreboard-open/?$`),
  new RegExp(`^/api/torneos/${ID}/edicion/?$`),
];
const COVER_PATH = new RegExp(`^/api/sedes/${ID}/fotos/?$`);
export function matchesOperationsRequest(req) {
  const path = String(req?.path || (req?.url || '').split('?')[0] || '');
  if (OPERATION_PATHS.some(rx => rx.test(path))) return true;
  // Shared legacy path: only cover-intent requests belong to the operations envelope.
  return String(req?.method || '').toUpperCase() === 'POST' && COVER_PATH.test(path) && req?.body?.portada_qa === true;
}
function gateFor(env) {
  const runtime = backendRuntime(env);
  return { runtime, gate: resolvePlayerSedeProductionGate(env, runtime) };
}
/**
 * PRE-PARSER phase: installs only the cover body gate. Call BEFORE express.json
 * and before the legacy same-POST route. No routes are mounted here.
 */
export function composeOperationsBodyGate({ app, env = process.env, routes } = {}) {
  const { runtime, gate } = gateFor(env);
  if (!gate.enabled) return { enabled: false, reasons: gate.reasons, contract: gate.contract, environment: gate.environment };
  if (typeof routes?.createCoverBodyGate !== 'function') throw new TypeError('cover body gate factory required');
  const coverBodyGate = routes.createCoverBodyGate({ runtime, env });
  app.use(coverBodyGate);
  return { enabled: true, coverBodyGate, contract: gate.contract, environment: gate.environment };
}
/**
 * POST-PARSER phase: all operations routes, using one verified production pool.
 * Call after express.json/pgPool and BEFORE legacy mountSedesProfileRoutes.
 */
export function composeOperationsRoutes({ app, deps = {}, routes } = {}) {
  const env = deps.env || process.env;
  const { runtime, gate } = gateFor(env);
  if (!gate.enabled) return { mounted: false, reasons: gate.reasons, contract: gate.contract, environment: gate.environment };
  if (!routes) throw new TypeError('route factories required');
  const productionPool = createQaGuardedPool(deps.pgPool, { runtime, env });
  const environment = portEnvironment(runtime, env);
  const contractMiddleware = playerSedePortContractMiddleware({ env, runtime });
  const dtoMiddleware = portResponseMiddleware(environment);
  app.use((req, res, next) => matchesOperationsRequest(req) ? contractMiddleware(req, res, next) : next());
  app.use((req, res, next) => matchesOperationsRequest(req) ? dtoMiddleware(req, res, next) : next());
  const common = { runtime, env, productionPool };
  const modes = [];
  const coverResult = routes.mountCover(app, {
    pool: productionPool, storage: deps.supabaseAdmin?.storage, runtime, env,
    getAuthenticatedUser: deps.getAuthenticatedUser, fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
  });
  if (coverResult) modes.push('cover');
  routes.mountManual(app, { pool: productionPool, db: deps.supabaseAdmin, runtime, env,
    getAuthenticatedUser: deps.getAuthenticatedUser, fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser });
  modes.push('manual-booking');
  const actionsStore = routes.createActionsStore({ pool: productionPool, runtime, env });
  if (actionsStore) {
    routes.mountActions(app, { store: actionsStore, getAuthenticatedUser: deps.getAuthenticatedUser });
    modes.push('reservation-actions');
  }
  routes.mountScoreboard({ app, getAuthenticatedUser: deps.getAuthenticatedUser, supabaseAdmin: deps.supabaseAdmin,
    resolveAdminRole: deps.resolveAdminRole, pool: productionPool, env });
  modes.push('scoreboard-config');
  if (deps.supabaseAdmin && deps.authorizeTournament && deps.canAccessTournament) {
    routes.mountTournament(app, { db: deps.supabaseAdmin, authorize: deps.authorizeTournament, canAccess: deps.canAccessTournament });
    modes.push('tournament-edit');
  }
  return { mounted: true, modes, contract: gate.contract, environment: gate.environment, common };
}
export { portEnvironment };
