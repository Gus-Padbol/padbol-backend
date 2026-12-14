import {requireSedeAdminForId} from '../lib/authAccess.js';
import {assertQaRuntime,createQaGuardedPool,QA_SERVICE} from '../lib/sedeQaRuntimeGuard.js';
import {createInstructorRequestStore} from '../lib/sedeInstructorRequestsQa.js';
export function mountSedeInstructorRequestsQa(app,{pool,runtime,env=process.env,getAuthenticatedUser,fetchUserRoleRowForAuthUser}){
 if(runtime?.staging!==true&&env.RENDER_SERVICE_ID!==QA_SERVICE)return;
 const store=createInstructorRequestStore(createQaGuardedPool(pool,{runtime,env}));
 const run=fn=>async(req,res)=>{try{
  assertQaRuntime(runtime,env);
  if(!/^[1-9]\d*$/.test(req.params.sedeId)||!Number.isSafeInteger(Number(req.params.sedeId))||(req.params.id&&(!/^[1-9]\d*$/.test(req.params.id)||!Number.isSafeInteger(Number(req.params.id)))))return res.status(400).json({error:'ID_INVALID'});
  const sede=Number(req.params.sedeId),auth=await requireSedeAdminForId(req,res,sede,{getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:[]});if(!auth)return;
  return await fn(req,res,auth.user.id,sede);
 }catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:503).json({error:e.code||'INSTRUCTOR_REQUESTS_UNAVAILABLE'});}};
 const root='/api/admin/sedes/:sedeId/instructor-requests-qa';
 app.get(root,run(async(req,res,actor,sede)=>res.json({qa_only:true,...await store.list(actor,sede)})));
 app.post(root,run(async(req,res,actor,sede)=>{const result=await store.create(actor,sede,req.body,req.get('Idempotency-Key'));return res.status(result.idempotent?200:201).json({qa_only:true,...result});}));
 for(const [action,restore] of [['retirar',false],['restaurar',true]])app.post(root+'/:id/'+action,run(async(req,res,actor,sede)=>res.json({qa_only:true,...await store.transition(actor,sede,Number(req.params.id),req.body,restore)})));
}
