import {lockQaFipaTournament} from './torneos/qaFipaGate.js';
import {createCompetitionRequestStore,normalizeCompetitionRequest} from './crmCompetitionRequests.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export function normalizeSedeResubmission(row,body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['version','nota','datos'].includes(k)))throw fail(400,'RESUBMISSION_INVALID');
 if(row.tipo!=='fipa'||row.estado!=='cambios_pedidos')throw fail(409,'RESUBMISSION_NOT_ALLOWED');
 if(!Number.isSafeInteger(body.version)||body.version<1)throw fail(400,'VERSION_REQUIRED');
 if(body.version!==row.version)throw fail(409,'VERSION_CONFLICT');
 if(typeof body.nota!=='string'||body.nota.trim().length<3||body.nota.length>2000)throw fail(400,'REVIEW_NOTE_REQUIRED');
 const datos=body.datos;
 if(!datos||typeof datos!=='object'||Array.isArray(datos)||Object.keys(datos).some(k=>!['nombre','desde','hasta','canchas','infraestructura','experiencia','mensaje'].includes(k)))throw fail(400,'RESUBMISSION_FIELDS_INVALID');
 return {payload:normalizeCompetitionRequest({...datos,tipo:'fipa',sede_id:row.sede_id,torneo_id:row.torneo_id}),nota:body.nota.trim()};
}
export function createSedeCompetitionRequestStore(pool){
 const base=createCompetitionRequestStore(pool);
 return {
  create:base.create,
  async list(sedeId){return (await pool.query('select id,tipo,sede_id,torneo_id,datos,estado,version,created_at,updated_at from public.crm_competition_requests_qa where sede_id=$1 order by created_at desc,id desc limit 100',[sedeId])).rows;},
  async detail(sedeId,id){if(!(await pool.query('select id from public.crm_competition_requests_qa where sede_id=$1 and id=$2',[sedeId,id])).rowCount)throw fail(404,'REQUEST_NOT_FOUND');return base.detail(id);},
  async resubmit(actor,sedeId,id,body){
   const c=await pool.connect();try{
    await c.query('BEGIN');
    const candidate=(await c.query('select tipo,torneo_id from public.crm_competition_requests_qa where sede_id=$1 and id=$2',[sedeId,id])).rows[0];
    if(candidate?.tipo==='fipa')await lockQaFipaTournament(c,candidate.torneo_id);
    const row=(await c.query('select id,tipo,sede_id,torneo_id,estado,version from public.crm_competition_requests_qa where sede_id=$1 and id=$2 for update',[sedeId,id])).rows[0];
    if(!row)throw fail(404,'REQUEST_NOT_FOUND');
   if(candidate?.tipo!==row.tipo||String(candidate?.torneo_id)!==String(row.torneo_id))throw fail(409,'REQUEST_CHANGED_RETRY');
    const patch=normalizeSedeResubmission(row,body);
    if(!(await c.query('select id from public.torneos where id=$1 and sede_id=$2',[row.torneo_id,sedeId])).rowCount)throw fail(409,'TORNEO_SEDE_MISMATCH');
    const updated=(await c.query("update public.crm_competition_requests_qa set datos=$1,estado='pendiente',version=version+1,updated_at=now() where id=$2 returning id,tipo,sede_id,torneo_id,datos,estado,version,created_at,updated_at",[patch.payload.datos,id])).rows[0];
    await c.query('insert into public.crm_competition_request_history_qa(request_id,estado,nota,actor_id) values($1,$2,$3,$4)',[id,'pendiente',patch.nota,actor]);
    await c.query('COMMIT');return updated;
   }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  },
 };
}
