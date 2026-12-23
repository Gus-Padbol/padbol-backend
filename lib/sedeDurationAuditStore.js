// Audited venue duration/price store. Reuses the existing pgPool in a SINGLE
// leased transaction per mutation: re-read+lock user_roles by verified JWT user
// id (exact SA or own club, no email/cache/metadata authority, reject ambiguous
// multiple grants), lock the sede row, preserve lifecycle checks under the lock,
// run a parameterized INSERT/UPDATE/soft-delete, then append the audit row on the
// SAME client before COMMIT. Audit failure rolls the whole mutation back.
// No raw payment/body/private values in the audit summary (static labels only).
'use strict';

import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
import { altaLifecycleEnabled } from './jefe26SedeLifecycle.js';
import { appendSedeOperationAudit, auditSummary, sedeOperationAuditEnabled } from './sedeOperationAudit.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROW_SELECT = 'id, sede_id, duracion_minutos, precio, activo, deporte';

function error(status, code) { return Object.assign(new Error(code), { status, code }); }

function admission(pool,env){if(!sedeOperationAuditEnabled(env))throw error(404,'AUDIT_DISABLED');if(!pool?.connect)throw error(503,'QA_AUDIT_POOL_UNAVAILABLE');}
function validateValues(value){
 const keys=Object.keys(value);if(!keys.length||keys.some(key=>!['duracion_minutos','precio','activo','deporte'].includes(key)))throw error(400,'DURATION_PATCH_INVALID');
 if(Object.hasOwn(value,'duracion_minutos')&&(!Number.isSafeInteger(value.duracion_minutos)||value.duracion_minutos<15||value.duracion_minutos>480))throw error(400,'DURATION_MINUTES_INVALID');
 if(Object.hasOwn(value,'precio')&&(!Number.isSafeInteger(value.precio)||value.precio<0))throw error(400,'DURATION_PRICE_INVALID');
 if(Object.hasOwn(value,'activo')&&typeof value.activo!=='boolean')throw error(400,'DURATION_ACTIVE_INVALID');
 if(Object.hasOwn(value,'deporte')&&value.deporte!==null&&(typeof value.deporte!=='string'||!value.deporte.trim()||value.deporte.length>64))throw error(400,'DURATION_SPORT_INVALID');
}
async function lockRoleAndSede(client, { sedeId, actorId, env }) {
  const { rows: roles } = await client.query('select role,sede_id from public.user_roles where user_id=$1 for share', [actorId]);
  if (roles.length !== 1) throw error(403, 'DURATION_ROLE_AMBIGUOUS');
  const role = roles[0];
  if (role.role !== 'super_admin' && !(role.role === 'admin_club' && Number(role.sede_id) === sedeId)) throw error(403, 'DURATION_FORBIDDEN');
  const { rows: venues } = await client.query('select id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 for update', [sedeId]);
  if (!venues[0]) throw error(404, 'SEDE_NOT_FOUND');
  if (altaLifecycleEnabled(env) && role.role !== 'super_admin') {
    const { rows: clock } = await client.query('select clock_timestamp() as now');
    if (!canAdministerSedeAlta(venues[0], { now: new Date(clock[0].now) })) throw error(409, 'VENUE_OWNED_ALTA_UNAVAILABLE');
  }
  return role;
}

