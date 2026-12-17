import { assertQaRuntime, createQaGuardedPool, qaGuardRequired } from '../lib/sedeQaRuntimeGuard.js';
import { createQaInscriptionCreateStore } from '../lib/torneos/qaInscriptionCreate.js';

/** QA-only player team inscription create + manual payment state. No server.js dependency. */
export function mountQaInscriptionCreateRoutes(app, { pool, runtime, getAuthenticatedUser, env = process.env, assertTournamentVisible = null, assertQaTournamentWritable = null, store: injectedStore = null } = {}) {
  if (!qaGuardRequired(runtime, env)) return false;
  if (typeof assertTournamentVisible !== 'function' || typeof assertQaTournamentWritable !== 'function') throw new Error('Tournament visibility assertion required');
  const store = injectedStore || createQaInscriptionCreateStore(createQaGuardedPool(pool, { runtime, env }));
  const handle = (kind) => async (req, res) => {
    res.set?.('Cache-Control', 'no-store');
    try {
      assertQaRuntime(runtime, env);
      const auth = await getAuthenticatedUser(req);
      if (!auth?.user?.id) return res.status(auth?.status || 401).json({ ok: false, code: 'AUTH_REQUIRED' });
      const torneoId = Number(req.params?.id);
      if (!Number.isSafeInteger(torneoId) || torneoId <= 0) return res.status(400).json({ ok: false, code: 'TEAM_TOURNAMENT_INVALID' });
      await assertTournamentVisible(req, torneoId);
      await assertQaTournamentWritable(req, torneoId);
      if (kind === 'create') {
        return res.json(await store.createTeam({ actorId: auth.user.id, torneoId, body: req.body }));
      }
      const equipoId = Number(req.params?.equipoId);
      return res.json(await store.markManual({ actorId: auth.user.id, torneoId, equipoId, body: req.body }));
    } catch (error) {
      const status = [400, 401, 403, 404, 409].includes(error?.status) ? error.status : 503;
      return res.status(status).json({ ok: false, code: error?.code || 'TEAM_OPERATION_UNAVAILABLE' });
    }
  };
  app.post('/api/torneos/:id/equipo-inscripcion', handle('create'));
  app.post('/api/torneos/:id/equipos/:equipoId/inscripcion-manual', handle('manual'));
  return true;
}
