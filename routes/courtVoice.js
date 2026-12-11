/** Deliberately not mounted: host must supply its existing authentication and
 * venue/court authorization. Public scoreboard reads are not speaker grants.
 */
export function registerCourtVoiceRoutes({ app, authenticate, service }) {
  if (!app || typeof authenticate !== 'function' || !service) throw new TypeError('Authenticated voice service required');
  const root = '/api/scoreboard/voz/:sedeId/:cancha';
  const wrap = fn => async (req, res) => {
    try {
      const raw = [req.params.sedeId, req.params.cancha];
      if (!raw.every(x => /^[1-9]\d*$/.test(String(x)))) return res.status(400).json({error:'Cancha inválida'});
      if (!req.user) return res.status(401).json({error:'Autenticación requerida'});
      const result = await fn(req, Number(raw[0]), Number(raw[1]));
      res.set('Cache-Control','no-store');
      return res.json(result);
    } catch (error) {
      const status = [400,403,409].includes(error.status) ? error.status : 503;
      return res.status(status).json({error:status===503?'Voz no disponible':status===403?'Sin permiso para esta cancha':status===409?'Estado modificado; actualizar':'Solicitud inválida'});
    }
  };
  app.get(root, authenticate, wrap((r,s,c)=>service.getConfig(r.user,s,c)));
  app.put(root, authenticate, wrap((r,s,c)=>service.saveConfig(r.user,s,c,r.body?.config,r.body?.revision)));
  app.post(`${root}/speaker`, authenticate, wrap((r,s,c)=>service.acquire(r.user,s,c)));
  app.patch(`${root}/speaker`, authenticate, wrap((r,s,c)=>service.renew(r.user,s,c,r.body?.token,r.body?.fence)));
  app.delete(`${root}/speaker`, authenticate, wrap(async(r,s,c)=>({released:await service.release(r.user,s,c,r.body?.token,r.body?.fence)})));
}
