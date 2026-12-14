import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../lib/sedeQaRuntimeGuard.js';
import {createQaLightningStore} from '../lib/torneos/qaLightningManagement.js';
export function mountQaLightningRoutes(app,{pool,runtime,getAuthenticatedUser,env=process.env}){
 if(!qaGuardRequired(runtime,env))return;
 const store=createQaLightningStore(createQaGuardedPool(pool,{runtime,env}),{env});
 const handle=fn=>async(req,res)=>{try{assertQaRuntime(runtime,env);const auth=await getAuthenticatedUser(req);if(!auth?.user?.id)return res.status(401).json({ok:false,code:'AUTH_REQUIRED'});const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({ok:false,code:'TORNEO_ID_INVALID'});res.json(await fn(id,auth.user.id,req))}catch(error){const status=[400,401,403,404,409].includes(error?.status)?error.status:['42501'].includes(error?.code)?403:['55000','23505','40001'].includes(error?.code)?409:503;res.status(status).json({ok:false,code:error.code||'LIGHTNING_UNCONFIRMED',error:'No se pudo confirmar la operación de relámpago. Actualiza y revisa el estado antes de repetir.'})}};
 app.patch('/api/torneos/:id/relampago-qa/participantes/:participantId',handle((id,actor,req)=>store.complete(id,req.params.participantId,actor,req.body||{})));
 app.post('/api/torneos/:id/relampago-qa/avanzar-grupos',handle((id,actor)=>store.advanceGroups(id,actor)));
 app.get('/api/torneos/:id/relampago-qa',handle((id,actor)=>store.read(id,actor)));
 app.put('/api/torneos/:id/relampago-qa/equipos/:teamId',handle((id,actor,req)=>store.rename(id,Number(req.params.teamId),actor,req.body||{})));
 app.post('/api/torneos/:id/relampago-qa/participantes/:participantId/reclamar',handle((id,actor,req)=>store.claim(id,req.params.participantId,actor,req.body||{})));
 app.post('/api/torneos/:id/relampago-qa/reclamos/:claimId/resolver',handle((id,actor,req)=>store.resolve(id,req.params.claimId,actor,req.body||{})));
}
