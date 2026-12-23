import { assertCanControlScoreboard, fetchPartido, enrichPartidoWithVenue, emitScoreboardUpdate } from './scoreboard.js';
import { mountScoreboardFreeMatches } from './scoreboardFreeMatches.js';
import { mountScoreboardScreenConfig } from './scoreboardScreenConfig.js';

/** Adds QA-3f97 scoreboard free/screen/rematch hooks without replacing legacy scoreboard routes. */
export function mountScoreboardProductionHooks(app, { db, enabled, getAuthenticatedUser, resolveRole, pool, io } = {}) {
  if (!enabled) return false;
  if (!db || typeof getAuthenticatedUser !== 'function' || typeof resolveRole !== 'function' || typeof assertCanControlScoreboard !== 'function') {
    throw new TypeError('Explicit scoreboard production bindings required');
  }
  mountScoreboardScreenConfig({ app, db, enabled, authenticate: getAuthenticatedUser });
  mountScoreboardFreeMatches({
    app, db, enabled, authenticate: getAuthenticatedUser, resolveRole,
    authorize: assertCanControlScoreboard,
    present: async id => enrichPartidoWithVenue(db, await fetchPartido(db, id), pool),
    publish: row => emitScoreboardUpdate(io, row.id, row, db, pool),
  });
  app.post('/api/scoreboard/partidos/:id/revancha', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });
      if (!enabled) return res.status(503).json({ error: 'Revancha no disponible' });
      const source = await fetchPartido(db, req.params.id);
      const role = await resolveRole(user);
      assertCanControlScoreboard(role, source.sede_id);
      const { data, error } = await db.rpc('scoreboard_rematch', { p_source: source.id, p_actor: user.id, p_expected: source.updated_at });
      if (error) throw error;
      if (data?.status === 'forbidden') return res.status(403).json({ error: 'Sin permiso para esta cancha' });
      if (data?.status === 'not_found') return res.status(404).json({ error: 'Partido no encontrado' });
      if (!['created', 'existing'].includes(data?.status)) return res.status(409).json({ error: data?.code || 'No se pudo confirmar la revancha' });
      const row = await fetchPartido(db, data.scoreboard_id);
      const enriched = await enrichPartidoWithVenue(db, row, pool);
      await emitScoreboardUpdate(io, row.id, row, db, pool);
      return res.status(data.status === 'existing' ? 200 : 201).json(enriched);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.status && err.status < 500 ? err.message : 'No se pudo crear la revancha' });
    }
  });
  return true;
}
