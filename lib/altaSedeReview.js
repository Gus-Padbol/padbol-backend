import { altaSedeReviewDto } from './altaSedeDto.js';
/** Read-only CRM queries. Authorization happens before any query; no raw SQL errors leave routes. */
export function createAltaSedeReview({ pool, authorize } = {}) {
  if(typeof pool?.query!=='function'||typeof authorize!=='function') throw new TypeError('Explicit review bindings required');
  const fields=`s.id,s.nombre,s.pais,s.ciudad,s.direccion,s.cantidad_canchas,s.alta_estado,s.alta_en,s.provisoria_hasta,p.titular_nombre,p.titular_email,p.titular_telefono,s.numero_licencia,s.horario_apertura,s.horario_cierre,s.precio_por_reserva,s.precio_60min,s.precio_90min,s.precio_120min,s.whatsapp_contacto,s.habilitada_en,s.revocada_en,p.motivo_revocacion`;
  const source=`public.sedes s JOIN public.sedes_altas_privadas p ON p.sede_id=s.id`;
  const map=row=>altaSedeReviewDto({...row,estado:row.alta_estado});
  async function allowed(principal) { return await authorize({principal,action:'review',alta:null})===true; }
  return {
    async list({principal,before,limit=25,estado='provisoria'}={}) {
      if(!await allowed(principal)) return {ok:false,status:403};
      if(!['provisoria','habilitada','revocada','suspendida'].includes(estado)) return {ok:false,status:400};
      const count=Number(limit);const cursor=before==null||before===''?null:String(before);
      if(!Number.isSafeInteger(count)||count<1||count>100||(cursor!==null&&!/^[1-9][0-9]{0,18}$/.test(cursor))) return {ok:false,status:400};
      const {rows}=await pool.query(`SELECT ${fields} FROM ${source} WHERE s.alta_estado=$1 AND ($2::bigint IS NULL OR s.id<$2::bigint) ORDER BY s.id DESC LIMIT $3`,[estado,cursor,count+1]);
      const page=rows.slice(0,count);return {ok:true,altas:page.map(map),next:rows.length>count?String(page.at(-1).id):null};
    },
    async detail({principal,id}={}) {
      if(!await allowed(principal)) return {ok:false,status:403};
      if(!/^[1-9][0-9]{0,18}$/.test(String(id)))return {ok:false,status:400};
      const {rows}=await pool.query(`SELECT ${fields} FROM ${source} WHERE s.id=$1 AND s.alta_estado IS NOT NULL`,[String(id)]);
      return rows[0]?{ok:true,alta:map(rows[0])}:{ok:false,status:404};
    },
  };
}
