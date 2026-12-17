import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../lib/sedeQaRuntimeGuard.js';
import {createPlayerOwnEnrollmentStore} from '../lib/torneos/playerOwnEnrollment.js';

/**
 * Authenticated player-owned tournament enrollment interface.
 *
 * Mount from server.js (see ROOT-SNIPPET.txt); this module does not alter
 * server.js, FIPA, lightning places, global auth, permissions or the generic
 * /equipos/mis-equipos entity. The actor always comes from getAuthenticatedUser
 * and the tournament/team always come from the route/database, never the body.
 */
export function mountPlayerOwnEnrollmentRoutes(app, {pool, runtime, env=process.env, assertTournamentVisible, assertQaTournamentWritable, getAuthenticatedUser, store: injectedStore = null} = {}) {
  if(!qaGuardRequired(runtime,env))return false;
  if(typeof assertTournamentVisible!=='function'||typeof assertQaTournamentWritable!=='function')throw new Error('Tournament visibility assertion required');
  if (!app || typeof app.get !== 'function' || typeof app.post !== 'function') {
    throw new Error('No se pudo montar el contrato de inscripción propia: app inválida');
  }
  const store = injectedStore || createPlayerOwnEnrollmentStore(createQaGuardedPool(pool,{runtime,env}));
  const handle = fn => async (req, res) => {
    res.set?.('Cache-Control', 'no-store');
    try {
      assertQaRuntime(runtime,env);
      const auth = await getAuthenticatedUser(req);
      if (!auth?.user?.id) return res.status(auth?.status || 401).json({ok: false, code: 'AUTH_REQUIRED'});
      const torneoId = Number(req.params?.id);
      if (!Number.isSafeInteger(torneoId) || torneoId <= 0) {
        return res.status(400).json({ok: false, code: 'OWN_ENROLLMENT_TOURNAMENT_INVALID'});
      }
      await assertTournamentVisible(req,torneoId);
      if(req.method==='POST')await assertQaTournamentWritable(req,torneoId);
      const result = await fn({
        torneoId,
        actorId: auth.user.id,
        actorEmail: auth.user.email || '',
        body: req.body,
      });
      return res.json(result);
    } catch (error) {
      const status = [400, 401, 403, 404, 409].includes(error?.status) ? error.status : 503;
      return res.status(status).json({ok: false, code: error?.code || 'OWN_ENROLLMENT_UNAVAILABLE'});
    }
  };

  app.get('/api/torneos/:id/mi-inscripcion', handle(({torneoId, actorId, actorEmail}) =>
    store.read({torneoId, actorId, actorEmail})));

  app.post('/api/torneos/:id/mi-inscripcion/retirar', handle(({torneoId, actorId, actorEmail, body}) =>
    store.withdraw({torneoId, actorId, actorEmail, body})));

  return true;
}
