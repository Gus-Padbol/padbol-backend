import {assertQaRuntime,createQaGuardedPool,QA_SERVICE} from '../lib/sedeQaRuntimeGuard.js';
import {createCompetitionRequestStore,normalizeCompetitionRequest} from '../lib/crmCompetitionRequests.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export function mountCrmCompetitionRequestsQa(app,{pool,db,runtime,authUserFromBearer,resolveTrustedSuperadmin,env=process.env}){
 if(runtime?.staging!==true&&env.RENDER_SERVICE_ID!==QA_SERVICE)return;
 const store=createCompetitionRequestStore(createQaGuardedPool(pool,{runtime,env}));
 async function manager(req){
  assertQaRuntime(runtime,env);
  const user=await authUserFromBearer(req);if(!user?.id||!user.email)throw fail(401,'UNAUTHENTICATED');
  const superadmin=await resolveTrustedSuperadmin(user)===true;
  const result=await db.rpc('crm_commercial_team_role',{p_actor:user.id,p_superadmin:superadmin});
  if(result.error)throw fail(503,'ROLE_UNAVAILABLE');if(result.data!=='manager')throw fail(403,'MANAGER_REQUIRED');
  return user;
 }
 const run=fn=>async(req,res)=>{try{const user=await manager(req);return await fn(req,res,user);}catch(e){const status=[400,401,403,404,409,503].includes(e?.status)?e.status:503;return res.status(status).json({error:e?.code||'REQUESTS_UNAVAILABLE'});}};
 const id=req=>{const v=String(req.params.id||'');if(!/^[1-9]\d*$/.test(v)||!Number.isSafeInteger(Number(v)))throw fail(400,'REQUEST_ID_INVALID');return v;};
 app.get('/api/admin/crm/competition-requests-qa',run(async(req,res)=>{const tipo=req.query.tipo;if(tipo&&!['fipa','postulacion'].includes(tipo))throw fail(400,'REQUEST_TYPE_INVALID');return res.json({qa_only:true,requests:await store.list(tipo)});}));
 app.get('/api/admin/crm/competition-requests-qa/:id',run(async(req,res)=>res.json({qa_only:true,request:await store.detail(id(req))})));
 app.post('/api/admin/crm/competition-requests-qa',run(async(req,res,user)=>{const key=String(req.get('Idempotency-Key')||'').trim();if(!key||key.length>160||/[\r\n]/.test(key))throw fail(400,'IDEMPOTENCY_KEY_REQUIRED');const result=await store.create(user.id,normalizeCompetitionRequest(req.body),key);return res.status(result.idempotent?200:201).json({qa_only:true,...result});}));
 app.post('/api/admin/crm/competition-requests-qa/:id/transitions',run(async(req,res,user)=>res.json({qa_only:true,request:await store.transition(user.id,id(req),req.body)})));
}
