import {createHash} from 'node:crypto';
import {assertQaRuntime,createQaGuardedPool} from './sedeQaRuntimeGuard.js';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const errorCode=e=>{
 const m=String(e.message||'');
 if(m.includes('assignment conflict'))return {status:409,code:'ASSIGNMENT_CONFLICT'};
 if(m.includes('schedule invalid'))return {status:400,code:'INVALID_SCHEDULE'};
 if(m.includes('closure outcome'))return {status:400,code:'CLOSURE_OUTCOME_REQUIRED'};
 if(m.includes('call summary required')||m.includes('pending send')||m.includes('crm_commercial_one_pending_call'))return {status:409,code:'ACTION_BLOCKED'};
 if(m.includes('case unavailable')||m.includes('call unavailable'))return {status:404,code:'NOT_AVAILABLE'};
 if(m.includes('not authorized'))return {status:403,code:'FORBIDDEN'};
 return null;
};
export function normalizeAttention(input={}){
 const clean=(value,required=true)=>{if(typeof value!=='string'||value.trim().length<(required?3:0)||value.length>2000)throw fail(400,'INVALID_ATTENTION');return value.trim()};
 if(!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0||!['nuevo','en_atencion','en_espera','cerrado'].includes(input.state))throw fail(400,'INVALID_ATTENTION');
 const state=input.state;const nextStep=clean(input.nextStep);const discussed=clean(input.discussed),situation=clean(input.situation),distinguishing=clean(input.distinguishing);
 const date=state==='cerrado'?null:input.nextContactAt;
 if(state!=='cerrado'&&(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(date)||!Number.isFinite(Date.parse(date))))throw fail(400,'INVALID_SCHEDULE');
 if(date){const [y,m,d]=date.slice(0,10).split('-').map(Number);const check=new Date(Date.UTC(y,m-1,d));if(check.getUTCFullYear()!==y||check.getUTCMonth()!==m-1||check.getUTCDate()!==d)throw fail(400,'INVALID_SCHEDULE');}
 const reminderHours=input.reminderHours??[24,8];if(!Array.isArray(reminderHours)||reminderHours.length<1||reminderHours.length>5||reminderHours.some(v=>!Number.isSafeInteger(v)||v<1||v>720)||new Set(reminderHours).size!==reminderHours.length)throw fail(400,'INVALID_SCHEDULE');
 const closureOutcome=input.closureOutcome??null;if(closureOutcome!==null&&!['venta_concretada','no_avanzo'].includes(closureOutcome))throw fail(400,'CLOSURE_OUTCOME_REQUIRED');
 const callId=input.callId??null;if(callId!==null&&!uuid.test(callId))throw fail(400,'INVALID_ATTENTION');
 const allowed=['Llamada','Videollamada','Correo electrónico','WhatsApp','Reunión presencial','Nota','Otra gestión'];const managementType=input.managementType??null;if(managementType!==null&&!allowed.includes(managementType))throw fail(400,'INVALID_MANAGEMENT');
 return {expectedVersion:input.expectedVersion,state,nextStep,discussed,situation,distinguishing,nextContactAt:date?new Date(date).toISOString():null,reminderHours:[...reminderHours].sort((a,b)=>b-a),closureOutcome,callId:callId?.toLowerCase()??null,managementType};
}
export function createQaAttentionStore(pool){
 async function run(ctx,operationId,input){
  if(!uuid.test(ctx.actorId)||!uuid.test(ctx.caseId)||!uuid.test(operationId)||!['form','whatsapp'].includes(ctx.channel))throw fail(400,'INVALID_ATTENTION');
  ctx={...ctx,actorId:ctx.actorId.toLowerCase(),caseId:ctx.caseId.toLowerCase()};operationId=operationId.toLowerCase();
  const payload=input===undefined?null:normalizeAttention(input);const hash=payload?createHash('sha256').update(JSON.stringify(payload)).digest('hex'):null;const legacyPayload=payload&&payload.managementType===null?(({managementType,...rest})=>rest)(payload):null;const legacyHash=legacyPayload?createHash('sha256').update(JSON.stringify(legacyPayload)).digest('hex'):null;
  const c=await pool.connect();let began=false;
  try{
   await c.query('BEGIN');began=true;await c.query("SET LOCAL lock_timeout='10s'");await c.query("SET LOCAL statement_timeout='15s'");
   const args=[ctx.actorId,ctx.superadmin===true,ctx.channel,ctx.caseId];
   const role=(await c.query('SELECT public.crm_commercial_team_role($1::uuid,$2::boolean) AS role',args.slice(0,2))).rows[0]?.role;
   if(!['manager','advisor'].includes(role))throw fail(403,'FORBIDDEN');
   const read=ctx.channel==='form'?'crm_commercial_team_form_read':'crm_commercial_team_case_read';
   const current=(await c.query(`SELECT public.${read}($1::uuid,$2::boolean,$3::uuid) AS value`,[ctx.actorId,ctx.superadmin===true,ctx.caseId])).rows[0]?.value;
   if(!current)throw fail(404,'NOT_AVAILABLE');
   await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`crm-attention:${ctx.actorId}:${ctx.channel}:${ctx.caseId}:${operationId}`]);
   const old=(await c.query('SELECT request_hash,result FROM public.crm_qa_attention_receipts WHERE actor_id=$1 AND case_type=$2 AND case_id=$3 AND operation_id=$4',[ctx.actorId,ctx.channel,ctx.caseId,operationId])).rows[0];
   if(old){const legacyMatch=payload?.managementType===null&&legacyHash&&old.request_hash===legacyHash;if(hash&&hash!==old.request_hash&&!legacyMatch)throw fail(409,'IDEMPOTENCY_CONFLICT');await c.query('COMMIT');began=false;return old.result;}
   if(!payload){await c.query('COMMIT');began=false;return {operationId,outcome:'not_found'};}
   await c.query('SAVEPOINT attention_domain');let result;
   try{
    // These original RPCs execute on this SAME PostgreSQL client/transaction.
    let callId=payload.callId;
    if(!callId){const opened=(await c.query('SELECT public.crm_commercial_team_call_open($1::uuid,$2::boolean,$3::text,$4::uuid) AS value',args)).rows[0]?.value;callId=opened?.id;if(!uuid.test(callId))throw fail(503,'CALL_NOT_CONFIRMED');}
    await c.query('SELECT public.crm_commercial_team_call_complete($1::uuid,$2::boolean,$3::text,$4::uuid,$5::uuid,$6::text,$7::text,$8::text,$9::text)',[...args,callId,payload.situation,payload.discussed,payload.distinguishing,payload.managementType]);
    const params=[...args,payload.expectedVersion,payload.state,payload.nextStep,payload.nextContactAt,payload.reminderHours];
    const progress=payload.state==='cerrado'?await c.query('SELECT public.crm_commercial_team_progress_outcome($1::uuid,$2::boolean,$3::text,$4::uuid,$5::bigint,$6::text,$7::text,$8::timestamptz,$9::int[],$10::text,true) AS value',[...params,payload.closureOutcome]):await c.query('SELECT public.crm_commercial_team_progress_scheduled($1::uuid,$2::boolean,$3::text,$4::uuid,$5::bigint,$6::text,$7::text,$8::timestamptz,$9::int[]) AS value',params);
    result={operationId,outcome:'committed',caseId:ctx.caseId,channel:ctx.channel,callId,managementType:payload.managementType,progress:progress.rows[0]?.value};
    await c.query('RELEASE SAVEPOINT attention_domain');
   }catch(error){
    const known=errorCode(error);if(!known)throw error;
    await c.query('ROLLBACK TO SAVEPOINT attention_domain');await c.query('RELEASE SAVEPOINT attention_domain');result={operationId,outcome:'rejected',error:known};
   }
   await c.query('INSERT INTO public.crm_qa_attention_receipts(actor_id,case_type,case_id,operation_id,request_hash,outcome,result) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[ctx.actorId,ctx.channel,ctx.caseId,operationId,hash,result.outcome,JSON.stringify(result)]);
   await c.query('COMMIT');began=false;return result;
  }catch(error){if(began)await c.query('ROLLBACK');throw error;}finally{c.release();}
 }
 return {record:(ctx,id,input)=>run(ctx,id,input),receipt:(ctx,id)=>run(ctx,id)};
}
export function mountQaAttention(app,{pool,api,authUserFromBearer,resolveTrustedSuperadmin,runtime,env}){
 assertQaRuntime(runtime,env);const store=createQaAttentionStore(createQaGuardedPool(pool,{runtime,env}));
 const handler=write=>async(req,res)=>{try{assertQaRuntime(runtime,env);const user=await authUserFromBearer(req);if(!user?.id)return res.status(401).json({code:'UNAUTHENTICATED'});await api.role(user);const ctx={actorId:user.id,superadmin:await resolveTrustedSuperadmin(user)===true,channel:write?req.body?.channel:req.query?.channel,caseId:req.params.id};const value=write?await store.record(ctx,req.params.operationId,req.body):await store.receipt(ctx,req.params.operationId);res.set('Cache-Control','private, no-store');return res.json(value)}catch(error){return res.status(error.status||503).json({code:error.code||'UNAVAILABLE'})}};
 const path='/api/admin/crm/commercial-cases/:id/attention/:operationId';app.post(path,handler(true));app.get(path,handler(false));
}
