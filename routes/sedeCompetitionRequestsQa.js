import {requireSedeAdminForId} from '../lib/authAccess.js';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired,portEnvironment} from '../lib/playerSedePortRuntime.js';
import {wrapPortResponse} from '../lib/playerSedePortDto.js';
import {normalizeCompetitionRequest} from '../lib/crmCompetitionRequests.js';
import {createSedeCompetitionRequestStore} from '../lib/sedeCompetitionRequests.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const positive=v=>/^[1-9]\d*$/.test(String(v||''))&&Number.isSafeInteger(Number(v));
/** Sede competition requests (FIPA + venue postulacion), real list/detail/create/resubmit. */
export function mountSedeCompetitionRequestsQa(app,{pool,runtime,getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails=[],env=process.env}){
 if(!qaGuardRequired(runtime,env))return;
 const environment=portEnvironment(runtime,env);
 const store=createSedeCompetitionRequestStore(createQaGuardedPool(pool,{runtime,env}));
 const run=fn=>async(req,res)=>{try{
  assertQaRuntime(runtime,env);
  const sedeId=Number(req.params.sedeId);if(!positive(req.params.sedeId))throw fail(400,'SEDE_ID_INVALID');
  const auth=await requireSedeAdminForId(req,res,sedeId,{getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails});if(!auth)return;
  if(req.params.id&&!positive(req.params.id))throw fail(400,'REQUEST_ID_INVALID');
  return await fn(req,res,auth.user,sedeId);
 }catch(e){return res.status([400,401,403,404,409,503].includes(e?.status)?e.status:503).json({error:e?.code||'REQUESTS_UNAVAILABLE'});}};
 const root='/api/admin/sedes/:sedeId/competition-requests-qa';
 app.get(root,run(async(req,res,user,sedeId)=>res.json(wrapPortResponse(environment,{requests:await store.list(sedeId)}))));
 app.get(root+'/:id',run(async(req,res,user,sedeId)=>res.json(wrapPortResponse(environment,{request:await store.detail(sedeId,req.params.id)}))));
 app.post(root,run(async(req,res,user,sedeId)=>{
  const key=String(req.get('Idempotency-Key')||'').trim();if(!key||key.length>160||/[\r\n]/.test(key))throw fail(400,'IDEMPOTENCY_KEY_REQUIRED');
  if(!req.body||Object.hasOwn(req.body,'sede_id'))throw fail(400,'REQUEST_SOURCE_INVALID');
  const payload=normalizeCompetitionRequest({...req.body,sede_id:sedeId});
  const result=await store.create(user.id,payload,key);return res.status(result.idempotent?200:201).json(wrapPortResponse(environment,result));
 }));
 app.post(root+'/:id/resubmit',run(async(req,res,user,sedeId)=>res.json(wrapPortResponse(environment,{request:await store.resubmit(user.id,sedeId,req.params.id,req.body)}))));
}
