import {TORNEOS_PLAYER_CONTRACT, assertTorneosPlayerRuntime, createTorneosPlayerPool, torneosPlayerEnvironment} from '../lib/torneos/torneosPlayerProductionPort.js';
import {mountTorneoPlantillasRoutes} from './torneoPlantillas.js';
import {mountQaTournamentCalendarRoutes} from './qaTournamentCalendar.js';
import {mountQaInscriptionCreateRoutes} from './qaInscriptionCreate.js';
import {mountQaTeamJoinRoutes} from './qaTeamJoin.js';
import {mountTournamentPromotionQa} from './tournamentPromotionQa.js';
import {mountTournamentOpeningSubscriptionQa} from './tournamentOpeningSubscriptionQa.js';
import {createQaTournamentCalendarStore} from '../lib/torneos/qaTournamentCalendar.js';

/**
 * Additive composition for the continuation slice (templates, calendar,
 * windows/inscription, FIPA gates, promotion/opening). All PG stores receive
 * the verified pool; legacy routes and server.js are untouched. Mount only
 * when the shared production/QA port gate admits this environment.
 */
export function mountTorneosPlayerContinuationRoutes(app, deps = {}) {
  const runtime = deps.runtime;
  const env = deps.env || process.env;
  const environment = torneosPlayerEnvironment(runtime, env);
  if (environment === 'legacy') {
    return {contract: TORNEOS_PLAYER_CONTRACT, mounted: [], legacyPreserved: true, disabled: true};
  }
  assertTorneosPlayerRuntime(runtime, env);
  const portPool = createTorneosPlayerPool(deps.pool, {runtime, env});
  const mounted = [];
  const auth = deps.getAuthenticatedUser;
  const visible = deps.assertTournamentVisible;
  const writable = deps.assertTournamentWritable || deps.assertQaTournamentWritable;

  if (deps.supabaseAdmin && auth && deps.fetchUserRoleRowForAuthUser) {
    mountTorneoPlantillasRoutes(app, {
      supabaseAdmin: deps.supabaseAdmin,
      getAuthenticatedUser: auth,
      fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
      legacySuperAdminEmails: deps.legacySuperAdminEmails || [],
      runtime, pgPool: portPool, env,
    });
    mounted.push('torneo-plantillas');
  }
  if (auth) {
    const store = createQaTournamentCalendarStore({pool: portPool, runtime, env, afterCreate: deps.afterCreate || null});
    mountQaTournamentCalendarRoutes(app, {store, runtime, env, getAuthenticatedUser: auth});
    if (store) mounted.push('torneo-calendario');
  }
  if (auth && visible && writable) {
    mountQaInscriptionCreateRoutes(app, {
      pool: portPool, runtime, env, getAuthenticatedUser: auth,
      assertTournamentVisible: visible, assertTournamentWritable: writable,
    });
    mounted.push('qa-inscripcion-create');
  }
  if (auth && visible) {
    mountQaTeamJoinRoutes(app, {
      pool: portPool, runtime, env, getAuthenticatedUser: auth,
      assertTournamentVisible: visible,
    });
    mounted.push('qa-team-join');
  }
  if (auth && deps.fetchUserRoleRowForAuthUser) {
    mountTournamentPromotionQa(app, {
      pool: portPool, runtime, env, getAuthenticatedUser: auth,
      fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
    });
    mounted.push('tournament-promotion');
  }
  if (auth && deps.getAudience) {
    mountTournamentOpeningSubscriptionQa(app, {
      pool: portPool, runtime, env, getAuthenticatedUser: auth, getAudience: deps.getAudience,
    });
    mounted.push('tournament-opening-subscription');
  }
  return {contract: TORNEOS_PLAYER_CONTRACT, mounted, environment, legacyPreserved: true};
}
