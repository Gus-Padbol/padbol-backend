import {TORNEOS_PLAYER_CONTRACT, assertTorneosPlayerRuntime, createTorneosPlayerPool, torneosPlayerEnvironment} from '../lib/torneos/torneosPlayerProductionPort.js';
import {mountPlayerOwnEnrollmentRoutes} from './playerOwnEnrollment.js';
import {mountPlayerLightningPlaceRoutes} from './playerLightningPlace.js';

/**
 * Additive torneos/player composition. Legacy server routes are untouched.
 * The verified pool is built once and passed to every new handler; raw pgPool
 * is never handed to module stores from this composition.
 */
export function mountTorneosPlayerProductionRoutes(app, {
  pool, runtime, env = process.env, getAuthenticatedUser, assertTournamentVisible,
  assertTournamentWritable = null,
} = {}) {
  const environment = torneosPlayerEnvironment(runtime, env);
  if (environment === 'legacy') {
    return {contract: TORNEOS_PLAYER_CONTRACT, mounted: [], legacyPreserved: true, disabled: true};
  }
  assertTorneosPlayerRuntime(runtime, env);
  const portPool = createTorneosPlayerPool(pool, {runtime, env});
  const mounted = [];
  if (mountPlayerOwnEnrollmentRoutes(app, {
    pool: portPool, runtime, env, getAuthenticatedUser, assertTournamentVisible, assertTournamentWritable,
  })) mounted.push('player-own-enrollment');
  if (mountPlayerLightningPlaceRoutes(app, {
    pool: portPool, runtime, env, getAuthenticatedUser, assertTournamentVisible, assertTournamentWritable,
  })) mounted.push('player-lightning-place');
  return {contract: TORNEOS_PLAYER_CONTRACT, mounted, environment, legacyPreserved: true};
}
