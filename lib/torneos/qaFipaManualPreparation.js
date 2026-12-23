import {assertTorneosPlayerRuntime,createTorneosPlayerPool,torneosPlayerProductionEnabled} from './torneosPlayerProductionPort.js';
import {canUseLegacyVenue} from './lightningVenueWrite.js';
import {lockQaFipaTournament} from './qaFipaGate.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export function manualPreparationShape(row,body){return (['club_oficial','club_no_oficial'].includes(String(row?.nivel_torneo||'').trim().toLowerCase()))&&['planificacion','proximo'].includes(String(row.estado||'').toLowerCase())&&body?.incluir_capitan===false&&Array.isArray(body.participantes)&&body.participantes.length>0;}
export async function authorizedManualPreparation(c,actor,row,body){
 if(!manualPreparationShape(row,body))return false;
 const roles=(await c.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actor])).rows;
 return roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===Number(row.sede_id));
}
export function createQaFipaManualPreparation({pool,runtime,env=process.env}){
 const enabled=torneosPlayerProductionEnabled(runtime,env),guarded=enabled?createTorneosPlayerPool(pool,{runtime,env}):null;
 return {async maybeRegister(actor,tid,payload){
  if(!enabled)return null;assertTorneosPlayerRuntime(runtime,env);
  return registerQaManualPreparation(guarded,actor,tid,payload);
 }};
}
export async function registerQaManualPreparation(pool,actor,tid,payload){
  const c=await pool.connect();try{
   await c.query('begin');await lockQaFipaTournament(c,tid);
   const row=(await c.query('select id,sede_id,nivel_torneo,estado from public.torneos where id=$1 for update',[tid])).rows[0];
   if(!row||!await authorizedManualPreparation(c,actor,row,payload)){await c.query('rollback');return null;}
   const venue=(await c.query('select id,estado,tipo_sede,licencia_activa from public.sedes where id=$1 for share',[row.sede_id])).rows[0];
   const clock=(await c.query('select clock_timestamp() as now')).rows[0];
   if(!venue||!clock?.now||!canUseLegacyVenue(venue))throw fail(409,'VENUE_UNAVAILABLE');
   if((await c.query('select id from public.partidos where torneo_id=$1 limit 1',[tid])).rowCount)throw fail(409,'TOURNAMENT_ALREADY_STARTED');
   await c.query('insert into public.qa_fipa_manual_preparation_tx(tx_id,torneo_id,actor_id) values(txid_current(),$1,$2)',[tid,actor]);
   const result=(await c.query("select public.gestionar_participantes_torneo($1,$2,'inscribir',$3::jsonb) as data",[tid,actor,JSON.stringify(payload)])).rows[0]?.data;
   if(result?.ok!==true||Number(result.torneo_id)!==tid||!result.equipo?.id)throw fail(503,'MANUAL_PREPARATION_UNCONFIRMED');
   await c.query('delete from public.qa_fipa_manual_preparation_tx where tx_id=txid_current() and torneo_id=$1',[tid]);
   await c.query('commit');return {data:{...result,manual_preparation:true},error:null};
  }catch(error){await c.query('rollback');if(error.status)throw error;return {data:null,error:{code:error.code||'XX000'}};}finally{c.release();}
}
