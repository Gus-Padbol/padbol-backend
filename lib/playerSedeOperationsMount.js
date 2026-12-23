import { backendRuntime } from './backendRuntime.js';
import { resolvePlayerSedeProductionGate } from './playerSedeProductionGate.js';
import { composeOperationsBodyGate, composeOperationsRoutes } from './playerSedeOperationsCompose.js';

// Load route modules only after the gate is explicitly enabled. This keeps
// gate-OFF startup/import free of route dependencies and avoids any mount
// before the cover body parser / global parser ordering is correct.
async function loadPreParserRoutes() {
  const cover = await import('../routes/sedeCoverQa.js');
  return { createCoverBodyGate: cover.createSedeCoverBodyGate };
}
async function loadAllRoutes() {
  const [cover, manual, actionsLib, actionsRoute, scoreboard, tournament] = await Promise.all([
    import('../routes/sedeCoverQa.js'),
    import('../routes/clubReservaManualQa.js'),
    import('./clubReservaActionsQa.js'),
    import('../routes/clubReservaActionsQa.js'),
    import('../routes/reservaScoreboardConfig.js'),
    import('../routes/tournamentEditRevision.js'),
  ]);
  return {
    createCoverBodyGate: cover.createSedeCoverBodyGate,
    mountCover: cover.mountSedeCoverQa,
    mountManual: manual.mountClubReservaManualQa,
    createActionsStore: actionsLib.createQaClubReservaActionsStore,
    mountActions: actionsRoute.mountClubReservaActionsQaRoutes,
    mountScoreboard: scoreboard.mountReservaScoreboardConfigRoutes,
    mountTournament: tournament.mountTournamentEditRevision,
  };
}
function gateEnabled(env) {
  return resolvePlayerSedeProductionGate(env, backendRuntime(env)).enabled;
}
/** PRE-PARSER: call before express.json; installs only the cover body gate. */
export async function installPlayerSedeOperationsBodyGate(app, deps = {}) {
  const env = deps.env || process.env;
  const routes = deps.routes || (gateEnabled(env) ? await loadPreParserRoutes() : undefined);
  return composeOperationsBodyGate({ app, env, routes });
}
/** POST-PARSER: call after global parser/pgPool and before legacy same-POST routes. */
export async function mountPlayerSedeOperationsPort(app, deps = {}) {
  const env = deps.env || process.env;
  const routes = deps.routes || (gateEnabled(env) ? await loadAllRoutes() : undefined);
  return composeOperationsRoutes({ app, deps, routes });
}
