import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../lib/sedeQaRuntimeGuard.js';
import {createPlayerLightningPlaceStore,normalizePlayerLightningPlaceRequest} from '../lib/torneos/playerLightningPlaceQa.js';

/**
 * Player self-service lightning place contract. Mount this only from the QA
 * composition root; it never creates an alternate waitlist or a fake success.
 * Auth actor comes from getAuthenticatedUser, never from the body.
 */
export function mountPlayerLightningPlaceQaRoutes(app,{pool,runtime,getAuthenticatedUser,assertTournamentVisible,env=process.env,store:injectedStore=null}){
 if(!qaGuardRequired(runtime,env))return false;
 if(typeof assertTournamentVisible!=='function')throw new Error('Tournament visibility assertion required');
 const store=injectedStore||createPlayerLightningPlaceStore(createQaGuardedPool(pool,{runtime,env}));
 const handle=(method)=>async(req,res)=>{
  res.set?.('Cache-Control','no-store');
  try{
   assertQaRuntime(runtime,env);
   const auth=await getAuthenticatedUser(req);
   if(!auth?.user?.id)return res.status(401).json({ok:false,code:'AUTH_REQUIRED'});
   const id=Number(req.params.id);
   if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({ok:false,code:'LIGHTNING_TOURNAMENT_INVALID'});
   await assertTournamentVisible(req,id);
   if(method==='read')return res.json(await store.read({actorId:auth.user.id,torneoId:id}));
   const body=normalizePlayerLightningPlaceRequest(req.body);
   if(method==='reserve')return res.json(await store.reserve({actorId:auth.user.id,torneoId:id,body}));
   return res.json(await store.release({actorId:auth.user.id,torneoId:id,body}));
  }catch(error){
   const status=[400,401,403,404,409].includes(error?.status)?error.status:503;
   return res.status(status).json({ok:false,code:error?.code||'LIGHTNING_PLACE_UNAVAILABLE'});
  }
 };
 app.get('/api/torneos/:id/relampago-qa/plaza',handle('read'));
 app.post('/api/torneos/:id/relampago-qa/plaza/reservar',handle('reserve'));
 app.post('/api/torneos/:id/relampago-qa/plaza/liberar',handle('release'));
 return true;
}
