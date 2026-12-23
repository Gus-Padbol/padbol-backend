// Audited venue-profile PATCH store. Reuses the existing pgPool in a SINGLE
// leased transaction: re-read+lock user_roles by verified JWT user id, lock the
// sede row, preserve lifecycle checks under the lock, detect no-ops, run a
// parameterized UPDATE, then append the audit row on the SAME client before
// COMMIT. Audit failure rolls the whole write back. No email/metadata/cache
// authority, no raw contact/credential values in the audit summary.
'use strict';

import {isDeepStrictEqual} from 'node:util';
import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
import { altaLifecycleEnabled } from './jefe26SedeLifecycle.js';
import { appendSedeOperationAudit, auditSummary, sedeOperationAuditEnabled } from './sedeOperationAudit.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PROFILE_COLUMNS = Object.freeze([
  'nombre', 'direccion', 'ciudad', 'provincia', 'pais', 'telefono', 'email_contacto',
  'horario_apertura', 'horario_cierre', 'moneda', 'metodo_pago', 'pago_manual_instrucciones',
  'instagram', 'facebook', 'tiktok', 'twitter', 'youtube', 'website',
  'color_fondo_logo', 'color_hero_primario', 'color_hero_secundario', 'color_borde_hero',
  'amenities', 'descripcion', 'slogan', 'historia',
  'fotos_destacadas', 'fotos_urls', 'foto_portada', 'latitud', 'longitud',
  'precio_60min', 'precio_90min', 'precio_120min', 'precio_turno',
  'surge_activo', 'surge_precio_minimo', 'surge_precio_maximo',
  'mp_access_token', 'mp_public_key', 'stripe_account_id',
]);

const LIFECYCLE_COLUMNS = ['alta_estado', 'provisoria_hasta', 'tipo_sede', 'licencia_activa'];

function error(status, code) { return Object.assign(new Error(code), { status, code }); }

export async function updateSedeProfileAudited(pool, { sedeId, actorId, actorName, patch, env = process.env }) {
  if (!Number.isSafeInteger(sedeId) || sedeId <= 0 || typeof actorId !== 'string' || !UUID.test(actorId)) throw error(400, 'PROFILE_ACTOR_OR_SEDE_INVALID');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) throw error(400, 'PROFILE_PATCH_INVALID');
  for (const key of Object.keys(patch)) {
    if (!PROFILE_COLUMNS.includes(key)) throw error(400, 'PROFILE_PATCH_FIELD_INVALID');
  }
  if (!sedeOperationAuditEnabled(env)) throw error(404, 'AUDIT_DISABLED');
  if (!pool?.connect) throw error(503, 'QA_AUDIT_POOL_UNAVAILABLE');
  const client = await pool.connect();
  try {
    await client.query('begin');
    // Re-read + lock the actual role by verified user id (no email authority).
    const { rows: roles } = await client.query('select role,sede_id from public.user_roles where user_id=$1 for share', [actorId]);
    const role = roles[0];
    if (roles.length!==1 || !role || (role.role !== 'super_admin' && !(role.role === 'admin_club' && Number(role.sede_id) === sedeId))) throw error(403, 'PROFILE_FORBIDDEN');
    if (role.role!=='super_admin' && ['mp_access_token','mp_public_key','stripe_account_id'].some(key=>Object.hasOwn(patch,key))) throw error(403,'PROFILE_SENSITIVE_FORBIDDEN');
    // Lock the existing sede row (lifecycle + profile columns).
    const selectCols = ['id', ...LIFECYCLE_COLUMNS, ...Object.keys(patch)].join(', ');
    const { rows: venues } = await client.query(`select ${selectCols} from public.sedes where id=$1 for update`, [sedeId]);
    if (!venues[0]) throw error(404, 'SEDE_NOT_FOUND');
    // Preserve equivalent lifecycle permission under the lock (super_admin bypass).
    if (altaLifecycleEnabled(env) && role.role !== 'super_admin') {
      const { rows: clock } = await client.query('select clock_timestamp() as now');
      if (!canAdministerSedeAlta(venues[0], { now: new Date(clock[0].now) })) throw error(409, 'VENUE_OWNED_ALTA_UNAVAILABLE');
    }
    // No-op: same values already stored -> no write, no history.
    const changedKeys = Object.keys(patch).filter((key) => !isDeepStrictEqual(patch[key], (typeof patch[key]==='number' && typeof venues[0][key]==='string' && Number.isFinite(Number(venues[0][key])) ? Number(venues[0][key]) : venues[0][key])));
    if (changedKeys.length === 0) {
      await client.query('commit');
      return { sede_id: sedeId, noOp: true, changedKeys: [] };
    }
    // Parameterized UPDATE (column names come from the static whitelist above).
    const jsonColumns=new Set(['amenities','fotos_destacadas','fotos_urls']);
    const assignments = changedKeys.map((key, i) => `${key}=$${i + 2}${jsonColumns.has(key)?'::jsonb':''}`).join(', ');
    const values = changedKeys.map((key) => jsonColumns.has(key)?JSON.stringify(patch[key]):patch[key]);
    await client.query(`update public.sedes set ${assignments} where id=$1`, [sedeId, ...values]);
    // Append audit on the SAME client before COMMIT; a throw rolls the update back.
    await appendSedeOperationAudit(client, {
      sedeId,
      actor: { id: actorId, name: typeof actorName === 'string' && actorName.trim() ? actorName.trim().slice(0, 200) : null, rol: role.role },
      accion: 'sede_profile:update',
      resumen: auditSummary('sede_profile:update', changedKeys),
      revision: null,
    });
    await client.query('commit');
    return { sede_id: sedeId, noOp: false, changedKeys };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
