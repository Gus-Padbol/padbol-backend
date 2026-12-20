import { validateTournamentDates } from './tournamentDates.js';
import { validateRosterMode } from '../nationalTeamLineup.js';
import { resolvePartidoSportFormat } from '../partidoSportFormat.js';

function optionalMoney(value, field) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw Object.assign(new Error(`${field} inválido`), { status: 400, code: 'TOURNAMENT_MONEY_INVALID' });
  }
  return n;
}

function optionalCapacity(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 2) {
    throw Object.assign(new Error('La capacidad debe ser un entero de al menos 2.'), { status: 400, code: 'TOURNAMENT_CAPACITY_INVALID' });
  }
  return n;
}

function optionalOpeningDate(value) {
  if (value == null || value === '') return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw Object.assign(new Error('Fecha de apertura de inscripción inválida'), { status: 400, code: 'TOURNAMENT_OPENING_DATE_INVALID' });
  }
  return date.toISOString();
}

function optionalText(value, max = 500) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) throw Object.assign(new Error('Texto de premios demasiado largo'), { status: 400, code: 'TOURNAMENT_PRIZES_INVALID' });
  return text;
}

// Mirror the existing UI contract (src/constants/torneoCategoria.js and
// src/constants/torneoCategoriasEdad.js); the backend has no separate enum today.
const TORNEO_CATEGORIAS = new Set([
  'Libre', 'Elite', '1ra', '2da', '3ra', '4ta', '5ta', '6ta', 'Femenino', 'Mixto',
]);
const TORNEO_CATEGORIAS_EDAD = new Set([
  'u13', 'u15', 'u17', 'open', 'master_50', 'sub_18', 'master_40',
]);

function isOmitted(value) {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

function invalidField(field, code) {
  return Object.assign(new Error(`${field} inválida`), { status: 400, code });
}

function optionalEnum(value, allowed, field, code) {
  if (isOmitted(value)) return undefined;
  if (typeof value !== 'string') throw invalidField(field, code);
  const normalized = value.trim();
  if (!allowed.has(normalized)) throw invalidField(field, code);
  return normalized;
}

function requiredGroupInteger(value, field, min) {
  if (isOmitted(value)) {
    throw Object.assign(new Error(`${field} es obligatorio para grupos_knockout`), { status: 400, code: 'TOURNAMENT_GROUP_FIELDS_INVALID' });
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw Object.assign(new Error(`${field} inválido`), { status: 400, code: 'TOURNAMENT_GROUP_FIELDS_INVALID' });
  }
  const n = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isSafeInteger(n) || n < min) {
    throw Object.assign(new Error(`${field} inválido`), { status: 400, code: 'TOURNAMENT_GROUP_FIELDS_INVALID' });
  }
  return n;
}

function optionalGroupFields(body) {
  const keys = ['equipos_por_grupo', 'clasificados_por_grupo', 'mejores_terceros_clasificados'];
  const present = keys.filter(key => !isOmitted(body[key]));
  if (present.length === 0) return {};
  if (String(body.tipo_torneo || '').trim() !== 'grupos_knockout') {
    throw Object.assign(new Error('Los campos de grupos sólo aplican a grupos_knockout'), { status: 400, code: 'TOURNAMENT_GROUP_FORMAT_INVALID' });
  }
  if (present.length !== keys.length) {
    throw Object.assign(new Error('Los tres campos de grupos deben enviarse juntos'), { status: 400, code: 'TOURNAMENT_GROUP_FIELDS_INVALID' });
  }
  const equiposPorGrupo = requiredGroupInteger(body.equipos_por_grupo, 'Equipos por grupo', 2);
  const clasificadosPorGrupo = requiredGroupInteger(body.clasificados_por_grupo, 'Clasificados por grupo', 1);
  if (clasificadosPorGrupo > equiposPorGrupo) {
    throw Object.assign(new Error('Los clasificados por grupo no pueden superar los equipos por grupo'), { status: 400, code: 'TOURNAMENT_GROUP_FIELDS_INVALID' });
  }
  const mejoresTerceros = requiredGroupInteger(body.mejores_terceros_clasificados, 'Mejores terceros clasificados', 0);
  return {
    equipos_por_grupo: equiposPorGrupo,
    clasificados_por_grupo: clasificadosPorGrupo,
    mejores_terceros_clasificados: mejoresTerceros,
  };
}

/** Preserve create fields and persist the inscription money/capacity/opening/prizes contract. */
export function buildCrearTorneoPayload(body, authUserId) {
  validateTournamentDates(body);
  const format = resolvePartidoSportFormat({ deporte: body.deporte, formato_equipo: body.formato_equipo });
  const sedeId = body.sede_id == null || body.sede_id === '' ? null : Number(body.sede_id);
  if (sedeId != null && (!Number.isSafeInteger(sedeId) || sedeId <= 0)) {
    throw Object.assign(new Error('Sede inválida'), { status: 400 });
  }
  if (body.es_multisede === true && sedeId != null) {
    throw Object.assign(new Error('Un torneo multisede no puede tener una sede única'), { status: 400 });
  }
  const categoria = optionalEnum(body.categoria, TORNEO_CATEGORIAS, 'Categoría', 'TOURNAMENT_CATEGORY_INVALID');
  const division = optionalEnum(body.tipo_competencia, new Set(['masculino', 'femenino', 'mixto']), 'División', 'TOURNAMENT_DIVISION_INVALID');
  const moneda = optionalEnum(body.inscripcion_moneda, new Set(['ARS','USD','EUR']), 'Moneda', 'TOURNAMENT_CURRENCY_INVALID');
  const categoriaEdad = optionalEnum(body.categoria_edad, TORNEO_CATEGORIAS_EDAD, 'Categoría de edad', 'TOURNAMENT_AGE_CATEGORY_INVALID');
  const grupos = optionalGroupFields(body);
  const continente = optionalEnum(body.continente_sede, new Set(['america','europa','oriente_medio','africa','asia','oceania']), 'Continente', 'TOURNAMENT_CONTINENT_INVALID');
  return {
    nombre: body.nombre,
    ...(continente !== undefined ? { continente_sede: continente } : {}),
    modalidad_plantel: validateRosterMode(body),
    sede_id: sedeId,
    nivel_torneo: body.nivel_torneo,
    tipo_torneo: body.tipo_torneo,
    ...(categoria !== undefined ? { categoria } : {}),
    ...(division !== undefined ? { tipo_competencia: division } : {}),
    ...(categoriaEdad !== undefined ? { categoria_edad: categoriaEdad } : {}),
    ...grupos,
    estado: 'planificacion',
    fecha_inicio: body.fecha_inicio,
    fecha_fin: body.fecha_fin,
    cantidad_equipos: body.cantidad_equipos,
    ...(moneda !== undefined ? {inscripcion_moneda: moneda} : {}),
    inscripcion_monto: optionalMoney(body.inscripcion_monto, 'Monto de inscripción'),
    cupos_maximos: optionalCapacity(body.cupos_maximos),
    premios_descripcion: optionalText(body.premios_descripcion),
    fecha_apertura_inscripcion: optionalOpeningDate(body.fecha_apertura_inscripcion),
    es_multisede: body.es_multisede,
    created_by: authUserId,
    deporte: format.deporte,
    formato_equipo: format.formato_juego === '1v1' ? 'singles' : 'dobles',
  };
}
