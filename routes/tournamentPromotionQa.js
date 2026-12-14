import {requireSedeAdminForId} from '../lib/authAccess.js';
import {assertQaRuntime,createQaGuardedPool,QA_SERVICE} from '../lib/sedeQaRuntimeGuard.js';
import {createTournamentPromotionStore} from '../lib/torneos/tournamentPromotionQa.js';
export function mountTournamentPromotionQa(app,{pool,runtime,env=process.env,getAuthenticatedUser,fetchUserRoleRowForAuthUser}){
 if(runtime?.staging!==true&&env.RENDER_SERVICE_ID!==QA_SERVICE)return;
 const store=createTournamentPromotionStore(createQaGuardedPool(pool,{runtime,env}));
 const run=fn=>async(req,res)=>{try{
  assertQaRuntime(runtime,env);
  if(!/^[1-9]\d*$/.test(req.params.sedeId)||!Number.isSafeInteger(Number(req.params.sedeId))||(req.params.tid&&(!/^[1-9]\d*$/.test(req.params.tid)||!Number.isSafeInteger(Number(req.params.tid)))))return res.status(400).json({error:'ID_INVALID'});
  const sede=Number(req.params.sedeId),auth=await requireSedeAdminForId(req,res,sede,{getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:[]});if(!auth)return;
  return res.json({qa_only:true,...await fn(req,auth.user.id,sede)});
 }catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:503).json({error:e.code||'PROMOTION_UNAVAILABLE'});}};
 app.post('/api/admin/sedes/:sedeId/tournament-promotion-qa/preview',run((req,actor,sede)=>store.preview(actor,sede,req.body)));
 app.get('/api/admin/sedes/:sedeId/tournament-promotion-qa/:tid',run((req,actor,sede)=>store.get(actor,sede,Number(req.params.tid))));
}
