import {assertTorneosPlayerRuntime, createTorneosPlayerPool, torneosPlayerEnvironment, torneosPlayerProductionEnabled, wrapTorneosPlayerResponse} from '../lib/torneos/torneosPlayerProductionPort.js';
import {createPlayerOwnEnrollmentStore} from '../lib/torneos/playerOwnEnrollment.js';

/**
 * Authenticated player-owned tournament enrollment interface.
 * Actor always comes from getAuthenticatedUser; tournament/team from route/DB.
 */
export function mountPlayerOwnEnrollmentRoutes(app, {
  pool, runtime, env = process.env, assertTournamentVisible, assertTournamentWritable,
  assertQaTournamentWritable = null, getAuthenticatedUser, store: injectedStore = null,
} = {}) {
  if (!torneosPlayerProductionEnabled(runtime, env)) return false;
  const writable = assertTournamentWritable || assertQaTournamentWritable;
  if (typeof assertTournamentVisible !== 'function' || typeof writable !== 'function') throw new Error('Tournament visibility assertion required');
  if (!app || typeof app.get !== 'function' || typeof app.post !== 'function') {
    throw new Error('No se pudo montar el contrato de inscripción propia: app inválida');
  }
  const store = injectedStore || createPlayerOwnEnrollmentStore(createTorneosPlayerPool(pool, {runtime, env}));
  const handle = (fn) => async (req, res) => {
    res.set?.('Cache-Control', 'no-store');
    try {
      assertTorneosPlayerRuntime(runtime, env);
      const auth = await getAuthenticatedUser(req);
      if (!auth?.user?.id) return res.status(auth?.status || 401).json({ok: false, code: 'AUTH_REQUIRED'});
      const torneoId = Number(req.params?.id);
      if (!Number.isSafeInteger(torneoId) || torneoId <= 0) {
        return res.status(400).json({ok: false, code: 'OWN_ENROLLMENT_TOURNAMENT_INVALID'});
      }
      await assertTournamentVisible(req, torneoId);
      if (req.method === 'POST') await writable(req, torneoId);
      const result = await fn({torneoId, actorId: auth.user.id, actorEmail: auth.user.email || '', body: req.body});
      return res.json(wrapTorneosPlayerResponse(torneosPlayerEnvironment(runtime, env), result));
    } catch (error) {
      const status = [400, 401, 403, 404, 409].includes(error?.status) ? error.status : 503;
      return res.status(status).json({ok: false, code: error?.code || 'OWN_ENROLLMENT_UNAVAILABLE'});
    }
  };
  app.get('/api/torneos/:id/mi-inscripcion', handle(({torneoId, actorId, actorEmail}) => store.read({torneoId, actorId, actorEmail})));
  app.post('/api/torneos/:id/mi-inscripcion/retirar', handle(({torneoId, actorId, actorEmail, body}) => store.withdraw({torneoId, actorId, actorEmail, body})));
  return true;
}
