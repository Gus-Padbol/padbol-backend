// Tournament-template audit write store. Runs the real INSERT (create) or soft
// DELETE in a SINGLE pgPool transaction with the exact-QA admission evaluated
// BEFORE any lease; re-read+lock the fresh DB grant (exactly one SA or own-club
// admin_club), lock the venue row, then validate the requested calendar courts
// ON THE SAME client (owned/active/matching sport) before writing. Preserves
// idempotencyKey/requestHash uniqueness/CAS and soft-delete semantics. Appends
// the audit on the SAME client before COMMIT; audit failure rolls the write back.
// Returns the FINAL DTO under the transaction (no post-commit IO). Static labels
// only — never name/config/contacts/payment/raw body/idempotency/hash values.
// NOTE: the template route has NO venue-alta lifecycle gate today; we do not add
// one here (no new requirements).
'use strict';

import { sedeOperationAuditEnabled, appendSedeOperationAudit, auditSummary } from '../sedeOperationAudit.js';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail = (status, code) => Object.assign(new Error(code), { status, code });
const TEMPLATE_SELECT = 'id,nombre,config,created_at,updated_at';

function plainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
function boundedText(v, max) {
  return typeof v === 'string' && v.trim() && v.length <= max;
}
function dto(row, config) {
  return { id: Number(row.id), nombre: String(row.nombre || ''), config, created_at: row.created_at ?? null, updated_at: row.updated_at ?? null };
}

