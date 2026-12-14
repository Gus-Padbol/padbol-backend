import {
  hashTorneoPlantillaPayload,
  normalizeTorneoPlantillaConfig,
  torneoPlantillaConfigFromRow,
} from './torneoPlantillaConfig.js';

const TABLE = 'torneo_plantillas';
const TEMPLATE_SELECT = 'id,nombre,config,created_at,updated_at';
const REPEAT_SELECT = [
  'id', 'nombre', 'sede_id', 'continente_sede', 'deporte', 'formato_equipo',
  'modalidad_plantel', 'nivel_torneo', 'categoria', 'categoria_edad', 'tipo_torneo',
  'equipos_por_grupo', 'clasificados_por_grupo', 'mejores_terceros_clasificados',
  'inscripcion_monto', 'cupos_maximos', 'cantidad_equipos', 'premios_descripcion',
].join(', ');

function safeConfig(value) {
  return normalizeTorneoPlantillaConfig(value);
}

function templateFromRow(row) {
  return {
    id: Number(row.id),
    nombre: String(row.nombre || ''),
    config: safeConfig(row.config),
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

export function createTorneoPlantillaRepository({ db }) {
  if (!db?.from) throw new Error('TEMPLATE_DATABASE_UNAVAILABLE');

  async function findIdempotent({ sedeId, createdBy, idempotencyKey }) {
    const { data, error } = await db
      .from(TABLE)
      .select(`${TEMPLATE_SELECT},request_hash`)
      .eq('sede_id', sedeId)
      .eq('created_by', createdBy)
      .eq('idempotency_key', idempotencyKey)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return { plantilla: templateFromRow(data), requestHash: String(data.request_hash || '') };
  }

  return {
    async list({ sedeId }) {
      const { data, error } = await db
        .from(TABLE)
        .select(TEMPLATE_SELECT)
        .eq('sede_id', sedeId)
        .is('deleted_at', null)
        .order('updated_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data || []).map(templateFromRow);
    },

    findIdempotent,

    async create({ sedeId, createdBy, nombre, config, idempotencyKey, requestHash }) {
      const { data, error } = await db.from(TABLE).insert([{
        sede_id: sedeId,
        created_by: createdBy,
        nombre,
        config,
        idempotency_key: idempotencyKey,
        request_hash: requestHash,
      }]).select(TEMPLATE_SELECT).single();
      if (error) {
        if (error.code === '23505') {
          const existing = await findIdempotent({ sedeId, createdBy, idempotencyKey });
          if (!existing) throw error;
          return { plantilla: existing.plantilla, requestHash: existing.requestHash, idempotent: true };
        }
        throw error;
      }
      return { plantilla: templateFromRow(data), requestHash, idempotent: false };
    },

    async softDelete({ sedeId, plantillaId }) {
      const now = new Date().toISOString();
      const { data, error } = await db
        .from(TABLE)
        .update({ deleted_at: now, updated_at: now })
        .eq('id', plantillaId)
        .eq('sede_id', sedeId)
        .is('deleted_at', null)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      return Boolean(data);
    },

    async getRepeatSource({ sedeId, torneoId }) {
      const { data, error } = await db
        .from('torneos')
        .select(REPEAT_SELECT)
        .eq('id', torneoId)
        .eq('sede_id', sedeId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        source: { id: Number(data.id), nombre: String(data.nombre || '') },
        config: torneoPlantillaConfigFromRow(data),
      };
    },
  };
}
