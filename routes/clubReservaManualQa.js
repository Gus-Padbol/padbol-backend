import {requireSedeAdminForId} from '../lib/authAccess.js';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../lib/sedeQaRuntimeGuard.js';
import {boundedPublicName} from '../lib/sedeOperationAudit.js';
import {createClubReservaManualStore} from '../lib/clubReservaManualQa.js';
export function mountClubReservaManualQa(app,{pool,db,runtime,env=process.env,getAuthenticatedUser,fetchUserRoleRowForAuthUser}){
 if(!qaGuardRequired(runtime,env))return;
 const store=createClubReservaManualStore({pool:createQaGuardedPool(pool,{runtime,env}),db,env});
 app.post('/api/admin/sedes/:sedeId/reservas-manuales-qa',async(req,res)=>{
  try{
   assertQaRuntime(runtime,env);
   if(!/^[1-9]\d*$/.test(req.params.sedeId)||!Number.isSafeInteger(Number(req.params.sedeId)))return res.status(400).json({error:'MANUAL_SCOPE_INVALID'});
   const sedeId=Number(req.params.sedeId),auth=await requireSedeAdminForId(req,res,sedeId,{getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:[]});
   if(!auth)return;
   const result=await store.create(auth.user.id,sedeId,req.body,boundedPublicName(auth.user));
   return res.status(result.idempotent?200:201).json(result);
  }catch(error){return res.status([400,401,403,404,409,503].includes(error.status)?error.status:503).json({error:error.code||'MANUAL_RESERVA_UNAVAILABLE',...(error.code==='MANUAL_PRICE_CHANGED'?{quote:error.quote}:{})});}
 });
}
