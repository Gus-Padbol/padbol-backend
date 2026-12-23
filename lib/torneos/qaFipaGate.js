import {assertTorneosPlayerRuntime,createTorneosPlayerPool,torneosPlayerProductionEnabled} from './torneosPlayerProductionPort.js';
const OPEN=new Set(['abierto','inscripcion','inscripcion_abierta']);
const normalized=value=>String(value||'').trim().toLowerCase();
export const isQaOfficialClubTournament=row=>normalized(row?.nivel_torneo)==='club_oficial';
export const opensQaRegistration=(current,patch)=>!OPEN.has(normalized(current?.estado))&&OPEN.has(normalized(patch?.estado));
const fail=(status,code,message=code)=>Object.assign(new Error(message),{status,code});
/** Shared by every API writer of QA FIPA request state and the opening gate. */
export async function lockQaFipaTournament(client,torneoId){await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['qa-fipa-tournament:'+String(torneoId)]);}
const PATCH_FIELDS=new Set(['nombre','nivel_torneo','tipo_torneo','estado','fecha_inicio','fecha_fin','cupos_maximos']);
export function createQaFipaOpeningStore(pool){
 const guarded=pool;
 return {
  async maybeOpen(current,patch){
   if(!opensQaRegistration(current,patch))return null;
   const c=await guarded.connect();let began=false;
   try{
    await c.query('BEGIN');began=true;
    await lockQaFipaTournament(c,current.id);
    const row=(await c.query('select id,sede_id,nivel_torneo,estado,updated_at from public.torneos where id=$1 and sede_id is not distinct from $2::bigint and estado is not distinct from $3::text and updated_at is not distinct from $4::timestamptz for update',[current.id,current.sede_id,current.estado,current.updated_at??null])).rows[0];
    if(!row)throw fail(409,'TORNEO_CHANGED_RETRY','El torneo cambió. Actualiza antes de volver a guardar.');
    if(!isQaOfficialClubTournament(row)&&!isQaOfficialClubTournament(patch)){await c.query('COMMIT');began=false;return null;}
    const latest=(await c.query("select id,estado from public.crm_competition_requests_qa where tipo='fipa' and sede_id=$1 and torneo_id=$2 order by created_at desc,id desc limit 1 for share",[row.sede_id,row.id])).rows[0];
    if(latest?.estado!=='aprobada')throw Object.assign(fail(409,'FIPA_APPROVAL_REQUIRED','La última solicitud FIPA de este torneo debe estar aprobada antes de abrir la inscripción en QA.'),{estado_autorizacion_fipa:latest?.estado||'sin_solicitud'});
    const entries=Object.entries(patch).filter(([key,value])=>PATCH_FIELDS.has(key)&&value!==undefined);
    const assignments=entries.map(([key],i)=>`"${key}"=$${i+1}`).join(',');
    const updated=(await c.query(`update public.torneos set ${assignments},updated_at=now() where id=$${entries.length+1} returning *`,[...entries.map(([,value])=>value),row.id])).rows[0];
    await c.query('COMMIT');began=false;
    return {...updated,autorizacion_fipa:{estado:'aprobada',solicitud_id:latest.id,}};
   }catch(e){if(began)await c.query('ROLLBACK');if(String(e?.message||'').includes('TORNEO_STRUCTURE_FROZEN'))throw fail(409,'TORNEO_STRUCTURE_FROZEN','El formato y la capacidad no se pueden cambiar porque el torneo ya tiene fixture o resultados.');throw e;}finally{c.release();}
  },
 };
}

/** Production is unchanged; QA uses the existing strict runtime and DB attestation. */
export function createQaFipaGate({pool,runtime,env=process.env}){
 const enabled=torneosPlayerProductionEnabled(runtime,env);
 const store=enabled?createQaFipaOpeningStore(createTorneosPlayerPool(pool,{runtime,env})):null;
 return {async maybeOpen(current,patch){if(!enabled||!opensQaRegistration(current,patch))return null;assertTorneosPlayerRuntime(runtime,env);return store.maybeOpen(current,patch);}};
}
