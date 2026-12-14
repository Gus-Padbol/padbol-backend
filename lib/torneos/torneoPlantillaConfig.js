import crypto from 'node:crypto';

/** Configuration only: no name, dates, participants, payments or results. */
export const TORNEO_PLANTILLA_CONFIG_FIELDS = Object.freeze({
  continente_sede: { type: 'enum', values: ['america', 'europa', 'oriente_medio', 'africa', 'asia', 'oceania'] },
  deporte: { type: 'enum', values: ['padbol', 'padel', 'pickleball', 'tenis'] },
  formato_equipo: { type: 'enum', values: ['singles', 'dobles'] },
  modalidad_plantel: { type: 'enum', values: ['dobles', 'selecciones'] },
  nivel_torneo: { type: 'text', max: 64 },
  categoria: { type: 'text', max: 64 },
  categoria_edad: { type: 'text', max: 64 },
  tipo_torneo: { type: 'enum', values: ['round_robin', 'knockout', 'grupos_knockout'] },
  equipos_por_grupo: { type: 'integer', min: 2, max: 128 },
  clasificados_por_grupo: { type: 'integer', min: 1, max: 128 },
  mejores_terceros_clasificados: { type: 'integer', min: 0, max: 128 },
  inscripcion_monto: { type: 'money' },
  cupos_maximos: { type: 'integer', min: 2, max: 512 },
  cantidad_equipos: { type: 'integer', min: 2, max: 512 },
  premios_descripcion: { type: 'text', max: 500 },
});

export function templateError(message, code = 'TEMPLATE_INVALID') {
  return Object.assign(new Error(message), { status: 400, code });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

export function normalizeTorneoPlantillaName(value) {
  const name = String(value ?? '').trim();
  if (!name) throw templateError('El nombre de la plantilla es obligatorio.', 'TEMPLATE_NAME_REQUIRED');
  if (name.length > 120) throw templateError('El nombre de la plantilla es demasiado largo.', 'TEMPLATE_NAME_TOO_LONG');
  return name;
}

export function normalizeTorneoPlantillaConfig(input) {
  if (!isPlainObject(input)) throw templateError('La configuración debe ser un objeto.', 'TEMPLATE_CONFIG_INVALID');
  const unknown = Object.keys(input).filter((key) => !Object.hasOwn(TORNEO_PLANTILLA_CONFIG_FIELDS, key));
  if (unknown.length) {
    throw templateError(`Campos de configuración no permitidos: ${unknown.join(', ')}.`, 'TEMPLATE_CONFIG_FIELD_UNKNOWN');
  }
  const out = {};
  for (const [key, spec] of Object.entries(TORNEO_PLANTILLA_CONFIG_FIELDS)) {
    if (!Object.hasOwn(input, key)) continue;
    const raw = input[key];
    if (raw == null || (typeof raw === 'string' && raw.trim() === '')) continue;
    if (spec.type === 'text') {
      const value = String(raw).trim();
      if (!value || value.length > spec.max) throw templateError(`Configuración inválida: ${key}.`, 'TEMPLATE_CONFIG_INVALID');
      out[key] = value;
    } else if (spec.type === 'enum') {
      const value = String(raw).trim().toLowerCase();
      if (!spec.values.includes(value)) throw templateError(`Configuración inválida: ${key}.`, 'TEMPLATE_CONFIG_INVALID');
      out[key] = value;
    } else if (spec.type === 'integer') {
      const value = Number(raw);
      if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max) throw templateError(`Configuración inválida: ${key}.`, 'TEMPLATE_CONFIG_INVALID');
      out[key] = value;
    } else if (spec.type === 'money') {
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) throw templateError(`Configuración inválida: ${key}.`, 'TEMPLATE_CONFIG_INVALID');
      out[key] = value;
    }
  }
  const groupFields = ['equipos_por_grupo', 'clasificados_por_grupo', 'mejores_terceros_clasificados'];
  const groupPresent = groupFields.filter((key) => Object.hasOwn(out, key));
  if (out.tipo_torneo === 'grupos_knockout') {
    if (groupPresent.length !== groupFields.length) throw templateError('Faltan campos de grupos para el formato grupos_knockout.', 'TEMPLATE_CONFIG_INVALID');
    if (out.clasificados_por_grupo > out.equipos_por_grupo) throw templateError('Los clasificados por grupo no pueden superar los equipos por grupo.', 'TEMPLATE_CONFIG_INVALID');
  } else if (groupPresent.length) {
    throw templateError('Los campos de grupos sólo aplican a grupos_knockout.', 'TEMPLATE_CONFIG_INVALID');
  }
  if (!Object.keys(out).length) throw templateError('La plantilla no tiene configuración guardable.', 'TEMPLATE_CONFIG_EMPTY');
  return out;
}

export function torneoPlantillaConfigFromRow(row = {}) {
  const raw = {};
  for (const key of Object.keys(TORNEO_PLANTILLA_CONFIG_FIELDS)) {
    if (row.tipo_torneo !== 'grupos_knockout' && ['equipos_por_grupo','clasificados_por_grupo','mejores_terceros_clasificados'].includes(key)) continue;
    if (row[key] != null && row[key] !== '') raw[key] = row[key];
  }
  return normalizeTorneoPlantillaConfig(raw);
}

export function hashTorneoPlantillaPayload(nombre, config) {
  const sorted = Object.keys(config || {}).sort().reduce((acc, key) => {
    acc[key] = config[key];
    return acc;
  }, {});
  return crypto.createHash('sha256').update(JSON.stringify({ nombre, config: sorted })).digest('hex');
}
