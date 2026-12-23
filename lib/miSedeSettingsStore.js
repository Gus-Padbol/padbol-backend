import {isDeepStrictEqual} from 'node:util';
import {backendRuntime} from './backendRuntime.js';
import {assertQaRuntime} from './sedeQaRuntimeGuard.js';
import {manualPaymentVenue,hasExistingOnlinePayment} from './miSedeManualPayments.js';
import { normalizeMiSedeSettingsPatch, pickPublicManualVenueLocation } from './miSedeSettings.js';
import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
import { altaLifecycleEnabled } from './jefe26SedeLifecycle.js';
import { appendSedeOperationAudit, auditSummary, sedeOperationAuditEnabled } from './sedeOperationAudit.js';

const error = (status, code) => Object.assign(new Error(code), { status, code });
const validId = value => Number.isSafeInteger(value) && value > 0;

export function miSedeSettingsEnabled(env = process.env) {
  return env.MI_SEDE_SETTINGS_ENABLED === 'true' && env.BACKEND_RUNTIME_MODE === 'staging' &&
    env.STAGING_SUPABASE_PROJECT_REF === 'vxikhdulhuvghfqeutnp' &&
    env.SUPABASE_URL === 'https://vxikhdulhuvghfqeutnp.supabase.co' &&
    env.RENDER_SERVICE_ID === 'srv-dahbs0dbedkc73a0kf4g';
}

export async function readMiSedeSettings(db, sedeId, {courtVersions=false}={}) {
  if (!validId(sedeId)) throw error(400, 'SEDE_ID_INVALID');
  const { rows } = await db.query('select revision,settings from public.sedes_mi_sede_settings where sede_id=$1', [sedeId]);
  const row = rows[0];
  const versions=courtVersions?Object.fromEntries((await db.query('select id,xmin::text as version from public.canchas where sede_id=$1',[sedeId])).rows.map(c=>[String(c.id),c.version])):null;
  return { ...(versions?{canchas_versions:versions}:{}), sede_id: sedeId, revision: row?.revision ?? 0, configured: Boolean(row), settings: row?.settings ?? {} };
}