export async function createSedeDurationAudited(pool, { sedeId, actorId, actorName, row, env = process.env }) {
  if (!Number.isSafeInteger(sedeId) || sedeId <= 0 || typeof actorId !== 'string' || !UUID.test(actorId)) throw error(400, 'DURATION_ACTOR_OR_SEDE_INVALID');
  if (!row || typeof row !== 'object' || Array.isArray(row) || !Number.isSafeInteger(row.duracion_minutos) || row.precio == null) throw error(400, 'DURATION_ROW_INVALID');
  const normalized={duracion_minutos:row.duracion_minutos,precio:row.precio,activo:row.activo??true,deporte:row.deporte??null};validateValues(normalized);
  admission(pool,env);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const role = await lockRoleAndSede(client, { sedeId, actorId, env });
    const { rows } = await client.query(
      `insert into public.sedes_duraciones (sede_id, duracion_minutos, precio, activo, deporte)
       values ($1,$2,$3,$4,$5) returning ${ROW_SELECT}`,
      [sedeId, row.duracion_minutos, row.precio, normalized.activo, normalized.deporte],
    );
    await appendSedeOperationAudit(client, {
      sedeId, actor: { id: actorId, name: typeof actorName === 'string' && actorName.trim() ? actorName.trim().slice(0, 200) : null, rol: role.role },
      accion: 'sede_duration:create', resumen: auditSummary('sede_duration:create', ['duracion_minutos', 'precio', 'deporte', 'activo']), revision: null,
    });
    await client.query('commit');
    return { duracion: rows[0] };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function updateSedeDurationAudited(pool, { sedeId, rowId, actorId, actorName, patch, env = process.env }) {
  if (!Number.isSafeInteger(sedeId) || sedeId <= 0 || !Number.isSafeInteger(rowId) || rowId <= 0 || typeof actorId !== 'string' || !UUID.test(actorId)) throw error(400, 'DURATION_ACTOR_OR_SEDE_INVALID');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) throw error(400, 'DURATION_PATCH_INVALID');
  validateValues(patch);
  admission(pool,env);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const role = await lockRoleAndSede(client, { sedeId, actorId, env });
    const { rows: existing } = await client.query(`select ${ROW_SELECT} from public.sedes_duraciones where id=$1 and sede_id=$2 for update`, [rowId, sedeId]);
    if (!existing[0]) throw error(404, 'DURATION_NOT_FOUND');
    const changedKeys = Object.keys(patch).filter((key) => (typeof patch[key]==='number'&&typeof existing[0][key]==='string'?patch[key]!==Number(existing[0][key]):patch[key]!==existing[0][key]));
    if (changedKeys.length === 0) {
      await client.query('commit');
      return { duracion: existing[0], noOp: true };
    }
    const assignments = changedKeys.map((key, i) => `${key}=$${i + 3}`).join(', ');
    const values = changedKeys.map((key) => patch[key]);
    const { rows } = await client.query(`update public.sedes_duraciones set ${assignments} where id=$1 and sede_id=$2 returning ${ROW_SELECT}`, [rowId, sedeId, ...values]);
    await appendSedeOperationAudit(client, {
      sedeId, actor: { id: actorId, name: typeof actorName === 'string' && actorName.trim() ? actorName.trim().slice(0, 200) : null, rol: role.role },
      accion: 'sede_duration:update', resumen: auditSummary('sede_duration:update', changedKeys), revision: null,
    });
    await client.query('commit');
    return { duracion: rows[0], noOp: false };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteSedeDurationAudited(pool, { sedeId, rowId, actorId, actorName, env = process.env }) {
  if (!Number.isSafeInteger(sedeId) || sedeId <= 0 || !Number.isSafeInteger(rowId) || rowId <= 0 || typeof actorId !== 'string' || !UUID.test(actorId)) throw error(400, 'DURATION_ACTOR_OR_SEDE_INVALID');
  admission(pool,env);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const role = await lockRoleAndSede(client, { sedeId, actorId, env });
    const { rows: existing } = await client.query(`select ${ROW_SELECT} from public.sedes_duraciones where id=$1 and sede_id=$2 for update`, [rowId, sedeId]);
    if (!existing[0]) throw error(404, 'DURATION_NOT_FOUND');
    if (existing[0].activo === false) {
      await client.query('commit');
      return { duracion: existing[0], soft_deleted: true, noOp: true };
    }
    const { rows } = await client.query(`update public.sedes_duraciones set activo=false where id=$1 and sede_id=$2 returning ${ROW_SELECT}`, [rowId, sedeId]);
    await appendSedeOperationAudit(client, {
      sedeId, actor: { id: actorId, name: typeof actorName === 'string' && actorName.trim() ? actorName.trim().slice(0, 200) : null, rol: role.role },
      accion: 'sede_duration:delete', resumen: auditSummary('sede_duration:delete', ['activo']), revision: null,
    });
    await client.query('commit');
    return { duracion: rows[0], soft_deleted: true, noOp: false };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
