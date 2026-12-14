import { normalizeMiSedeSettingsPatch } from './miSedeSettings.js';
import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
import { altaLifecycleEnabled } from './jefe26SedeLifecycle.js';

const error = (status, code) => Object.assign(new Error(code), { status, code });
const validId = value => Number.isSafeInteger(value) && value > 0;

export function miSedeSettingsEnabled(env = process.env) {
  return env.MI_SEDE_SETTINGS_ENABLED === 'true' && env.BACKEND_RUNTIME_MODE === 'staging' &&
    env.STAGING_SUPABASE_PROJECT_REF === 'vxikhdulhuvghfqeutnp' &&
    env.SUPABASE_URL === 'https://vxikhdulhuvghfqeutnp.supabase.co' &&
    env.RENDER_SERVICE_ID === 'srv-dahbs0dbedkc73a0kf4g';
}

export async function readMiSedeSettings(db, sedeId) {
  if (!validId(sedeId)) throw error(400, 'SEDE_ID_INVALID');
  const { rows } = await db.query('select revision,settings from public.sedes_mi_sede_settings where sede_id=$1', [sedeId]);
  const row = rows[0];
  return { sede_id: sedeId, revision: row?.revision ?? 0, configured: Boolean(row), settings: row?.settings ?? {} };
}

// The venue lock serializes both first insertion and updates. The role is read
// and locked again inside this transaction, so revoked/foreign grants cannot
// survive an earlier HTTP authorization check.
export async function saveMiSedeSettings(pool, { sedeId, actorId, patch, env = process.env }) {
  if (!validId(sedeId) || typeof actorId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId)) throw error(400, 'SETTINGS_ACTOR_OR_SEDE_INVALID');
  const normalized = normalizeMiSedeSettingsPatch(patch);
  if (Object.hasOwn(normalized,'duraciones_predeterminadas') && env.BACKEND_RUNTIME_MODE !== 'staging') throw error(404,'NOT_FOUND');
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows: roles } = await client.query('select role,sede_id from public.user_roles where user_id=$1 for share', [actorId]);
    const role = roles[0];
    if (!role || (role.role !== 'super_admin' && !(role.role === 'admin_club' && Number(role.sede_id) === sedeId))) throw error(403, 'MI_SEDE_SETTINGS_FORBIDDEN');
    const { rows: venues } = await client.query('select id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 for update', [sedeId]);
    if (!venues[0]) throw error(404, 'SEDE_NOT_FOUND');
    const { rows: clock } = await client.query('select clock_timestamp() as now');
    if (Object.hasOwn(normalized,'duraciones_predeterminadas') && (!(clock[0]?.now instanceof Date) && typeof clock[0]?.now !== 'string' || !Number.isFinite(new Date(clock[0]?.now).getTime()))) throw error(503,'SEDE_CLOCK_UNAVAILABLE');
    if ((Object.hasOwn(normalized,'duraciones_predeterminadas') || altaLifecycleEnabled(env)) && !canAdministerSedeAlta(venues[0], { now: new Date(clock[0].now) })) throw error(409, 'VENUE_OWNED_ALTA_UNAVAILABLE');
    const current = await readMiSedeSettings(client, sedeId);
    if (current.revision !== normalized.expected_revision) throw error(409, 'MI_SEDE_SETTINGS_REVISION_CONFLICT');
    if (current.revision >= 2147483647) throw error(409, 'MI_SEDE_SETTINGS_REVISION_EXHAUSTED');
    const { expected_revision, ...changes } = normalized;
    if (changes.duraciones_predeterminadas) {
      const {rows: catalog}=await client.query('select id,duracion_minutos,activo,deporte from public.sedes_duraciones where sede_id=$1 for share',[sedeId]);
      for(const [sport,minutes] of Object.entries(changes.duraciones_predeterminadas)) {
        const matching=catalog.filter(row=>Number(row.duracion_minutos)===minutes);
        const specific=matching.filter(row=>row.deporte===sport);
        const effective=specific.length?specific:matching.filter(row=>row.deporte==null);
        if(effective.length!==1||effective[0].activo!==true) throw error(409,'SEDE_DEFAULT_DURATION_UNAVAILABLE');
      }
    }
    const settings = { ...current.settings, ...changes };
    const { rows } = await client.query(`insert into public.sedes_mi_sede_settings(sede_id,revision,settings,updated_by)
      values($1,$2,$3::jsonb,$4) on conflict(sede_id) do update
      set revision=excluded.revision,settings=excluded.settings,updated_by=excluded.updated_by,updated_at=clock_timestamp()
      returning revision,settings`, [sedeId, expected_revision + 1, JSON.stringify(settings), actorId]);
    await client.query('commit');
    return { sede_id: sedeId, revision: rows[0].revision, configured: true, settings: rows[0].settings };
  } catch (err) {
    try { await client.query('rollback'); } catch { /* Preserve the original error. */ }
    throw err;
  } finally {
    client.release();
  }
}
