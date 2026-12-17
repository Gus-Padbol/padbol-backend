import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../lib/sedeQaRuntimeGuard.js';
import {createTeamCancellationStore,normalizeTeamCancellationRequest} from '../lib/torneos/teamCancellationQa.js';

/**
 * QA-only team cancellation writer/readback. Mount this only from the QA
 * composition root; production never registers the routes. The actor and
 * tournament come from auth/path, never the body. One writer transaction sets
 * the cancellation columns and appends the existing operation audit.
 */
export function mountTeamCancellationQaRoutes(app,{pool,runtime,getAuthenticatedUser,assertTournamentVisible,env=process.env,store:injectedStore=null}={}){
 if(!qaGuardRequired(runtime,env))return false;
 if(typeof assertTournamentVisible!=='function')throw new Error('Tournament visibility assertion required');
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
   if(method==='read')return res.json(await store.read({actorId:auth.user.id,actorEmail:auth.user.email||'',torneoId:id}));
   const body=normalizeTeamCancellationRequest(req.body);
   return res.json(await store.cancel({actorId:auth.user.id,actorEmail:auth.user.email||'',torneoId:id,body}));
  }catch(error){
   const status=[400,401,403,404,409].includes(error?.status)?error.status:503;
   return res.status(status).json({ok:false,code:error?.code||'TEAM_CANCEL_UNAVAILABLE'});
  }
 };
 app.get('/api/torneos/:id/mi-equipo/cancelacion',handle('read'));
 app.post('/api/torneos/:id/mi-equipo/cancelar',handle('cancel'));
 return true;
}
