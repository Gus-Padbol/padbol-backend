import {torneosPlayerProductionEnabled, torneosPlayerEnvironment, wrapTorneosPlayerResponse} from '../lib/torneos/torneosPlayerProductionPort.js';
export function mountQaTournamentCalendarRoutes(app,{store,runtime,env=process.env,getAuthenticatedUser}){
  const portEnvironment = torneosPlayerEnvironment(runtime, env);
 if(!store||!torneosPlayerProductionEnabled(runtime,env))return;
 const run=fn=>async(req,res)=>{try{const auth=await getAuthenticatedUser(req);if(!auth?.user?.id)return res.status(401).json({error:'AUTH_REQUIRED'});if(!/^[1-9]\d*$/.test(req.params.id)||!Number.isSafeInteger(Number(req.params.id)))return res.status(400).json({error:'ID_INVALID'});return res.json(wrapTorneosPlayerResponse(portEnvironment, await fn(auth.user.id,Number(req.params.id))));}catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:503).json({error:e.code||'CALENDAR_UNAVAILABLE'});}};
 app.get('/api/admin/sedes/:id/torneo-calendario-qa',run((actor,id)=>store.context(actor,id)));
 app.get('/api/torneos/:id/calendario-qa',run((actor,id)=>store.read(actor,id)));
}
