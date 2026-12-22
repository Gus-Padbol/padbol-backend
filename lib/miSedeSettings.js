import {normalizeManualPayments} from './miSedeManualPayments.js';
import {validateCanchaNombreVisible} from './canchaDeporteCustom.js';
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
      Object.keys(raw).some(key => !['expected_revision', 'cancelacion', 'pico', 'duraciones_predeterminadas', 'canchas_visibilidad','canchas_activar','cobros_en_sede','scoreboard_jugador_permitido','ubicacion_manual'].includes(key)) ||
      !['cancelacion', 'pico', 'duraciones_predeterminadas', 'canchas_visibilidad','cobros_en_sede','scoreboard_jugador_permitido','ubicacion_manual'].some(key => Object.hasOwn(raw, key))) throw invalid();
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
  if (Object.hasOwn(raw,'canchas_visibilidad')) {
    const rules=raw.canchas_visibilidad;
    if(!object(rules)||Object.keys(rules).length>100)throw invalid();
    result.canchas_visibilidad={};
    for(const [id,rule] of Object.entries(rules)) {
      if(!/^[1-9]\d*$/.test(id)||!Number.isSafeInteger(Number(id))||!exactKeys(rule,['desde','hasta','motivo'])||!['Torneo','Mantenimiento','Evento privado','Otro'].includes(rule.motivo))throw invalid();
      for(const value of [rule.desde,rule.hasta])if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!DateTime.fromISO(value,{zone:'UTC'}).isValid)throw invalid();
      if(rule.desde>rule.hasta)throw invalid();
      result.canchas_visibilidad[id]={desde:rule.desde,hasta:rule.hasta,motivo:rule.motivo};
    }
  }
  if(Object.hasOwn(raw,'canchas_activar')){
    const values=raw.canchas_activar;
    if(!Object.hasOwn(raw,'canchas_visibilidad')||!Array.isArray(values)||values.length>100||new Set(values.map(v=>v?.id)).size!==values.length)throw invalid();
    result.canchas_activar=values.map(v=>{if(!object(v)||!['id','expected_estado','expected_version'].every(k=>Object.hasOwn(v,k))||Object.keys(v).some(k=>!['id','expected_estado','expected_version','nombre'].includes(k))||!Number.isSafeInteger(v.id)||v.id<1||v.expected_estado!=='inactiva'||typeof v.expected_version!=='string'||!/^\d{1,10}$/.test(v.expected_version))throw invalid();if(Object.hasOwn(v,'nombre')){const name=validateCanchaNombreVisible(v.nombre,{required:true});if(!name.ok)throw invalid();return {...v,nombre:name.nombre};}return {...v};});
  }
  if(Object.hasOwn(raw,'cobros_en_sede'))result.cobros_en_sede=normalizeManualPayments(raw.cobros_en_sede);
  if(Object.hasOwn(raw,'scoreboard_jugador_permitido')){if(typeof raw.scoreboard_jugador_permitido!=='boolean')throw invalid();result.scoreboard_jugador_permitido=raw.scoreboard_jugador_permitido;}
  if(Object.hasOwn(raw,'ubicacion_manual'))result.ubicacion_manual=normalizeManualVenueLocation(raw.ubicacion_manual);
  return result;
}

export function normalizeManualVenueLocation(value) {
  if(value===null)return null;
  if(!exactKeys(value,['latitud','longitud','indicaciones'])||
    !Number.isFinite(value.latitud)||Math.abs(value.latitud)>90||
    !Number.isFinite(value.longitud)||Math.abs(value.longitud)>180||
    typeof value.indicaciones!=='string'||value.indicaciones.length>240||/[\u0000-\u001f\u007f]/.test(value.indicaciones))throw invalid();
  return {latitud:value.latitud,longitud:value.longitud,indicaciones:value.indicaciones.trim()};
}

// Saved directions describe one exact pin. A later profile edit cannot publish
// stale instructions or arbitrary settings through the public venue profile.
export function pickPublicManualVenueLocation(value,venue) {
  if(venue?.latitud==null||venue?.longitud==null)return null;
  try {
    const point=normalizeManualVenueLocation(value);
    return point&&Number.isFinite(Number(venue.latitud))&&Number.isFinite(Number(venue.longitud))&&
      Math.abs(point.latitud-Number(venue.latitud))<=1e-6&&Math.abs(point.longitud-Number(venue.longitud))<=1e-6?point:null;
  } catch{return null;}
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
