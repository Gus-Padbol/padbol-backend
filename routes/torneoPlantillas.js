import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../lib/sedeQaRuntimeGuard.js';
import { requireSedeAdminForId } from '../lib/authAccess.js';
import { createTorneoPlantillaRepository } from '../lib/torneos/torneoPlantillaRepository.js';
import { createTorneoPlantillaAuditStore } from '../lib/torneos/torneoPlantillaAuditStore.js';
import { boundedPublicName, sedeOperationAuditEnabled } from '../lib/sedeOperationAudit.js';
import {
  hashTorneoPlantillaPayload,
  normalizeTorneoPlantillaConfig,
  normalizeTorneoPlantillaName,
} from '../lib/torneos/torneoPlantillaConfig.js';

function errorResponse(res, error, fallback = 'No se pudo completar la operación.') {
  const status = Number(error?.status) || 500;
  const body = { error: status >= 500 ? fallback : (error?.message || fallback) };
  if (error?.code && typeof error.code === 'string') body.code = error.code;
  return res.status(status).json(body);
}

function parsePositiveId(value) {
  const raw = String(value ?? '');
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function headerKey(req) {
  const raw = req.headers?.['idempotency-key'] ?? req.get?.('idempotency-key');
  const value = String(raw ?? '').trim();
  if (!value) throw Object.assign(new Error('Falta Idempotency-Key.'), { status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  if (value.length > 200 || /[\r\n]/.test(value)) throw Object.assign(new Error('Idempotency-Key inválido.'), { status: 400, code: 'IDEMPOTENCY_KEY_INVALID' });
  return value;
}

export function mountTorneoPlantillasRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails = [],
  runtime,pgPool,env=process.env,
}) {
  const authDeps = { getAuthenticatedUser, fetchUserRoleRowForAuthUser, legacySuperAdminEmails };
  const qaExtras=qaGuardRequired(runtime,env);
  if(qaExtras)assertQaRuntime(runtime,env);
  const qaPool=qaExtras?createQaGuardedPool(pgPool,{runtime,env}):null;
  const auditStore=createTorneoPlantillaAuditStore({pool:qaPool||pgPool});
  const repo = createTorneoPlantillaRepository({ db: supabaseAdmin,qaExtras,qaPool,env,auditStore });

  async function authorize(req, res, sedeId) {
    const auth=await requireSedeAdminForId(req, res, sedeId, authDeps);
    if(auth&&qaExtras)await qaPool.query('SELECT 1');
    return auth;
  }

  app.get('/api/admin/sedes/:sedeId/torneo-plantillas', async (req, res) => {
    try {
      const sedeId = parsePositiveId(req.params.sedeId);
      if (!sedeId) return res.status(400).json({ error: 'Sede inválida.' });
      if (!await authorize(req, res, sedeId)) return;
      return res.json({ ok: true, plantillas: await repo.list({ sedeId }) });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  app.post('/api/admin/sedes/:sedeId/torneo-plantillas', async (req, res) => {
    try {
      const sedeId = parsePositiveId(req.params.sedeId);
      if (!sedeId) return res.status(400).json({ error: 'Sede inválida.' });
      const auth = await authorize(req, res, sedeId);
      if (!auth) return;
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Body JSON inválido.' });
      const nombre = normalizeTorneoPlantillaName(req.body.nombre);
      const config = normalizeTorneoPlantillaConfig(req.body.config,{qaExtras});
      const requestHash = hashTorneoPlantillaPayload(nombre, config);
      const idempotencyKey = headerKey(req);
      if (sedeOperationAuditEnabled(env)) {
        // Audit path: a single audited create handles both the first write and an
        // idempotent replay with fresh role/venue/CAS + exactly-once audit.
        const created = await repo.create({
          sedeId, createdBy: auth.user.id, nombre, config, idempotencyKey, requestHash, actorName: boundedPublicName(auth.user),
        });
        return res.json({ ok: true, plantilla: created.plantilla, idempotent: created.idempotent });
      }
      const existing = await repo.findIdempotent({ sedeId, createdBy: auth.user.id, idempotencyKey });
      if (existing) {
        if (existing.requestHash !== requestHash) return res.status(409).json({ error: 'Idempotency-Key reutilizada con otro contenido.', code: 'TEMPLATE_IDEMPOTENCY_CONFLICT' });
        return res.json({ ok: true, plantilla: existing.plantilla, idempotent: true });
      }
      const created = await repo.create({
        sedeId, createdBy: auth.user.id, nombre, config, idempotencyKey, requestHash, actorName: boundedPublicName(auth.user),
      });
      if (created.idempotent && created.requestHash !== requestHash) return res.status(409).json({ error: 'Idempotency-Key reutilizada con otro contenido.', code: 'TEMPLATE_IDEMPOTENCY_CONFLICT' });
      return res.json({ ok: true, plantilla: created.plantilla, idempotent: created.idempotent });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  app.delete('/api/admin/sedes/:sedeId/torneo-plantillas/:plantillaId', async (req, res) => {
    try {
      const sedeId = parsePositiveId(req.params.sedeId);
      const plantillaId = parsePositiveId(req.params.plantillaId);
      if (!sedeId || !plantillaId) return res.status(400).json({ error: 'Identificador inválido.' });
      const auth=await authorize(req,res,sedeId);
      if(!auth)return;
      const deleted = await repo.softDelete({ sedeId, plantillaId, actorId: auth.user.id, actorName: boundedPublicName(auth.user) });
      if (!deleted) return res.status(404).json({ error: 'Plantilla no encontrada.' });
      return res.json({ ok: true });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  app.get('/api/admin/sedes/:sedeId/torneos/:torneoId/configuracion-repetible', async (req, res) => {
    try {
      const sedeId = parsePositiveId(req.params.sedeId);
      const torneoId = parsePositiveId(req.params.torneoId);
      if (!sedeId || !torneoId) return res.status(400).json({ error: 'Identificador inválido.' });
      if (!await authorize(req, res, sedeId)) return;
      const result = await repo.getRepeatSource({ sedeId, torneoId });
      if (!result) return res.status(404).json({ error: 'Torneo no encontrado.' });
      return res.json({ ok: true, source: result.source, config: result.config });
    } catch (error) {
      return errorResponse(res, error);
    }
  });
}
