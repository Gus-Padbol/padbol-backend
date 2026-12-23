import {
  hashTorneoPlantillaPayload,
  normalizeTorneoPlantillaConfig,
  torneoPlantillaConfigFromRow,
} from './torneoPlantillaConfig.js';
import { sedeOperationAuditEnabled } from '../sedeOperationAudit.js';

const TABLE = 'torneo_plantillas';
const TEMPLATE_SELECT = 'id,nombre,config,created_at,updated_at';
const REPEAT_SELECT = [
  'id', 'nombre', 'sede_id', 'continente_sede', 'deporte', 'formato_equipo',
  'modalidad_plantel', 'nivel_torneo', 'categoria', 'tipo_competencia', 'categoria_edad', 'tipo_torneo',
  'equipos_por_grupo', 'clasificados_por_grupo', 'mejores_terceros_clasificados',
  'inscripcion_monto', 'inscripcion_moneda', 'cupos_maximos', 'cantidad_equipos', 'premios_descripcion',
].join(', ');

function safeConfig(value,options) {
  return normalizeTorneoPlantillaConfig(value,options);
}

function templateFromRow(row,options) {
  return {
    id: Number(row.id),
    nombre: String(row.nombre || ''),
    config: safeConfig(row.config,options),
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

export function createTorneoPlantillaRepository({ db, qaExtras=false, qaPool=null, env=process.env, auditStore=null }) {
  if (!db?.from) throw new Error('TEMPLATE_DATABASE_UNAVAILABLE');

  if(qaExtras&&!qaPool?.query) throw new Error('TEMPLATE_QA_DATABASE_UNAVAILABLE');
  const options={qaExtras};
  async function scopedConfig(sedeId,config,strict=false) {
    const safe=normalizeTorneoPlantillaConfig(config,options);
    if(!qaExtras||!safe.calendario_qa?.cancha_ids.length)return safe;
    const {data,error}=await db.from('canchas').select('id,deporte,estado').eq('sede_id',sedeId).in('id',safe.calendario_qa.cancha_ids);
    if(error)throw error;
    const valid=safe.calendario_qa.cancha_ids.filter(id=>(data||[]).some(row=>Number(row.id)===id&&row.estado==='activa'&&row.deporte===safe.deporte));
    if(strict&&valid.length!==safe.calendario_qa.cancha_ids.length)throw Object.assign(new Error('Canchas ajenas o no disponibles.'),{status:400,code:'TEMPLATE_COURTS_NOT_OWNED'});
    return {...safe,calendario_qa:{...safe.calendario_qa,cancha_ids:valid}};
  }
  async function scopedTemplate(row,sedeId){const value=templateFromRow(row,options);return {...value,config:await scopedConfig(sedeId,value.config)};}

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
    return { plantilla: await scopedTemplate(data,sedeId), requestHash: String(data.request_hash || '') };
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
      return Promise.all((data || []).map(row=>scopedTemplate(row,sedeId)));
    },

    findIdempotent,

    async create({ sedeId, createdBy, nombre, config, idempotencyKey, requestHash, actorName = null }) {
      if(sedeOperationAuditEnabled(env)){
        // Store validates courts + projects the final DTO inside the transaction.
        if(!auditStore?.create)throw Object.assign(new Error('QA_AUDIT_POOL_UNAVAILABLE'),{status:503,code:'QA_AUDIT_POOL_UNAVAILABLE'});
        return auditStore.create({ sedeId, actorId: createdBy, actorName, nombre, config, idempotencyKey, requestHash, env });
      }
      config=await scopedConfig(sedeId,config,true);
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
      return { plantilla: await scopedTemplate(data,sedeId), requestHash, idempotent: false };
    },

    async softDelete({ sedeId, plantillaId, actorName = null, actorId = null }) {
      if(sedeOperationAuditEnabled(env)){
        if(!auditStore?.softDelete)throw Object.assign(new Error('QA_AUDIT_POOL_UNAVAILABLE'),{status:503,code:'QA_AUDIT_POOL_UNAVAILABLE'});
        return auditStore.softDelete({ sedeId, actorId, actorName, plantillaId, env });
      }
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
      let config=torneoPlantillaConfigFromRow(data,options);
      if(qaExtras){
        const {rows}=await qaPool.query(`select c.cancha_ids,c.hora_primer_partido,c.bloquear_agenda,c.modo,p.config as promotion
          from public.torneos t left join public.torneo_calendar_qa c on c.torneo_id=t.id
          left join public.torneo_promotion_config_qa p on p.torneo_id=t.id and p.sede_id=t.sede_id
          where t.id=$1 and t.sede_id=$2`,[torneoId,sedeId]);
        if(rows.length!==1)throw new Error('TEMPLATE_QA_SOURCE_UNAVAILABLE');
        const row=rows[0],extras={};
        if(row.modo!=null){extras.qa_modo=row.modo;extras.calendario_qa={cancha_ids:(row.cancha_ids||[]).map(Number),hora_primer_partido:String(row.hora_primer_partido).slice(0,5),bloquear_agenda:row.bloquear_agenda,modo:row.modo};}
        if(row.promotion!=null)extras.difusion=row.promotion;
        config=await scopedConfig(sedeId,{...config,...extras});
      }
      return {source:{id:Number(data.id),nombre:String(data.nombre||'')},config};
    },
  };
}
