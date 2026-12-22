import {backendRuntime} from '../lib/backendRuntime.js';
import {assertQaRuntime,createQaGuardedPool} from '../lib/playerSedePortRuntime.js';
import { requireSedeAdminForId } from '../lib/authAccess.js';
import { resolvePlayerSedeProductionGate } from '../lib/playerSedeProductionGate.js';
import { canReadQaCatalogRow } from '../lib/qaCatalogVisibility.js';
import { resolveHttpStatus } from '../lib/httpErrors.js';
import { miSedeSettingsEnabled, readMiSedeSettings, saveMiSedeSettings } from '../lib/miSedeSettingsStore.js';

export function mountSedeMiSedeSettingsRoutes(app, {
  supabaseAdmin, pgPool, getAuthenticatedUser, fetchUserRoleRowForAuthUser,
  qaCatalogAudience, env = process.env,
}) {
  function idFrom(req, res) {
    if (!miSedeSettingsEnabled(env)) { res.status(404).json({ error: 'NOT_FOUND' }); return null; }
    const raw = String(req.params.id ?? '');
    const id = /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(id)) { res.status(400).json({ error: 'SEDE_ID_INVALID' }); return null; }
    return id;
  }
  function failure(res, err) {
    const status = resolveHttpStatus(err, 503);
    return res.status(status).json({ error: status < 500 ? (err.code || 'REQUEST_REJECTED') : 'MI_SEDE_SETTINGS_UNAVAILABLE' });
  }
  app.get('/api/sedes/:id/mi-sede-settings', async (req, res) => {
    try {
      const id = idFrom(req, res); if (id == null) return;
      const production = resolvePlayerSedeProductionGate(env).enabled;
      const venueColumns = production ? 'id,es_prueba,tipo_sede,licencia_activa' : 'id,es_prueba,alta_estado,provisoria_hasta,tipo_sede,licencia_activa';
      const { data: venue, error } = await supabaseAdmin.from('sedes')
        .select(venueColumns).eq('id', id).maybeSingle();
      if (error) throw error;
      if (!venue || !canReadQaCatalogRow(venue, await qaCatalogAudience(req), { env })) return res.status(404).json({ error: 'SEDE_NOT_FOUND' });
      // The DTO deliberately omits the actor and timestamps: only player-visible
      // cancellation conditions and peak prices are exposed through this GET.
      return res.json(await readMiSedeSettings(pgPool, id, {courtVersions:true}));
    } catch (err) { return failure(res, err); }
  });
  app.patch('/api/sedes/:id/mi-sede-settings', async (req, res) => {
    try {
      const id = idFrom(req, res); if (id == null) return;
      const auth = await requireSedeAdminForId(req, res, id, { getAuthenticatedUser, fetchUserRoleRowForAuthUser });
      if (!auth) return;
      const manual=Object.hasOwn(req.body||{},'cobros_en_sede')||Object.hasOwn(req.body||{},'scoreboard_jugador_permitido')||Object.hasOwn(req.body||{},'ubicacion_manual');
      if(manual)assertQaRuntime(backendRuntime(env),env);
      return res.json(await saveMiSedeSettings(manual?createQaGuardedPool(pgPool,{runtime:backendRuntime(env),env}):pgPool, { sedeId: id, actorId: auth.user.id, patch: req.body, env }));
    } catch (err) { return failure(res, err); }
  });
}
