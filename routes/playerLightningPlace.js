import {assertTorneosPlayerRuntime, createTorneosPlayerPool, torneosPlayerEnvironment, torneosPlayerProductionEnabled, wrapTorneosPlayerResponse} from '../lib/torneos/torneosPlayerProductionPort.js';
import {createPlayerLightningPlaceStore, normalizePlayerLightningPlaceRequest} from '../lib/torneos/playerLightningPlace.js';

/** Additive, neutral player lightning-place routes. */
export function mountPlayerLightningPlaceRoutes(app, {
  pool, runtime, env = process.env, getAuthenticatedUser, assertTournamentVisible,
  assertTournamentWritable = null, store: injectedStore = null,
} = {}) {
  if (!torneosPlayerProductionEnabled(runtime, env)) return false;
  if (typeof assertTournamentVisible !== 'function') throw new Error('Tournament visibility assertion required');
  if (!app || typeof app.get !== 'function' || typeof app.post !== 'function') throw new Error('Lightning route app invalid');
  const store = injectedStore || createPlayerLightningPlaceStore(createTorneosPlayerPool(pool, {runtime, env}));
  const handle = (method) => async (req, res) => {
    res.set?.('Cache-Control', 'no-store');
    try {
      assertTorneosPlayerRuntime(runtime, env);
      const auth = await getAuthenticatedUser(req);
      if (!auth?.user?.id) return res.status(auth?.status || 401).json({ok: false, code: 'AUTH_REQUIRED'});
      const id = Number(req.params?.id);
      if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ok: false, code: 'LIGHTNING_TOURNAMENT_INVALID'});
      await assertTournamentVisible(req, id);
      if (method !== 'read' && typeof assertTournamentWritable === 'function') await assertTournamentWritable(req, id);
      const environment = torneosPlayerEnvironment(runtime, env);
      if (method === 'read') return res.json(wrapTorneosPlayerResponse(environment, await store.read({actorId: auth.user.id, torneoId: id})));
      const body = normalizePlayerLightningPlaceRequest(req.body);
      if (method === 'reserve') return res.json(wrapTorneosPlayerResponse(environment, await store.reserve({actorId: auth.user.id, torneoId: id, body})));
      return res.json(wrapTorneosPlayerResponse(environment, await store.release({actorId: auth.user.id, torneoId: id, body})));
    } catch (error) {
      const status = [400, 401, 403, 404, 409].includes(error?.status) ? error.status : 503;
      return res.status(status).json({ok: false, code: error?.code || 'LIGHTNING_PLACE_UNAVAILABLE'});
    }
  };
  app.get('/api/torneos/:id/relampago/plaza', handle('read'));
  app.post('/api/torneos/:id/relampago/plaza/reservar', handle('reserve'));
  app.post('/api/torneos/:id/relampago/plaza/liberar', handle('release'));
  return true;
}