// The venue lock serializes both first insertion and updates. The role is read
// and locked again inside this transaction, so revoked/foreign grants cannot
// survive an earlier HTTP authorization check.
export async function saveMiSedeSettings(pool, { sedeId, actorId, actorName, patch, env = process.env }) {
  if (!validId(sedeId) || typeof actorId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId)) throw error(400, 'SETTINGS_ACTOR_OR_SEDE_INVALID');
  const normalized = normalizeMiSedeSettingsPatch(patch);
  const audited=sedeOperationAuditEnabled(env);
  const playerPolicyChange=Object.hasOwn(normalized,'scoreboard_jugador_permitido');
  const locationChange=Object.hasOwn(normalized,'ubicacion_manual');
  const guardedChange=playerPolicyChange||locationChange||Object.hasOwn(normalized,'duraciones_predeterminadas')||Object.hasOwn(normalized,'canchas_visibilidad')||Object.hasOwn(normalized,'cobros_en_sede');
  if (guardedChange && env.BACKEND_RUNTIME_MODE !== 'staging') throw error(404,'NOT_FOUND');
  if(playerPolicyChange||locationChange)assertQaRuntime(backendRuntime(env),env);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows: roles } = await client.query('select role,sede_id from public.user_roles where user_id=$1 for share', [actorId]);
    const role = roles[0];
    if (!role || (role.role !== 'super_admin' && !(role.role === 'admin_club' && Number(role.sede_id) === sedeId))) throw error(403, 'MI_SEDE_SETTINGS_FORBIDDEN');
    const { rows: venues } = await client.query(`select id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 ${Object.hasOwn(normalized,'cobros_en_sede')?'for no key update':'for update'}`, [sedeId]);
    if (!venues[0]) throw error(404, 'SEDE_NOT_FOUND');
    const { rows: clock } = await client.query('select clock_timestamp() as now');
    if (guardedChange && (!(clock[0]?.now instanceof Date) && typeof clock[0]?.now !== 'string' || !Number.isFinite(new Date(clock[0]?.now).getTime()))) throw error(503,'SEDE_CLOCK_UNAVAILABLE');
    if ((guardedChange || altaLifecycleEnabled(env)) && !canAdministerSedeAlta(venues[0], { now: new Date(clock[0].now) })) throw error(409, 'VENUE_OWNED_ALTA_UNAVAILABLE');
    if(locationChange&&normalized.ubicacion_manual!==null){
      const venue=(await client.query('select latitud,longitud from public.sedes where id=$1',[sedeId])).rows[0];
      if(!pickPublicManualVenueLocation(normalized.ubicacion_manual,venue))throw error(409,'LOCATION_PROFILE_UNCONFIRMED');
    }
    if(normalized.cobros_en_sede?.activo===false&&(env.OUTBOUND_DELIVERY_ENABLED!=='true'||!hasExistingOnlinePayment(await manualPaymentVenue(client,sedeId))))throw error(409,'LAST_PAYMENT_METHOD_REQUIRED');
    const current = await readMiSedeSettings(client, sedeId);
    if (current.revision !== normalized.expected_revision) throw error(409, 'MI_SEDE_SETTINGS_REVISION_CONFLICT');
    if (current.revision >= 2147483647) throw error(409, 'MI_SEDE_SETTINGS_REVISION_EXHAUSTED');
    const { expected_revision,canchas_activar:activations=[], ...changes } = normalized;
    if (changes.duraciones_predeterminadas) {
      const {rows: catalog}=await client.query('select id,duracion_minutos,activo,deporte from public.sedes_duraciones where sede_id=$1 for share',[sedeId]);
      for(const [sport,minutes] of Object.entries(changes.duraciones_predeterminadas)) {
        const matching=catalog.filter(row=>Number(row.duracion_minutos)===minutes);
        const specific=matching.filter(row=>row.deporte===sport);
        const effective=specific.length?specific:matching.filter(row=>row.deporte==null);
        if(effective.length!==1||effective[0].activo!==true) throw error(409,'SEDE_DEFAULT_DURATION_UNAVAILABLE');
      }
    }
    if(changes.canchas_visibilidad) {
      const {rows:courts}=await client.query('select id,estado,xmin::text as visibility_version from public.canchas where sede_id=$1 order by id for update',[sedeId]);
      for(const intent of activations){const court=courts.find(c=>Number(c.id)===intent.id);if(!Object.hasOwn(changes.canchas_visibilidad,String(intent.id))||!court||court.estado!==intent.expected_estado||court.visibility_version!==intent.expected_version)throw error(409,'COURT_VISIBILITY_VERSION_CONFLICT');}
      const active=courts.filter(c=>c.estado!=='inactiva'||activations.some(v=>v.id===Number(c.id)));
      if(Object.keys(changes.canchas_visibilidad).some(id=>!courts.some(c=>String(c.id)===id)))throw error(409,'COURT_VISIBILITY_SCOPE_INVALID');
      // Visibility changes must leave one active court on every boundary date.
      // Inclusive civil intervals can only change coverage at start/end+one.
      const points=new Set(Object.values(changes.canchas_visibilidad).flatMap(r=>[r.desde,r.hasta]));
      if(!active.length||[...points].some(day=>active.every(c=>{const r=changes.canchas_visibilidad[String(c.id)];return r&&r.desde<=day&&day<=r.hasta;})))throw error(409,'LAST_VISIBLE_COURT_REQUIRED');
    }
    const settings = { ...current.settings, ...changes };
    const changedKeys=Object.keys(changes).filter(key=>!isDeepStrictEqual(changes[key],current.settings[key]));
    const noOp=audited&&changedKeys.length===0&&activations.length===0;
    if (noOp) {
      await client.query('commit');
      return { sede_id: sedeId, revision: current.revision, configured: current.configured, settings: current.settings };
    }
    const { rows } = await client.query(`insert into public.sedes_mi_sede_settings(sede_id,revision,settings,updated_by)
      values($1,$2,$3::jsonb,$4) on conflict(sede_id) do update
      set revision=excluded.revision,settings=excluded.settings,updated_by=excluded.updated_by,updated_at=clock_timestamp()
      returning revision,settings`, [sedeId, expected_revision + 1, JSON.stringify(settings), actorId]);
    for(const intent of activations)await client.query("update public.canchas set estado='activa',nombre=coalesce($3,nombre) where sede_id=$1 and id=$2 and estado='inactiva'",[sedeId,intent.id,intent.nombre??null]);
    if (audited) {
      await appendSedeOperationAudit(client, {
        sedeId,
        actor: { id: actorId, name: typeof actorName === 'string' && actorName.trim() ? actorName.trim().slice(0, 200) : null, rol: role.role },
        accion: 'mi_sede_settings:update',
        resumen: auditSummary('mi_sede_settings:update', [...changedKeys,...(activations.length?['canchas_activar']:[])]),
        revision: expected_revision + 1,
      });
    }
    await client.query('commit');
    return { sede_id: sedeId, revision: rows[0].revision, configured: true, settings: rows[0].settings };
  } catch (err) {
    try { await client.query('rollback'); } catch { /* Preserve the original error. */ }
    throw err;
  } finally {
    client.release();
  }
}
