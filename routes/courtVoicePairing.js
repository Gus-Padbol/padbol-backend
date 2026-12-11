/** Registration only. Existing backend must explicitly supply its admin auth,
 * trusted client identity and reviewed pairing service before mounting.
 */
export function registerCourtVoicePairingRoutes({ app, authenticateAdmin, service, trustedClientId }) {
  if (!app || typeof authenticateAdmin !== 'function' || !service || typeof trustedClientId !== 'function') throw new TypeError('Explicit pairing host bindings required');
  const root = '/api/scoreboard/voz';
  const wrap = (fn, admin = false) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (admin && !req.user) return res.status(401).json({ error: 'Autenticación requerida' });
      let sedeId, cancha;
      if (admin) {
        const ids = [req.params?.sedeId, req.params?.cancha];
        if (!ids.every(x => /^[1-9]\d*$/.test(String(x)) && Number.isSafeInteger(Number(x)))) return res.status(400).json({ error: 'Cancha inválida' });
        [sedeId, cancha] = ids.map(Number);
      }
      return res.json(await fn(req, sedeId, cancha));
    } catch (error) {
      const status = [400, 401, 403, 409, 429].includes(error.status) ? error.status : 503;
      const errors = { 400: 'Solicitud inválida', 401: 'Autenticación requerida', 403: 'Sin permiso para esta cancha', 409: 'Código vencido o utilizado', 429: 'Demasiados intentos', 503: 'Vinculación no disponible' };
      return res.status(status).json({ error: errors[status] });
    }
  };
  app.post(`${root}/:sedeId/:cancha/pairing`, authenticateAdmin,
    wrap((req, s, c) => service.issue(req.user, s, c), true));
  app.post(`${root}/pair`, wrap(req => service.exchange({ pairingCode: req.body?.pairingCode, displayId: req.body?.displayId }, trustedClientId(req))));
  app.delete(`${root}/:sedeId/:cancha/pairing/:sessionId`, authenticateAdmin,
    wrap((req, s, c) => service.revoke(req.user, s, c, req.params.sessionId), true));
}

/** TV-only middleware; it does not accept an admin bearer as a TV credential. */
export function createPairedTvAuthentication(service) {
  if (typeof service?.authenticate !== 'function') throw new TypeError('TV session service required');
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const authorization = req.headers?.authorization;
    if (typeof authorization !== 'string' || !/^Bearer [A-Za-z0-9_-]{16,128}$/.test(authorization)) return res.status(401).json({ error: 'Vincular TV para habilitar audio' });
    try {
      req.user = await service.authenticate(authorization.slice(7));
      return next();
    } catch (error) {
      const status = [400, 401].includes(error.status) ? 401 : 503;
      return res.status(status).json({ error: status === 401 ? 'Vincular TV para habilitar audio' : 'Vinculación no disponible' });
    }
  };
}