export function createTorneoPlantillaAuditStore({ pool }) {
  function admission(env) {
    // Exact QA flag/full identity before any lease (mixed identity rejects here).
    if (!sedeOperationAuditEnabled(env)) throw fail(503, 'QA_RUNTIME_UNAVAILABLE');
    if (!pool?.connect) throw fail(503, 'QA_AUDIT_POOL_UNAVAILABLE');
  }
  function validateInputs({ sedeId, actorId, nombre, config, idempotencyKey, requestHash }) {
    if (!Number.isSafeInteger(sedeId) || sedeId <= 0) throw fail(400, 'TEMPLATE_SCOPE_INVALID');
    if (typeof actorId !== 'string' || !UUID.test(actorId)) throw fail(400, 'TEMPLATE_SCOPE_INVALID');
    if (!boundedText(nombre, 120)) throw fail(400, 'TEMPLATE_NAME_INVALID');
    if (!plainObject(config)) throw fail(400, 'TEMPLATE_CONFIG_INVALID');
    if (!boundedText(idempotencyKey, 200) || /[\r\n]/.test(idempotencyKey)) throw fail(400, 'TEMPLATE_IDEMPOTENCY_KEY_INVALID');
    if (typeof requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(requestHash)) throw fail(400, 'TEMPLATE_REQUEST_HASH_INVALID');
  }
  async function lockRoleAndVenue(client, { actorId, sedeId }) {
    const roles = (await client.query('select role,sede_id from public.user_roles where user_id=$1 for share', [actorId])).rows;
    if (roles.length !== 1) throw fail(403, 'TEMPLATE_ROLE_AMBIGUOUS');
    const r = roles[0];
    if (r.role !== 'super_admin' && !(r.role === 'admin_club' && Number(r.sede_id) === sedeId)) throw fail(403, 'TEMPLATE_ROLE_FORBIDDEN');
    const venue = (await client.query('select id from public.sedes where id=$1 for update', [sedeId])).rows[0];
    if (!venue) throw fail(404, 'SEDE_NOT_FOUND');
    return r.role;
  }
  // Re-read + lock the exact current court rows; return the projected config.
  // strict=true requires ALL requested ids owned/active/matching sport.
  async function validateCourts(client, { sedeId, config, strict }) {
    const ids = config?.calendario_qa?.cancha_ids;
    if (!Array.isArray(ids) || !ids.length) return config;
    const { rows } = await client.query('select id,deporte,estado from public.canchas where sede_id=$1 and id=any($2::bigint[]) for update', [sedeId, ids]);
    const valid = ids.filter(id => rows.some(c => Number(c.id) === Number(id) && c.estado === 'activa' && c.deporte === config.deporte));
    if (strict && valid.length !== ids.length) throw fail(400, 'TEMPLATE_COURTS_NOT_OWNED');
    return { ...config, calendario_qa: { ...config.calendario_qa, cancha_ids: valid } };
  }
  const actorName = (raw) => (typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 200) : null);

  return {
    async create({ sedeId, actorId, actorName: name, nombre, config, idempotencyKey, requestHash, env }) {
      validateInputs({ sedeId, actorId, nombre, config, idempotencyKey, requestHash });
      admission(env);
      const client = await pool.connect();
      let begun = false;
      try {
        await client.query('begin'); begun = true;
        const role = await lockRoleAndVenue(client, { actorId, sedeId });
        const existing = (await client.query(`select id,request_hash from public.torneo_plantillas where sede_id=$1 and created_by=$2 and idempotency_key=$3 and deleted_at is null for update`, [sedeId, actorId, idempotencyKey])).rows[0];
        if (existing) {
          if (String(existing.request_hash) !== String(requestHash)) throw fail(409, 'TEMPLATE_IDEMPOTENCY_CONFLICT');
          const row = (await client.query(`select ${TEMPLATE_SELECT} from public.torneo_plantillas where id=$1`, [existing.id])).rows[0];
          // Project current authorized courts truthfully (non-strict) — no global discovery.
          const projected = await validateCourts(client, { sedeId, config: row.config, strict: false });
          if(!row||!Number.isSafeInteger(Number(row.id))||Number(row.id)<=0)throw fail(503,'TEMPLATE_READBACK_UNAVAILABLE');
          const response={plantilla:dto(row,projected),requestHash:String(existing.request_hash),idempotent:true};
          await client.query('commit'); begun=false;return response;
        }
        const validatedConfig = await validateCourts(client, { sedeId, config, strict: true });
        const inserted = (await client.query(`insert into public.torneo_plantillas (sede_id,created_by,nombre,config,idempotency_key,request_hash) values ($1,$2::uuid,$3,$4::jsonb,$5,$6) returning ${TEMPLATE_SELECT}`, [sedeId, actorId, nombre, JSON.stringify(validatedConfig), idempotencyKey, requestHash])).rows[0];
        if(!inserted||!Number.isSafeInteger(Number(inserted.id))||Number(inserted.id)<=0)throw fail(503,'TEMPLATE_READBACK_UNAVAILABLE');
        const response={plantilla:dto(inserted,validatedConfig),requestHash,idempotent:false};
        await appendSedeOperationAudit(client, {
          sedeId, actor: { id: actorId, name: actorName(name), rol: role },
          accion: 'template:create', resumen: auditSummary('template:create', []), revision: null,
        });
        await client.query('commit'); begun = false;
        return response;
      } catch (err) {
        if (begun) await client.query('rollback').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async softDelete({ sedeId, actorId, actorName: name, plantillaId, env }) {
      if (!Number.isSafeInteger(sedeId) || sedeId <= 0 || !Number.isSafeInteger(plantillaId) || plantillaId <= 0 || typeof actorId !== 'string' || !UUID.test(actorId)) throw fail(400, 'TEMPLATE_SCOPE_INVALID');
      admission(env);
      const client = await pool.connect();
      let begun = false;
      try {
        await client.query('begin'); begun = true;
        const role = await lockRoleAndVenue(client, { actorId, sedeId });
        const row = (await client.query(`select id from public.torneo_plantillas where id=$1 and sede_id=$2 and deleted_at is null for update`, [plantillaId, sedeId])).rows[0];
        if (!row) { await client.query('commit'); begun = false; return null; }
        await client.query(`update public.torneo_plantillas set deleted_at=clock_timestamp(),updated_at=clock_timestamp() where id=$1 and sede_id=$2 and deleted_at is null`, [plantillaId, sedeId]);
        await appendSedeOperationAudit(client, {
          sedeId, actor: { id: actorId, name: actorName(name), rol: role },
          accion: 'template:delete', resumen: auditSummary('template:delete', []), revision: null,
        });
        await client.query('commit'); begun = false;
        return true;
      } catch (err) {
        if (begun) await client.query('rollback').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
