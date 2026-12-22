import { miSedeSettingsEnabled } from './miSedeSettingsStore.js';
import { resolveMiSedePeakPrice } from './miSedeSettings.js';

export async function resolveStoredMiSedePeakPrice(db, { sedeId, slotInicio, timezone, deporte, duracion, env = process.env }) {
  if (!miSedeSettingsEnabled(env) || !slotInicio) return null;
  try {
    const { data, error } = await db.from('sedes_mi_sede_settings').select('revision,settings').eq('sede_id', sedeId).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    if (!Number.isInteger(data.revision) || data.revision <= 0 || !data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) throw new Error('Invalid stored settings');
    const precio = resolveMiSedePeakPrice(data.settings.pico, { slotInicio, timezone, deporte, duracion });
    return precio == null ? null : { precio, settings_revision: data.revision };
  } catch (cause) {
    throw Object.assign(new Error('No se pudo confirmar la tarifa del horario'), { status: 503, code: 'MI_SEDE_PRICE_UNAVAILABLE', cause });
  }
}
