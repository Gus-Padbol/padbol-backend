import {mountQaAttention} from './crmQaAttention.js';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from './sedeQaRuntimeGuard.js';
import {createCommercialTeamApi,registerCommercialTeamRoutes} from './crmCommercialTeamApi.js';
const deny=code=>async()=>{throw Object.assign(new Error(code),{status:503,code});};
// Owned-notifications capability: sólo se anuncia true si la lectura mínima de la
// tabla (id, filtrada por actor verificado, limit 1) responde con un contrato
// VERIFICABLE: error === null, data array, como máximo una fila, y si hay fila
// su id es UUID válido. No se asume éxito de error undefined, respuestas
// incompletas, rows>1 ni fila sin id. Nunca consulta global ni identidad del body.
const NOTIF_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function notificationsAvailable(db,actorId){
  try{
    const result=await db.from('crm_lead_notifications').select('id').eq('user_id',actorId).limit(1);
    if(!result||result.error!==null)return false;
    if(!Array.isArray(result.data)||result.data.length>1)return false;
    if(result.data.length===1&&!NOTIF_UUID.test(String(result.data[0]?.id||'')))return false;
    return true;
  }catch{return false;}
}
/** QA core only: no rollout flags, sender construction, workers, timers or background work. */
export function initializeQaCommercialCore({app,db,pool,runtime,authUserFromBearer,resolveTrustedSuperadmin,channelProbe=null,env=process.env,logger=console}={}){
  if(!qaGuardRequired(runtime,env))return {enabled:false};
  assertQaRuntime(runtime,env);
  if(!db?.rpc||!pool?.connect||typeof authUserFromBearer!=='function'||typeof resolveTrustedSuperadmin!=='function')throw new Error('QA_COMMERCIAL_CORE_CONFIG_INVALID');
  const guarded=createQaGuardedPool(pool,{runtime,env});
  const unavailable=deny('OUTBOUND_DISABLED');
  const api=createCommercialTeamApi({db,pool:guarded,resolveTrustedSuperadmin,channelProbe,sendClaimed:unavailable,sendFormClaimed:unavailable,onNewLead:null,env,getFollowupReadiness:async()=>({ready:false,enabled:false,templatesReady:false,reason:'Los envíos están deshabilitados en QA.',scheduleHours:[48,120,192]})});
  // Stop before an outbound claim, provider call or permission mutation can occur.
  const safe={...api,role:async user=>{const base=await api.role(user);const notifications=await notificationsAvailable(db,user.id);return {...base,canApproveAdvisors:false,qaCore:true,capabilities:{outbound:false,advisorAccessChanges:false,manualLeadRequiresExistingAuthorizedAssignee:true,atomicAttention:true,notifications},actorId:user.id};},reply:unavailable,retryReply:unavailable,whatsappTemplateSend:unavailable,translate:unavailable,followupStart:unavailable,followupCancel:unavailable,addAdvisor:deny('QA_PERMISSION_CHANGES_DISABLED'),decideAdvisor:deny('QA_PERMISSION_CHANGES_DISABLED'),disableAdvisor:deny('QA_PERMISSION_CHANGES_DISABLED'),enableAdvisor:deny('QA_PERMISSION_CHANGES_DISABLED')};
  for (const name of ['reply','retryReply','whatsappTemplateSend','translate','followupStart','followupCancel','addAdvisor','decideAdvisor','disableAdvisor','enableAdvisor']) { const blocked=safe[name]; safe[name]=async(user,...args)=>{await api.role(user);return blocked(user,...args);}; }
  const attested=Object.fromEntries(Object.entries(safe).map(([name,method])=>[name,async(...args)=>{assertQaRuntime(runtime,env);await guarded.query('SELECT 1');return method(...args);} ]));
  mountQaAttention(app,{pool,api,authUserFromBearer,resolveTrustedSuperadmin,runtime,env});
  registerCommercialTeamRoutes(app,{api:attested,authUserFromBearer,logger});
  return {enabled:true,mode:'qa-core',api:attested,outbound:false,background:false};
}
