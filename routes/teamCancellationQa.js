import {assertQaRuntime,createQaGuardedPool,qaGuardRequired,portEnvironment} from '../lib/playerSedePortRuntime.js';
import {wrapPortResponse} from '../lib/playerSedePortDto.js';
import {createTeamCancellationStore,normalizeTeamCancellationRequest} from '../lib/torneos/teamCancellationQa.js';

/** Own-team cancellation writer/readback. Production host mounts it only behind the port gate. */
export function mountTeamCancellationQaRoutes(app,{pool,runtime,getAuthenticatedUser,assertTournamentVisible,env=process.env,store:injectedStore=null}={}){
 if(!qaGuardRequired(runtime,env))return false;
 if(typeof assertTournamentVisible!=='function')throw new Error('Tournament visibility assertion required');
 const environment=portEnvironment(runtime,env);
 const store=injectedStore||createTeamCancellationStore(createQaGuardedPool(pool,{runtime,env}));
 const handle=(method)=>async(req,res)=>{
  res.set?.('Cache-Control','no-store');
  try{
   assertQaRuntime(runtime,env);
   const auth=await getAuthenticatedUser(req);
   if(!auth?.user?.id)return res.status(auth?.status||401).json({ok:false,code:'AUTH_REQUIRED'});
   const id=Number(req.params?.id);
   if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({ok:false,code:'TEAM_CANCEL_TOURNAMENT_INVALID'});
   await assertTournamentVisible(req,id);
   if(method==='read')return res.json(wrapPortResponse(environment,await store.read({actorId:auth.user.id,actorEmail:auth.user.email||'',torneoId:id})));
   const body=normalizeTeamCancellationRequest(req.body);
   return res.json(wrapPortResponse(environment,await store.cancel({actorId:auth.user.id,actorEmail:auth.user.email||'',torneoId:id,body})));
  }catch(error){
   const status=[400,401,403,404,409].includes(error?.status)?error.status:503;
   return res.status(status).json({ok:false,code:error?.code||'TEAM_CANCEL_UNAVAILABLE'});
  }
 };
 app.get('/api/torneos/:id/mi-equipo/cancelacion',handle('read'));
 app.post('/api/torneos/:id/mi-equipo/cancelar',handle('cancel'));
 return true;
}
