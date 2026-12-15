import {readCompetitionRequestContextQa} from './competitionRequestContextQa.js';
import {lockQaFipaTournament} from './torneos/qaFipaGate.js';
import {createHash} from 'node:crypto';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export const transitions=Object.freeze({
 fipa:{pendiente:['en_revision','cambios_pedidos','aprobada','rechazada'],en_revision:['cambios_pedidos','aprobada','rechazada'],cambios_pedidos:[],aprobada:[],rechazada:[]},
 postulacion:{nueva:['en_evaluacion','aprobada','no_esta_vez'],en_evaluacion:['aprobada','no_esta_vez'],aprobada:[],no_esta_vez:[]},
});
export function normalizeCompetitionRequest(body){
 if(!body||typeof body!=='object'||Array.isArray(body))throw fail(400,'REQUEST_INVALID');
 const allowed=['tipo','sede_id','torneo_id','nombre','desde','hasta','tipo_evento','canchas','infraestructura','experiencia','mensaje'];
 if(Object.keys(body).some(k=>!allowed.includes(k)))throw fail(400,'REQUEST_FIELD_UNKNOWN');
 if(!['fipa','postulacion'].includes(body.tipo))throw fail(400,'REQUEST_TYPE_INVALID');
 const positive=v=>/^[1-9]\d*$/.test(String(v))&&Number.isSafeInteger(Number(v));
 if(!positive(body.sede_id)||body.tipo==='fipa'&&!positive(body.torneo_id))throw fail(400,'REQUEST_SOURCE_INVALID');
 const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T12:00:00Z'))&&new Date(v+'T12:00:00Z').toISOString().slice(0,10)===v;
 if(!date(body.desde)||!date(body.hasta)||body.hasta<body.desde)throw fail(400,'REQUEST_DATES_INVALID');
 const text=(v,max)=>{if(typeof v!=='string'||v.length>max)throw fail(400,'REQUEST_TEXT_INVALID');return v.trim();};
 const list=v=>{if(!Array.isArray(v)||v.length>30||v.some(x=>typeof x!=='string'||x.length>100))throw fail(400,'REQUEST_LIST_INVALID');return [...new Set(v.map(x=>x.trim()).filter(Boolean))];};
 const nombre=text(body.nombre,180);if(!nombre)throw fail(400,'REQUEST_NAME_REQUIRED');
 if(body.tipo==='postulacion'&&!['nacional','internacional','mundial'].includes(body.tipo_evento))throw fail(400,'REQUEST_EVENT_INVALID');
 return {tipo:body.tipo,sede_id:Number(body.sede_id),torneo_id:body.tipo==='fipa'?Number(body.torneo_id):null,datos:{nombre,desde:body.desde,hasta:body.hasta,...(body.tipo==='postulacion'?{tipo_evento:body.tipo_evento}:{}),canchas:list(body.canchas||[]),infraestructura:list(body.infraestructura||[]),experiencia:text(body.experiencia||'',2000),mensaje:text(body.mensaje||'',2000)}};
}
export function normalizeCompetitionTransition(row,body){
 if(!body||Object.keys(body).some(k=>!['estado','nota','version'].includes(k)))throw fail(400,'TRANSITION_INVALID');
 if(!Number.isSafeInteger(body.version)||body.version<1)throw fail(400,'VERSION_REQUIRED');
 if(!(transitions[row.tipo]?.[row.estado]||[]).includes(body.estado))throw fail(409,'TRANSITION_NOT_ALLOWED');
 if(typeof body.nota!=='string'||body.nota.trim().length<3||body.nota.length>2000)throw fail(400,'REVIEW_NOTE_REQUIRED');
 return {estado:body.estado,nota:body.nota.trim(),version:body.version};
}
export const competitionRequestHash=payload=>createHash('sha256').update(JSON.stringify(payload)).digest('hex');
export function createCompetitionRequestStore(pool){
 const tx=async fn=>{const c=await pool.connect();try{await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
 const columns='id,tipo,sede_id,torneo_id,datos,estado,version,created_by,created_at,updated_at,qa_only';
 const detail=async(c,id)=>{const row=(await c.query(`select ${columns} from public.crm_competition_requests_qa where id=$1`,[id])).rows[0];if(!row)throw fail(404,'REQUEST_NOT_FOUND');return {...row,contexto:await readCompetitionRequestContextQa(c,row),historial:(await c.query('select estado,nota,actor_id,created_at from public.crm_competition_request_history_qa where request_id=$1 order by id',[id])).rows};};
 return {
  async list(tipo){return (await pool.query(`select ${columns} from public.crm_competition_requests_qa where ($1::text is null or tipo=$1) order by created_at desc,id desc limit 100`,[tipo||null])).rows;},
  detail:id=>detail(pool,id),
  create:(actor,payload,key)=>tx(async c=>{
   const hash=competitionRequestHash(payload);
   await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[actor+':'+key]);
   const previous=(await c.query('select id,payload_hash from public.crm_competition_requests_qa where created_by=$1 and idempotency_key=$2',[actor,key])).rows[0];
   if(previous){if(previous.payload_hash!==hash)throw fail(409,'IDEMPOTENCY_CONFLICT');return {request:await detail(c,previous.id),idempotent:true};}
   if(payload.tipo==='fipa')await lockQaFipaTournament(c,payload.torneo_id);
   if(!(await c.query('select id from public.sedes where id=$1',[payload.sede_id])).rowCount)throw fail(400,'SEDE_NOT_FOUND');
   if(payload.tipo==='fipa'&&!(await c.query('select id from public.torneos where id=$1 and sede_id=$2',[payload.torneo_id,payload.sede_id])).rowCount)throw fail(400,'TORNEO_SEDE_MISMATCH');
   const estado=payload.tipo==='fipa'?'pendiente':'nueva';
   const row=(await c.query(`insert into public.crm_competition_requests_qa(tipo,sede_id,torneo_id,datos,estado,created_by,idempotency_key,payload_hash) values($1,$2,$3,$4,$5,$6,$7,$8) returning id`,[payload.tipo,payload.sede_id,payload.torneo_id,payload.datos,estado,actor,key,hash])).rows[0];
   await c.query('insert into public.crm_competition_request_history_qa(request_id,estado,nota,actor_id) values($1,$2,$3,$4)',[row.id,estado,'Solicitud QA creada; sin envíos ni efecto sobre el torneo.',actor]);
   return {request:await detail(c,row.id),idempotent:false};
  }),
  transition:(actor,id,body)=>tx(async c=>{
   const candidate=(await c.query('select tipo,torneo_id from public.crm_competition_requests_qa where id=$1',[id])).rows[0];
   if(candidate?.tipo==='fipa')await lockQaFipaTournament(c,candidate.torneo_id);
   const row=(await c.query('select tipo,estado,version,sede_id,torneo_id from public.crm_competition_requests_qa where id=$1 for update',[id])).rows[0];if(!row)throw fail(404,'REQUEST_NOT_FOUND');
   if(candidate?.tipo!==row.tipo||String(candidate?.torneo_id)!==String(row.torneo_id))throw fail(409,'REQUEST_CHANGED_RETRY');
   const patch=normalizeCompetitionTransition(row,body);if(patch.version!==row.version)throw fail(409,'VERSION_CONFLICT');
   if(row.tipo==='fipa'&&patch.estado==='aprobada'&&!(await c.query('select id from public.torneos where id=$1 and sede_id=$2',[row.torneo_id,row.sede_id])).rowCount)throw fail(409,'TORNEO_SEDE_MISMATCH');
   await c.query('update public.crm_competition_requests_qa set estado=$1,version=version+1,updated_at=now() where id=$2',[patch.estado,id]);
   await c.query('insert into public.crm_competition_request_history_qa(request_id,estado,nota,actor_id) values($1,$2,$3,$4)',[id,patch.estado,patch.nota,actor]);
   return detail(c,id);
  }),
 };
}
