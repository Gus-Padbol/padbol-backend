import {normalizarConfigReserva} from './reservaScoreboardConfig.js';
import {sedeOperationAuditEnabled,boundedPublicName} from '../lib/sedeOperationAudit.js';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function mountScoreboardFreeMatches({app,db,enabled,authenticate,resolveRole,authorize,present,publish,env=process.env}) {
 app.post('/api/scoreboard/partidos/libre',async(req,res)=>{
  try {
   const {user,status,error:authError}=await authenticate(req);if(!user)return res.status(status||401).json({error:authError||'Ingresa a tu cuenta'});
   if(!enabled)return res.status(503).json({error:'Partido libre no disponible'});
   const raw=req.body||{},sid=Number(raw.sede_id),court=String(raw.cancha??'').trim();
   if(!Number.isSafeInteger(sid)||sid<=0||!UUID.test(String(raw.request_id||''))||!/^[1-9][0-9]*$/.test(court)||!['A','B'].includes(raw.saque_actual))return res.status(400).json({error:'Revisa la sede, la cancha y el saque'});
   const role=await resolveRole(user);authorize(role,sid);
   const config=normalizarConfigReserva(raw.config);
   const auditContext=['admin_club','super_admin'].includes(role?.rol)&&sedeOperationAuditEnabled(env)
     ?{actor_id:user.id,actor_name:boundedPublicName(user),accion:'scoreboard:free:create'}
     :null;
   const rpcName=auditContext?'scoreboard_free_create_audited':'scoreboard_free_create';
   const {data,error}=await db.rpc(rpcName,{p_id:raw.request_id,p_actor:user.id,p_sede:sid,p_cancha:court,p_config:config,p_serve:raw.saque_actual,...(auditContext?{p_audit_context:auditContext}:{})});
   if(error){if(auditContext){const mapped={'PGRST202':503,'42883':503,'42P01':503,'42501':403,'22023':400,'22P02':400,'40001':409,'P0002':404}[error.code];if(mapped){error.status=mapped;if(mapped===503)error.message='El registro de cambios no está disponible. Volvé a intentar.';if(mapped===403)error.message='No tenés permiso para modificar esta sede.';}}throw error;}
   if(data?.status==='forbidden')return res.status(403).json({error:'Sin permiso para esta cancha'});
   if(!['created','existing'].includes(data?.status)){const messages={FREE_COURT_OCCUPIED:'La cancha ya tiene un partido. Actualiza y elige una cancha libre.',FREE_COURT_NOT_FOUND:'No se pudo confirmar la cancha elegida.',FREE_REQUEST_ID_CONFLICT:'Este armado ya cambió. Actualiza antes de continuar.'};return res.status(data?.status==='invalid'?400:409).json({error:messages[data?.code]||'Revisa los datos antes de crear el marcador'});}
   const row=await present(data.scoreboard_id);await publish(row);
   return res.status(data.status==='existing'?200:201).json(row);
  } catch(error){const status=error.status||(['22023','22P02'].includes(error.code)?400:error.code==='40001'?409:500);return res.status(status).json({error:status>=500?'No se pudo crear el marcador':error.message});}
 });
}
