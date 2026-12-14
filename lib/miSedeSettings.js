import { DateTime } from 'luxon';
import { normalizeSlotInicio } from '../src/pricing/slotInicio.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const hhmm = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const sports = new Set(['padbol', 'padel', 'tenis', 'pickleball', 'custom']);
const invalid = () => Object.assign(new Error('Configuración de Mi Sede inválida'), { status: 400, code: 'MI_SEDE_SETTINGS_INVALID' });

// Defaults never imply that a policy was saved. Only explicitly supplied groups
// are normalized; storage and readback retain their configured/absent distinction.
export function normalizeMiSedeSettingsPatch(raw) {
  if (!object(raw) || !Number.isSafeInteger(raw.expected_revision) || raw.expected_revision < 0 ||
      Object.keys(raw).some(key => !['expected_revision', 'cancelacion', 'pico', 'duraciones_predeterminadas'].includes(key)) ||
      !['cancelacion', 'pico', 'duraciones_predeterminadas'].some(key => Object.hasOwn(raw, key))) throw invalid();
  const result = { expected_revision: raw.expected_revision };
  if (Object.hasOwn(raw, 'cancelacion')) {
    const value = raw.cancelacion;
    if (!exactKeys(value, ['activo', 'horas']) || typeof value.activo !== 'boolean' ||
        !Number.isInteger(value.horas) || value.horas < 0 || value.horas > 168) throw invalid();
    result.cancelacion = { activo: value.activo, horas: value.horas };
  }
  if (Object.hasOwn(raw, 'pico')) {
    const value = raw.pico;
    if (!exactKeys(value, ['activo', 'desde', 'hasta', 'precios']) || typeof value.activo !== 'boolean' ||
        !hhmm(value.desde) || !hhmm(value.hasta) || value.desde >= value.hasta || !object(value.precios)) throw invalid();
    const precios = {};
    for (const [sport, amounts] of Object.entries(value.precios)) {
      if (!sports.has(sport) || !object(amounts) || Object.keys(amounts).length > 226) throw invalid();
      precios[sport] = {};
      for (const [duration, amount] of Object.entries(amounts)) {
        if (!/^[1-9]\d{1,2}$/.test(duration) || Number(duration) < 15 || Number(duration) > 240 ||
            !Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000_000) throw invalid();
        precios[sport][duration] = amount;
      }
    }
    if (value.activo && !Object.values(precios).some(amounts => Object.keys(amounts).length)) throw invalid();
    result.pico = { activo: value.activo, desde: value.desde, hasta: value.hasta, precios };
  }
  if (Object.hasOwn(raw, 'duraciones_predeterminadas')) {
    const values=raw.duraciones_predeterminadas;
    if (!object(values) || Object.keys(values).length>sports.size) throw invalid();
    result.duraciones_predeterminadas={};
    for(const [sport,minutes] of Object.entries(values)) {
      if(!sports.has(sport)||!Number.isSafeInteger(minutes)||minutes<15||minutes>480) throw invalid();
      result.duraciones_predeterminadas[sport]=minutes;
    }
  }
  return result;
}

// Canonical slot normalization rejects DST gaps/ambiguities. Prices use the
// venue's local clock; the end boundary is excluded. Zero is an explicit price.
export function resolveMiSedePeakPrice(pico, { slotInicio, timezone, deporte, duracion }) {
  if (!pico || pico.activo !== true || slotInicio == null) return null;
  const normalized = normalizeMiSedeSettingsPatch({ expected_revision: 0, pico }).pico;
  const instant = normalizeSlotInicio(slotInicio, timezone);
  if (!instant) return null;
  const time = DateTime.fromISO(instant).setZone(timezone).toFormat('HH:mm');
  if (time < normalized.desde || time >= normalized.hasta) return null;
  const prices = normalized.precios[deporte];
  return prices && Object.hasOwn(prices, String(duracion)) ? prices[String(duracion)] : null;
}

export function miSedeCancellationAllowed(policy, hoursUntilStart) {
  if (policy == null) return true; // Preserve existing eligibility when unconfigured.
  const normalized = normalizeMiSedeSettingsPatch({ expected_revision: 0, cancelacion: policy }).cancelacion;
  return Number.isFinite(hoursUntilStart) && hoursUntilStart > 0 && normalized.activo && hoursUntilStart >= normalized.horas;
}
