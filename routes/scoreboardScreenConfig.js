import{normalizeScreenConfig}from'../lib/scoreboardScreenConfig.js';
export function mountScoreboardScreenConfig({app,db,enabled,authenticate}){
 app.put('/api/scoreboard/sponsors/:sedeId/pantalla',async(req,res)=>{try{
  const auth=await authenticate(req);if(!auth.user)return res.status(auth.status||401).json({error:'Ingresa a tu cuenta.'});
  if(!enabled)return res.status(503).json({error:'Configuración de pantalla no disponible.'});
  const sid=Number(req.params.sedeId),rev=req.body?.expected_revision;if(!Number.isSafeInteger(sid)||sid<=0||!Number.isSafeInteger(rev)||rev<0)throw Object.assign(new Error('Actualiza la pantalla antes de guardar.'),{status:400});
  const config=normalizeScreenConfig(req.body?.config);
  const {data,error}=await db.rpc('scoreboard_screen_config_save',{p_sede:sid,p_actor:auth.user.id,p_expected:rev,p_config:config});if(error)throw error;
  if(data?.status==='forbidden')return res.status(403).json({error:'No puedes configurar las pantallas de esta sede.'});
  if(data?.status==='conflict')return res.status(409).json({error:'La configuración cambió. Cierra y vuelve a abrir el editor antes de guardar.'});
  if(data?.status!=='saved'||Number(data.sede_id)!==sid||data.revision!==rev+1)return res.status(503).json({error:'No se pudo comprobar el guardado. Consulta la pantalla antes de repetir.'});
  return res.json({ok:true,...data});
 }catch(e){return res.status(e.status||500).json({error:e.status===400?e.message:'No se pudo guardar la configuración.'});}});
}
