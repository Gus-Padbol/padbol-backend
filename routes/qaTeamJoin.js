import {assertTorneosPlayerRuntime, createTorneosPlayerPool, torneosPlayerProductionEnabled, torneosPlayerEnvironment, wrapTorneosPlayerResponse} from '../lib/torneos/torneosPlayerProductionPort.js';
import {createQaTeamJoinStore,normalizeTeamJoinRequest,normalizeTeamCompleteNotice} from '../lib/torneos/qaTeamJoin.js';

/** QA-only team join requests/notifications. No server.js dependency. */
export function mountQaTeamJoinRoutes(app,{pool,runtime,getAuthenticatedUser,assertTournamentVisible,env=process.env,store:injectedStore=null}){
  const portEnvironment = torneosPlayerEnvironment(runtime, env);
 if(!torneosPlayerProductionEnabled(runtime,env))return false;
 if(typeof assertTournamentVisible!=='function')throw new Error('Tournament visibility assertion required');
 const store=injectedStore||createQaTeamJoinStore(createTorneosPlayerPool(pool,{runtime,env}));
 const handle=fn=>async(req,res)=>{
  res.set?.('Cache-Control','no-store');
  try{
   assertTorneosPlayerRuntime(runtime,env);
   const auth=await getAuthenticatedUser(req);
   if(!auth?.user?.id)return res.status(401).json({ok:false,code:'AUTH_REQUIRED'});
   const actorId=auth.user.id,actorEmail=auth.user.email||'';
   if(fn==='complete'){const body=normalizeTeamCompleteNotice(req.body);await assertTournamentVisible(req,body.torneo_id);return res.json(wrapTorneosPlayerResponse(portEnvironment, await store.notifyTeamComplete({actorId,equipoId:body.equipo_id,torneoId:body.torneo_id})));}
   const torneoId=Number(req.params.id),equipoId=Number(req.params.equipoId);
   if(!Number.isSafeInteger(torneoId)||torneoId<=0||!Number.isSafeInteger(equipoId)||equipoId<=0)return res.status(400).json({ok:false,code:'TEAM_SCOPE_INVALID'});
   await assertTournamentVisible(req,torneoId);
   if(fn==='read')return res.json(wrapTorneosPlayerResponse(portEnvironment, await store.readOwn({actorId,actorEmail,torneoId,equipoId})));
   const body=normalizeTeamJoinRequest(req.body);
   return res.json(wrapTorneosPlayerResponse(portEnvironment, await store.requestJoin({actorId,actorEmail,torneoId,equipoId,body})));
  }catch(error){
   const status=[400,401,403,404,409].includes(error?.status)?error.status:503;
   return res.status(status).json({ok:false,code:error?.code||'TEAM_JOIN_UNAVAILABLE'});
  }
 };
 app.get('/api/torneos/:id/equipos/:equipoId/solicitudes',handle('read'));
 app.get('/api/torneos/:id/equipos/:equipoId/solicitudes/mia',handle('read'));
 app.post('/api/torneos/:id/equipos/:equipoId/solicitudes',handle('join'));
 app.post('/api/torneos/notificar-equipo-completo',handle('complete'));
 return true;
}
