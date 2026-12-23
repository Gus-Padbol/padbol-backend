import{normalizeScreenConfig}from'../lib/scoreboardScreenConfig.js';
import{sedeOperationAuditEnabled,boundedPublicName}from'../lib/sedeOperationAudit.js';
export function mountScoreboardScreenConfig({app,db,enabled,authenticate,resolveRole,env=process.env}){
 app.put('/api/scoreboard/sponsors/:sedeId/pantalla',async(req,res)=>{try{
  const auth=await authenticate(req);if(!auth.user)return res.status(auth.status||401).json({error:'Ingresa a tu cuenta.'});
  if(!enabled)return res.status(503).json({error:'Configuración de pantalla no disponible.'});
  const sid=Number(req.params.sedeId),rev=req.body?.expected_revision;if(!Number.isSafeInteger(sid)||sid<=0||!Number.isSafeInteger(rev)||rev<0)throw Object.assign(new Error('Actualiza la pantalla antes de guardar.'),{status:400});
  const config=normalizeScreenConfig(req.body?.config);
  const auditEnabled=sedeOperationAuditEnabled(env);
  if(auditEnabled&&typeof resolveRole!=='function')throw Object.assign(new Error('AUDIT_AUTH_CONTEXT_UNAVAILABLE'),{status:503});
  const role=auditEnabled?await resolveRole(auth.user):null;
  if(auditEnabled&&!role?.rol)throw Object.assign(new Error('AUDIT_AUTH_CONTEXT_UNAVAILABLE'),{status:503});
  const auditContext=['admin_club','super_admin'].includes(role?.rol)&&sedeOperationAuditEnabled(env)
    ?{actor_id:auth.user.id,actor_name:boundedPublicName(auth.user),accion:'scoreboard:screen_config:save'}
    :null;
  const rpcName=auditContext?'scoreboard_screen_config_save_audited':'scoreboard_screen_config_save';
  const {data,error}=await db.rpc(rpcName,{p_sede:sid,p_actor:auth.user.id,p_expected:rev,p_config:config,...(auditContext?{p_audit_context:auditContext}:{})});if(error){if(auditContext){const mapped={'PGRST202':503,'42883':503,'42P01':503,'42501':403,'22023':400,'22P02':400,'40001':409,'P0002':404}[error.code];if(mapped){error.status=mapped;if(mapped===503)error.message='El registro de cambios no está disponible. Volvé a intentar.';if(mapped===403)error.message='No tenés permiso para modificar esta sede.';}}throw error;}
  if(data?.status==='forbidden')return res.status(403).json({error:'No puedes configurar las pantallas de esta sede.'});
  if(data?.status==='conflict')return res.status(409).json({error:'La configuración cambió. Cierra y vuelve a abrir el editor antes de guardar.'});
  if(data?.status!=='saved'||Number(data.sede_id)!==sid||data.revision!==rev+1)return res.status(503).json({error:'No se pudo comprobar el guardado. Consulta la pantalla antes de repetir.'});
  return res.json({ok:true,...data});
 }catch(e){return res.status(e.status||500).json({error:e.status===400?e.message:'No se pudo guardar la configuración.'});}});
}
