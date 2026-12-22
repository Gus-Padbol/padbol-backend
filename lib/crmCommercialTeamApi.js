import {crmReplyLimit,crmReplyLength} from './crmReplyLimits.js';
import {createHash} from 'node:crypto';
import {createManualLead,linkManualConversation,readManualLead,searchManualLeads,updateManualLead} from './crmManualLead.js';
import {updateManualLeadContactOnly} from './crmManualLeadContactOnly.js';
import {loadCrmEmailHistory} from './crmEmailHistory.js';
import {commercialSourceFields,commercialSourceMap} from './crmCommercialSource.js';
import {commercialLastContactMap,commercialMetadataMap} from './crmCommercialMetadata.js';
import {buildCrmEmailCapability} from './crmEmailSender.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MANAGER_ID='7225442b-defd-42c1-a5a2-b9c1c339fa69',QA1_ID='d29ec7e5-f01e-4594-aa30-371ad3194851',OWNER_ID='8beebdbe-e1d7-4607-9bb0-9a7d64701408';
const validCalendarDate=value=>{const y=Number(value.slice(0,4)),m=Number(value.slice(5,7)),d=Number(value.slice(8,10));const date=new Date(Date.UTC(y,m-1,d));return date.getUTCFullYear()===y&&date.getUTCMonth()===m-1&&date.getUTCDate()===d;};
const utcDate=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const fail=(status,code)=>Object.assign(Error(code),{status,code});

const channelPresent=v=>String(v||'').trim().length>0;
const channelTruthy=v=>String(v||'').trim().toLowerCase()==='true';
const MANAGEMENT_TYPES=new Set(['Llamada','Videollamada','Correo electrónico','WhatsApp','Reunión presencial','Nota','Otra gestión']);
const deliveryReason=(type,row)=>{const status=String(row?.deliveryStatus||''),code=row?.deliveryErrorCode;if(type==='whatsapp'){if(status==='failed')return code!==null&&code!==undefined&&String(code)!==''?`WHATSAPP_ERROR_${code}`:'WHATSAPP_DELIVERY_FAILED';if(['sent','delivered','read'].includes(status))return null;return 'WHATSAPP_UNCONFIRMED';}if(status==='failed')return 'EMAIL_FAILED';if(status==='bounced')return 'EMAIL_BOUNCED';if(status==='complained')return 'EMAIL_COMPLAINED';if(['sent','delivered'].includes(status))return null;return 'EMAIL_UNCONFIRMED';};
function buildCommercialChannels(env={}){
 const missing=[];
 for(const key of ['WHATSAPP_META_GRAPH_VERSION','WHATSAPP_META_APP_SECRET','WHATSAPP_META_VERIFY_TOKEN'])if(!channelPresent(env[key]))missing.push(key);
 if(!(channelPresent(env.WHATSAPP_META_ACCESS_TOKEN)||channelPresent(env.WHATSAPP_META_TOKEN_TEST)))missing.push('WHATSAPP_META_ACCESS_TOKEN');
 const email=buildCrmEmailCapability(env);
 const delivery=channelTruthy(env.OUTBOUND_DELIVERY_ENABLED);
 const whatsapp={key:'whatsapp',label:'WhatsApp',connected:null,configured:missing.length===0,reception:'configured',connection:'unverified',missing,outboundEnabled:delivery&&channelTruthy(env.WHATSAPP_CLOUD_SEND_ENABLED)};
 return [
  {key:'form',label:'Formularios',connected:null,configured:true,reception:'configured',connection:'unverified',mode:'inbound',missing:[]},
  {key:'email',label:'Email',connected:null,configured:email.configured===true,reception:(email.missing||[]).length===0?'configured':'missing',connection:'unverified',missing:email.missing||[],outboundEnabled:delivery&&email.enabled===true},
  whatsapp,
  {key:'support',label:'Soporte y reclamos',connected:null,configured:true,reception:'configured',connection:'unverified',mode:'inbound',missing:[]},
  {key:'next_generation',label:'Next Generation',connected:null,configured:true,reception:'configured',connection:'unverified',mode:'inbound',missing:[]},
 ];
}

// Not registered by default. superadmin is determined from the server-side role lookup.
export function createCommercialTeamApi({db,sendClaimed,sendFormClaimed=null,retrieveMemberMedia=null,resolveTrustedSuperadmin,getFollowupReadiness=null,resolveApprovedTemplate=null,analyzeLead=null,channelProbe=null,sendApprovedTemplate=null,translateMessage=null,onNewLead=null,pool=null,env=process.env,fetchImpl=globalThis.fetch}) {
 if(!db?.rpc||typeof sendClaimed!=='function'||typeof resolveTrustedSuperadmin!=='function')throw Error('COMMERCIAL_TEAM_CONFIG_INVALID');
 const rpc=async(name,args)=>{const r=await db.rpc(name,args);if(r.error){const msg=String(r.error.message||'');if(msg.includes('followup not ready')||msg.includes('followup template invalid'))throw fail(409,'FOLLOWUP_NOT_READY');if(msg.includes('closure outcome required'))throw fail(400,'CLOSURE_OUTCOME_REQUIRED');if(msg.includes('closure outcome invalid'))throw fail(400,'INVALID_CLOSURE_OUTCOME');if(msg.includes('account not confirmed'))throw fail(409,'ACCOUNT_NOT_CONFIRMED');if(msg.includes('request details conflict'))throw fail(409,'ADVISOR_REQUEST_DETAILS_CONFLICT');if(msg.includes('request already reviewed'))throw fail(409,'REQUEST_ALREADY_REVIEWED');if(msg.includes('request unavailable'))throw fail(404,'NOT_AVAILABLE');if(msg.includes('assignment conflict'))throw fail(409,'ASSIGNMENT_CONFLICT');if(msg.includes('visibility conflict'))throw fail(409,'VISIBILITY_CONFLICT');if(msg.includes('pending send')||msg.includes('advisor has active cases')||msg.includes('call summary required')||msg.includes('crm_commercial_one_pending_call'))throw fail(409,'ACTION_BLOCKED');if(msg.includes('case unavailable')||msg.includes('advisor unavailable')||msg.includes('call unavailable'))throw fail(404,'NOT_AVAILABLE');if(msg.includes('self deactivation'))throw fail(409,'SELF_DEACTIVATION_FORBIDDEN');if(msg.includes('reassignment required'))throw fail(409,'REASSIGNMENT_REQUIRED');if(msg.includes('reassignment invalid'))throw fail(400,'INVALID_REASSIGNMENT');if(msg.includes('retry request conflict'))throw fail(409,'RETRY_REQUEST_CONFLICT');if(msg.includes('delivery not failed'))throw fail(409,'DELIVERY_NOT_FAILED');if(msg.includes('not authorized'))throw fail(403,'FORBIDDEN');throw fail(503,'UNAVAILABLE');}return r.data;};
 const context=async user=>{if(!uuid.test(String(user?.id||''))||!user?.email)throw fail(401,'UNAUTHENTICATED');const admin=(await resolveTrustedSuperadmin(user))===true;const args={p_actor:user.id,p_superadmin:admin};const role=await rpc('crm_commercial_team_role',args);if(!['manager','advisor'].includes(role))throw fail(403,'FORBIDDEN');return {...args,role,owner:admin&&user.id==='8beebdbe-e1d7-4607-9bb0-9a7d64701408'&&String(user.email).trim().toLowerCase()==='padbolinternacional@gmail.com'};};
 const checkId=id=>{if(!uuid.test(String(id||'')))throw fail(404,'NOT_AVAILABLE');return id;};
 const management=ctx=>{if(ctx.role!=='manager')throw fail(403,'FORBIDDEN');};
 const approver=(ctx,user)=>ctx.owner===true||(ctx.role==='manager'&&(ctx.p_actor===QA1_ID||(ctx.p_actor===MANAGER_ID&&String(user?.email||'').trim().toLowerCase()==='sm@padbol.com')));
 const readScoped=async(ctx,type,id)=>{
  let v=await rpc(type==='form'?'crm_commercial_team_form_read':'crm_commercial_team_case_read',{...ctxArgs(ctx),[type==='form'?'p_id':'p_case']:id});
  if(!v)throw fail(404,'NOT_AVAILABLE');
  // Historical media projection omitted progress fields; recover them only from an authorized projection.
  if(type==='whatsapp' && v.progressState===undefined){const list=await rpc('crm_commercial_team_case_list',ctxArgs(ctx));const item=Array.isArray(list)?list.find(c=>c.id===id):null;if(item)v={...v,progressState:item.progressState,nextStep:item.nextStep};}
  const schedule=await rpc('crm_commercial_team_schedule_read',{...ctxArgs(ctx),p_type:type,p_case:id});
  const calls=await rpc('crm_commercial_team_calls_list',{...ctxArgs(ctx),p_type:type,p_case:id});
  const latest=Array.isArray(calls)?calls.find(c=>c?.managementType):null;
  return {...v,nextContactAt:utcDate(schedule?.nextContactAt),reminderHours:schedule?.reminderHours ?? [24,8],closureOutcome:schedule?.closureOutcome??null,managementType:latest?.managementType??null};
 };

 const assertWhatsappWindow=async(ctx,type,id)=>{const scoped=await readScoped(ctx,type,id);const inbound=Array.isArray(scoped.inbound)?scoped.inbound:[];const latest=inbound.map(x=>Date.parse(x?.received_at||x)).filter(Number.isFinite).sort((a,b)=>b-a)[0];if(latest==null||latest>Date.now()||Date.now()-latest>24*60*60*1000)throw fail(409,'WHATSAPP_WINDOW_CLOSED');return {lastInboundAt:new Date(latest).toISOString()};};
 const deliveryStatusFor=async(ctx,type,id)=>{
  await readScoped(ctx,type,id);
  let result;
  try{result=await rpc('crm_commercial_team_delivery_status',{...ctxArgs(ctx),p_type:type,p_case:id});}
  catch(error){if(error?.status===503)throw fail(503,'DELIVERY_STATUS_UNAVAILABLE');throw error;}
  if(!result||typeof result!=='object'||!Array.isArray(result.replies))throw fail(503,'DELIVERY_STATUS_UNAVAILABLE');
  const replies=result.replies.map(r=>({...r,reason:deliveryReason(type,r)}));
  return {...result,replies};
 };

 const advisorReadback=async(ctx,id)=>{
  const rows=await rpc('crm_commercial_team_advisors_list',ctxArgs(ctx));
  if(!Array.isArray(rows))throw fail(503,'ADVISOR_READBACK_UNAVAILABLE');
  return rows.find(x=>String(x?.id||'')===String(id))||null;
 };
 const referralReadbackInternal=async(ctx,type,id,activityId=null,{before=null}={})=>{
  if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');
  checkId(id);if(activityId!=null)checkId(activityId);
  if(typeof db?.from!=='function')throw fail(503,'REFERRAL_READBACK_UNAVAILABLE');
  const scoped=before||await readScoped(ctx,type,id);
  if(!scoped)throw fail(404,'NOT_AVAILABLE');
  let conversationId=type==='form'?id:null;
  if(type==='whatsapp'){
   const linked=await db.from('crm_commercial_cases').select('conversation_id').eq('id',id).maybeSingle();
   if(linked?.error)throw fail(503,'REFERRAL_READBACK_UNAVAILABLE');
   if(!linked?.data?.conversation_id)throw fail(404,'NOT_AVAILABLE');
   conversationId=String(linked.data.conversation_id);
  }
  let auditQuery=db.from('crm_commercial_team_audit').select('id,actor_id,action,subject_id,details,created_at').eq('action','case_referred').eq('subject_id',id)
   .filter('details->>channel','eq',type).filter('details->>conversationId','eq',conversationId);
  if(activityId!=null)auditQuery=auditQuery.filter('details->>activityId','eq',activityId);
  else auditQuery=auditQuery.order('id',{ascending:false}).limit(1);
  const audit=await auditQuery;
  if(audit?.error||!Array.isArray(audit?.data))throw fail(503,'REFERRAL_READBACK_UNAVAILABLE');
  // Re-check the authorized case scope after the async audit/readback query.
  await readScoped(ctx,type,id);
  if(!audit.data.length)throw fail(404,'REFERRAL_NOT_FOUND');
  const match=audit.data[0],d=match?.details;
  if(!match||match.action!=='case_referred'||String(match.subject_id||'')!==String(id)||!d||typeof d!=='object'||Array.isArray(d)
   ||d.channel!==type||String(d.conversationId||'')!==conversationId||(activityId!=null&&String(d.activityId||'')!==String(activityId))
   ||typeof d.activityId!=='string'||!d.activityId.trim()||typeof d.to!=='string'||!d.to.trim()||typeof d.why!=='string'||!d.why.trim()||typeof d.note!=='string')throw fail(503,'REFERRAL_READBACK_UNAVAILABLE');
  return {channel:type,caseId:id,conversationId,activityId:String(d.activityId),state:'derivado',to:d.to,why:d.why,note:d.note,actorId:String(match.actor_id||''),createdAt:typeof match.created_at==='string'?match.created_at:null};
 };

 const whatsappTemplateCheckInternal=async(ctx,user,type,id,language,templateKey)=>{
  checkId(id);
  const key=typeof templateKey==='string'?templateKey.trim():'';
  if(type!=='whatsapp'||!['es','en'].includes(language)||!key||key.length<3||key.length>120)throw fail(400,'INVALID_FOLLOWUP');
  const scoped=await readScoped(ctx,type,id);
  const inbound=Array.isArray(scoped.inbound)?scoped.inbound:[];
  const currentOrigin=typeof scoped.origin==='string'?scoped.origin.trim():'';
  if(!/^whatsapp:[0-9]{5,30}$/.test(currentOrigin))throw fail(409,'TEMPLATE_WINDOW_UNKNOWN');
  for(const item of inbound){
   if(typeof item?.origin!=='string'||!item.origin.trim())throw fail(409,'TEMPLATE_WINDOW_UNKNOWN');
  }
  const relevant=inbound.filter(item=>item.origin===currentOrigin);
  if(!relevant.length)throw fail(409,'TEMPLATE_WINDOW_UNKNOWN');
  const now=Date.now();let latest=null;
  for(const item of relevant){
   const raw=item?.received_at;
   const parsed=typeof raw==='string'&&raw.trim()?Date.parse(raw):NaN;
   if(!Number.isFinite(parsed)||parsed<0||parsed>now)throw fail(409,'TEMPLATE_WINDOW_UNKNOWN');
   if(latest===null||parsed>latest)latest=parsed;
  }
  if(latest===null)throw fail(409,'TEMPLATE_WINDOW_UNKNOWN');
  const outside24h=now-latest>24*60*60*1000;
  const checkedAt=new Date().toISOString();
  const readiness=typeof getFollowupReadiness==='function'?await getFollowupReadiness({user,superadmin:ctx.p_superadmin,type,caseId:id,language,templateKey:key}):null;
  let approved=readiness?.ready===true&&readiness.language===language&&readiness.templateKey===key;
  if(!approved&&typeof resolveApprovedTemplate==='function'){
   const resolved=await resolveApprovedTemplate({user,superadmin:ctx.p_superadmin,type,caseId:id,language,templateKey:key});
   approved=resolved?.approved===true&&resolved.key===key&&resolved.language===language;
  }
  if(!approved)throw fail(409,'TEMPLATE_NOT_APPROVED');
  return {channel:'whatsapp',window:{outside24h,lastInboundAt:new Date(latest).toISOString(),checkedAt},template:{key,language,approved:true},wouldSend:false,sent:false};
 };
 return {
  async followupReadiness(user,type,id,language='es'){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type)||!['es','en'].includes(language))throw fail(400,'INVALID_FOLLOWUP');await readScoped(ctx,type,id);if(typeof getFollowupReadiness!=='function')return {ready:false,enabled:false,templatesReady:false,reason:'El envío automático de seguimientos todavía no está habilitado.',scheduleHours:[48,120,192]};return getFollowupReadiness({user,superadmin:ctx.p_superadmin,type,caseId:id,language});},
 async manualSearch(user,query){await context(user);return searchManualLeads(db,query);},
  async manualCreate(user,payload){const ctx=await context(user);const result=await createManualLead(db,{actor:ctx.p_actor,superadmin:ctx.p_superadmin,role:ctx.role,email:user.email},payload);if(!result?.existing&&result?.conversationId&&typeof onNewLead==='function'){try{await onNewLead({conversationId:result.conversationId,caseType:'form'});}catch{/* notification is best-effort; the lead remains created */}}return result;},
  async manualRead(user,id){const ctx=await context(user);checkId(id);return readManualLead(db,{actor:ctx.p_actor,superadmin:ctx.p_superadmin},id);},
  async manualUpdate(user,id,payload){const ctx=await context(user);checkId(id);if(payload?.contactOnly===true)return updateManualLeadContactOnly(pool,db,{actor:ctx.p_actor,superadmin:ctx.p_superadmin,email:user.email},id,payload);return updateManualLead(db,{actor:ctx.p_actor,superadmin:ctx.p_superadmin,email:user.email},id,payload);},
  async manualLink(user,id,targetId){const ctx=await context(user);checkId(id);return linkManualConversation(db,{actor:ctx.p_actor,superadmin:ctx.p_superadmin,email:user.email},id,targetId);},
  async role(user){const ctx=await context(user);return {role:ctx.role,canApproveAdvisors:approver(ctx,user)};},
  async list(user){
    const ctx=await context(user);
    const [wa,forms,schedules]=await Promise.all([rpc('crm_commercial_team_case_list',ctxArgs(ctx)),rpc('crm_commercial_team_form_list',ctxArgs(ctx)),rpc('crm_commercial_team_schedule_list',ctxArgs(ctx))]);
    const agenda=new Map((schedules||[]).map(x=>[`${x.channel}:${x.id}`,x]));
    const sources=await commercialSourceMap(db,(forms||[]).map(x=>x.id));
    const cases=[...(wa||[]).map(x=>({...x,channel:'whatsapp'})),...(forms||[])].map(x=>{
      const schedule=agenda.get(`${x.channel}:${x.id}`);
      const conversationId=schedule?.conversationId||(x.channel==='form'?x.id:undefined);
      return {...x,...(x.channel==='whatsapp'?commercialSourceFields({source_channel:'whatsapp',origin:'whatsapp:1376102838911694'}):sources.get(x.id)||commercialSourceFields()),conversationId,nextContactAt:utcDate(schedule?.nextContactAt),reminderHours:schedule?.reminderHours??[24,8],closureOutcome:schedule?.closureOutcome??null};
    });
    const metadata=await commercialMetadataMap(db,{conversationIds:cases.map(x=>x.conversationId).filter(Boolean),formConversationIds:cases.filter(x=>x.channel==='form').map(x=>x.conversationId).filter(Boolean)});
    const lastContacts=await commercialLastContactMap(db,{conversationIds:cases.map(x=>x.conversationId).filter(Boolean)});
    return {cases:cases.map(x=>{const key=x.conversationId?String(x.conversationId).toLowerCase():'';const extra=key?metadata.get(key):null;const last=key?lastContacts.get(key):null;return {...x,...(last||{lastContactAt:null,lastContactVerified:false}),...(extra||{})};})};
  },
  async read(user,type,id){
    const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(404,'NOT_AVAILABLE');
    let value=await readScoped(ctx,type,id),source,conversationId=type==='form'?id:null;
    if(type==='whatsapp'){
      source=commercialSourceFields({source_channel:'whatsapp',origin:'whatsapp:1376102838911694'});
      if(typeof db.from==='function'){
        try{const linked=await db.from('crm_commercial_cases').select('conversation_id').eq('id',id).maybeSingle();if(!linked?.error&&linked?.data?.conversation_id)conversationId=String(linked.data.conversation_id);}catch{/* metadata is optional; never widen the case scope */}
      }
    }else{
      source=(await commercialSourceMap(db,[id])).get(id.toLowerCase());
      if(source){const fresh=await rpc('crm_commercial_team_form_read',{...ctxArgs(ctx),p_id:id});if(!fresh)throw fail(404,'NOT_AVAILABLE');value={...value,...fresh};}
      source=source||commercialSourceFields();
    }
    const metadata=conversationId?await commercialMetadataMap(db,{conversationIds:[conversationId],formConversationIds:type==='form'?[conversationId]:[]}):new Map();
    return {...value,...(source||{}),...(conversationId&&metadata.get(String(conversationId).toLowerCase())||{})};
  },
  async translate(user,input={}){
   const ctx=await context(user);
   const text=typeof input.text==='string'?input.text.trim():'';
   if(!text||text.length>12000)throw fail(400,'TRANSLATION_INVALID','El mensaje no se puede traducir.');
   const channel=['whatsapp','email','form'].includes(input.channel)?input.channel:'unknown';
   if(typeof translateMessage!=='function')throw fail(503,'TRANSLATION_UNAVAILABLE');
   const result=await translateMessage({pool,db,text,channel,env,fetchImpl});
   return {...result,originalUnchanged:true,actor:ctx.actor};
  },
  async emailHistory(user,type,id){
   const ctx=await context(user);checkId(id);if(type!=='form')throw fail(404,'NOT_AVAILABLE');
   const allowed=async()=>{if(!await rpc('crm_commercial_team_form_read',{...ctxArgs(ctx),p_id:id}))throw fail(404,'NOT_AVAILABLE');};
   await allowed();
   const history=await loadCrmEmailHistory(db,id);
   await allowed();
   return history;
  },
  async resolveConversation(user,id){
   const ctx=await context(user);checkId(id);
   // Resolve a stored relationship, then enforce the same RPC scope as the commercial workspace.
   const conv=await db.from('crm_conversations').select('id,source_channel,origin').eq('id',id).maybeSingle();
   if(conv.error)throw fail(503,'UNAVAILABLE');if(!conv.data)throw fail(404,'NOT_AVAILABLE');
   const whatsapp=conv.data.source_channel==='whatsapp';let caseId=id;
   if(whatsapp){const linked=await db.from('crm_commercial_cases').select('id').eq('conversation_id',id).in('status',['open','suspended']).maybeSingle();if(linked.error)throw fail(503,'UNAVAILABLE');if(!linked.data)throw fail(404,'NOT_AVAILABLE');caseId=linked.data.id;}
   const v=await readScoped(ctx,whatsapp?'whatsapp':'form',caseId);return {...v,channel:whatsapp?'whatsapp':'form',...commercialSourceFields(conv.data)};
  },
  async advisors(user){const ctx=await context(user);management(ctx);return {advisors:await rpc('crm_commercial_team_advisors_list',ctxArgs(ctx))||[]};},
  async addAdvisor(user,email,name='',territory='',agreedConditions=''){const ctx=await context(user);if(!approver(ctx,user))throw fail(403,'FORBIDDEN');if(typeof email!=='string'||email.length>254||!/^\S+@\S+\.\S+$/.test(email.trim())||typeof name!=='string'||name.length>120||typeof territory!=='string'||territory.length>240||typeof agreedConditions!=='string'||agreedConditions.length>2000)throw fail(400,'INVALID_ADVISOR_REQUEST');const normalized=email.trim().toLowerCase();const result=await rpc('crm_commercial_advisor_request',{...ctxArgs(ctx),p_email:normalized,p_name:name.trim(),p_territory:territory.trim(),p_agreed_conditions:agreedConditions.trim()});if(result?.email!==undefined&&String(result.email).trim().toLowerCase()!==normalized)throw fail(503,'ADVISOR_ENABLE_UNCONFIRMED');if(result?.status==='pending'||result?.status==='pending_verification')return result;if(result?.status!=='approved'||!uuid.test(String(result?.advisorId||'')))throw fail(503,'ADVISOR_ENABLE_UNCONFIRMED');const advisor=await advisorReadback(ctx,result.advisorId);if(!advisor||advisor.active!==true||String(advisor.id||'')!==String(result.advisorId)||String(advisor.email||'').trim().toLowerCase()!==normalized)throw fail(503,'ADVISOR_ENABLE_UNCONFIRMED');return {...result,advisor};},
  async advisorRequests(user){const ctx=await context(user);management(ctx);return {requests:await rpc('crm_commercial_advisor_requests_list',ctxArgs(ctx))||[],canApprove:approver(ctx,user)};},
  async decideAdvisor(user,id,decision,note=''){const ctx=await context(user);if(!approver(ctx,user))throw fail(403,'FORBIDDEN');checkId(id);if(!['approved','rejected'].includes(decision)||typeof note!=='string'||note.length>1000)throw fail(400,'INVALID_ADVISOR_DECISION');return rpc('crm_commercial_advisor_request_decide',{...ctxArgs(ctx),p_request:id,p_decision:decision,p_note:note.trim()});},
  async advisorCases(user,id){const ctx=await context(user);management(ctx);checkId(id);const [wa,forms]=await Promise.all([rpc('crm_commercial_team_case_list',ctxArgs(ctx)),rpc('crm_commercial_team_form_list',ctxArgs(ctx))]);const cases=[...(wa||[]).map(x=>({...x,channel:'whatsapp'})),...(forms||[])].filter(x=>String(x.assignedAdvisor?.id||'')===String(id)).map(x=>({id:x.id,channel:x.channel||'whatsapp',status:x.status,version:x.version,assignedAdvisor:x.assignedAdvisor||null,contact:x.contact||null,lastMessageAt:x.lastMessageAt||null}));return {advisorId:id,cases};},
  async disableAdvisor(user,id,reassignTo=null){const ctx=await context(user);if(!approver(ctx,user))throw fail(403,'FORBIDDEN');checkId(id);if(String(id).toLowerCase()===String(ctx.p_actor).toLowerCase())throw fail(409,'SELF_DEACTIVATION_FORBIDDEN');if(reassignTo!=null){if(!uuid.test(String(reassignTo)))throw fail(400,'INVALID_REASSIGNMENT');if(String(reassignTo).toLowerCase()===String(id).toLowerCase())throw fail(400,'INVALID_REASSIGNMENT');}const result=await rpc('crm_commercial_advisor_disable_reassign',{...ctxArgs(ctx),p_advisor:id,p_reassign_to:reassignTo??null});if(!result||typeof result!=='object'||String(result.id||'')!==String(id)||result.active!==false||!Number.isSafeInteger(result.reassigned)||result.reassigned<0||(reassignTo==null?result.reassignTo!=null:String(result.reassignTo||'')!==String(reassignTo)))throw fail(503,'ADVISOR_DISABLE_UNCONFIRMED');const advisor=await advisorReadback(ctx,id);if(!advisor||advisor.active!==false)throw fail(503,'ADVISOR_DISABLE_UNCONFIRMED');if(reassignTo!=null){const destination=await advisorReadback(ctx,reassignTo);if(!destination||destination.active!==true)throw fail(503,'ADVISOR_DISABLE_UNCONFIRMED');}return {ok:true,...result,advisor:{id:advisor.id,active:advisor.active,reassignTo:result.reassignTo??null,reassignedCount:result.reassigned}};},
  async enableAdvisor(user,id){const ctx=await context(user);if(!approver(ctx,user))throw fail(403,'FORBIDDEN');checkId(id);const advisor=await advisorReadback(ctx,id);if(!advisor)throw fail(404,'NOT_AVAILABLE');if(advisor.active===true)return {advisor,active:true,changed:false};const normalized=String(advisor.email||'').trim().toLowerCase();const result=await rpc('crm_commercial_advisor_request',{...ctxArgs(ctx),p_email:normalized,p_name:'',p_territory:'',p_agreed_conditions:''});if(result?.email!==undefined&&String(result.email).trim().toLowerCase()!==normalized)throw fail(503,'ADVISOR_ENABLE_UNCONFIRMED');if(result?.status==='pending'||result?.status==='pending_verification')return {advisor,active:false,changed:false,status:result.status,request:result};if(result?.status!=='approved'||!uuid.test(String(result?.advisorId||''))||String(result.advisorId)!==String(id))throw fail(503,'ADVISOR_ENABLE_UNCONFIRMED');const persisted=await advisorReadback(ctx,result.advisorId);if(!persisted||persisted.active!==true||String(persisted.id||'')!==String(result.advisorId)||String(persisted.email||'').trim().toLowerCase()!==normalized)throw fail(503,'ADVISOR_ENABLE_UNCONFIRMED');return {advisor:persisted,active:true,changed:true,status:'approved',request:result};},
  async assign(user,type,id,advisor,version){const ctx=await context(user);management(ctx);checkId(id);checkId(advisor);if(!Number.isSafeInteger(version)||version<0||!['form','whatsapp'].includes(type))throw fail(400,'INVALID_ASSIGNMENT');const wa=type==='whatsapp';const result=await rpc(wa?'crm_commercial_case_assign':'crm_commercial_form_assign',{...ctxArgs(ctx),[wa?'p_case':'p_conversation']:id,p_advisor:advisor,p_version:version});return {case:{id:result.id,version:result.assignmentVersion,assignedAdvisor:{id:result.assignedAdvisorId}}};},
  async followupStart(user,type,id,language,consentEvidence,templateKey){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type)||!['es','en'].includes(language)||typeof consentEvidence!=='string'||consentEvidence.trim().length<3||consentEvidence.length>2000||typeof templateKey!=='string'||templateKey.trim().length<3||templateKey.length>120)throw fail(400,'INVALID_FOLLOWUP');await readScoped(ctx,type,id);const readiness=typeof getFollowupReadiness==='function'?await getFollowupReadiness({user,superadmin:ctx.p_superadmin,type,caseId:id,language,templateKey:templateKey.trim()}):null;if(readiness?.ready!==true||readiness.language!==language||readiness.templateKey!==templateKey.trim())throw fail(409,'FOLLOWUP_NOT_READY');return rpc('crm_commercial_followup_enable',{...ctxArgs(ctx),p_type:type,p_case:id,p_language:language,p_consent_evidence:consentEvidence.trim(),p_template_key:templateKey.trim()});},
  async followupCancel(user,type,id){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_FOLLOWUP');return rpc('crm_commercial_followup_cancel',{...ctxArgs(ctx),p_type:type,p_case:id});},
  async deliveryStatus(user,type,id){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');return deliveryStatusFor(ctx,type,id);},
  async retryReply(user,type,id,replyId,requestId){const ctx=await context(user);checkId(id);checkId(replyId);checkId(requestId);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');if(type==='form'&&typeof sendFormClaimed!=='function')throw fail(409,'CHANNEL_UNAVAILABLE');if(type==='whatsapp')await assertWhatsappWindow(ctx,type,id);const delivery=await deliveryStatusFor(ctx,type,id);const item=(delivery.replies||[]).find(r=>String(r.replyId)===String(replyId));if(!item||String(item.deliveryStatus)!=='failed')throw fail(409,'DELIVERY_NOT_RETRYABLE');const h=createHash('sha256').update(`${id.toLowerCase()}:${type}:${replyId.toLowerCase()}:${requestId.toLowerCase()}`).digest('hex');const retryReplyId=`${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;const plan=await rpc('crm_commercial_team_retry_begin',{...ctxArgs(ctx),p_type:type,p_case:id,p_reply:replyId,p_request:requestId,p_retry:retryReplyId});if(!plan?.retryReplyId||typeof plan?.body!=='string'||!plan.body.trim())throw fail(503,'RETRY_NOT_CONFIRMED');const form=type==='form';const claim=await rpc(form?'crm_commercial_team_form_claim_reply':'crm_commercial_team_claim_reply',{...ctxArgs(ctx),[form?'p_case':'p_case_id']:id,p_reply_id:plan.retryReplyId,p_body:plan.body.trim()});if(claim?.blocked)throw fail(409,'REPLY_PENDING');if(!claim?.created)return {retryOf:replyId,requestId,retryReplyId:plan.retryReplyId,status:'already_attempted',delivery:await deliveryStatusFor(ctx,type,id)};const attempt=await (form?sendFormClaimed:sendClaimed)({caseId:id,actorId:user.id,replyId:plan.retryReplyId,superadmin:ctx.p_superadmin});const status=attempt?.status==='sent'?(typeof attempt?.providerMessageId==='string'&&attempt.providerMessageId?'sent':'unconfirmed'):(attempt?.status||'unconfirmed');const after=await deliveryStatusFor(ctx,type,id);return {retryOf:replyId,requestId,retryReplyId:plan.retryReplyId,status,acknowledged:status==='sent',providerMessageId:attempt?.providerMessageId??null,delivery:after};},
  async whatsappTemplateCheck(user,type,id,language,templateKey){const ctx=await context(user);return whatsappTemplateCheckInternal(ctx,user,type,id,language,templateKey);},
  async whatsappTemplateSend(user,type,id,language,templateKey,requestId){const ctx=await context(user);if(typeof requestId!=='string'||!uuid.test(requestId))throw fail(400,'INVALID_FOLLOWUP');if(typeof sendApprovedTemplate!=='function')throw fail(409,'TEMPLATE_TRANSPORT_UNAVAILABLE');const check=await whatsappTemplateCheckInternal(ctx,user,type,id,language,templateKey);if(check.window.outside24h!==true&&check.window.lastInboundAt!==null)throw fail(409,'TEMPLATE_ONLY_OUTSIDE_24H');const sent=await sendApprovedTemplate({user,superadmin:ctx.p_superadmin,type,caseId:id,language,templateKey:templateKey.trim(),requestId,window:check.window});const ack=sent?.status==='sent'&&typeof sent?.providerMessageId==='string'&&sent.providerMessageId.trim().length>0;const status=ack?'sent':(sent?.status&&sent.status!=='sent'?sent.status:'unconfirmed');return {channel:'whatsapp',requestId,template:{key:templateKey.trim(),language},window:check.window,status,acknowledged:status==='sent',providerMessageId:ack?sent.providerMessageId:null,sent:status==='sent'};},
  async channels(user){const ctx=await context(user);management(ctx);let channels=buildCommercialChannels(env);let probeError=null;let probeVerified=false;if(typeof channelProbe==='function'){try{const probed=await channelProbe({key:null,env});if(probed?.verified===true){const map=new Map((Array.isArray(probed.channels)?probed.channels:[]).map(c=>[c.key,c]));let applied=false;channels=channels.map(c=>{const p=map.get(c.key);if(!p||p.verified!==true||typeof p.connected!=='boolean')return c;applied=true;return {...c,connected:p.connected,verified:true,connection:p.connected?'connected':'unavailable',...(p?.reason?{reason:p.reason}:{}),...(p?.checkedAt?{checkedAt:p.checkedAt}:{})};});probeVerified=applied;}}catch{probeError='CHANNEL_PROBE_FAILED';}}return {channels,probeVerified,probeError,flags:{outboundDeliveryEnabled:channelTruthy(env.OUTBOUND_DELIVERY_ENABLED),backgroundJobsEnabled:channelTruthy(env.BACKGROUND_JOBS_ENABLED),pushSendEnabled:channelTruthy(env.PUSH_SEND_ENABLED)}};},
  async reconnectChannel(user,key){const ctx=await context(user);management(ctx);const found=buildCommercialChannels(env).find(c=>c.key===key);if(!found)throw fail(404,'NOT_AVAILABLE');if(typeof channelProbe!=='function')throw fail(409,'CHANNEL_CONNECTOR_UNAVAILABLE');const result=await channelProbe({key,env,reconnect:true});const reconnectAttempted=result?.reconnectAttempted===true||(result?.reconnectAttempted===undefined&&result?.verified===true);if(result?.verified!==true||result?.connected!==true)return {channel:key,connected:false,configured:found.configured,verified:false,reconnectAttempted,sent:false,reason:result?.reason||'CHANNEL_CONNECTION_UNAVAILABLE'};return {channel:key,connected:true,configured:found.configured,verified:true,reconnectAttempted,sent:false};},
  async agendaComplete(user,type,id,nextContactAt=null,reminderHours=[24,8]){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type)||nextContactAt!==null&&nextContactAt!==undefined&&(typeof nextContactAt!=='string'||!Number.isFinite(Date.parse(nextContactAt))))throw fail(400,'INVALID_SCHEDULE');if(!Array.isArray(reminderHours)||reminderHours.length<1||reminderHours.length>5||reminderHours.some(h=>!Number.isSafeInteger(h)||h<1||h>720)||new Set(reminderHours).size!==reminderHours.length)throw fail(400,'INVALID_SCHEDULE');await readScoped(ctx,type,id);return rpc('crm_commercial_team_agenda_complete',{...ctxArgs(ctx),p_type:type,p_case:id,p_next_contact_at:nextContactAt??null,p_reminder_hours:reminderHours});},
  async agendaReschedule(user,type,id,nextContactAt,reminderHours=[24,8]){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type)||typeof nextContactAt!=='string'||!Number.isFinite(Date.parse(nextContactAt))||Date.parse(nextContactAt)<=Date.now()||!Array.isArray(reminderHours)||reminderHours.length<1||reminderHours.length>5||reminderHours.some(h=>!Number.isSafeInteger(h)||h<1||h>720)||new Set(reminderHours).size!==reminderHours.length)throw fail(400,'INVALID_SCHEDULE');await readScoped(ctx,type,id);return rpc('crm_commercial_team_agenda_reschedule',{...ctxArgs(ctx),p_type:type,p_case:id,p_next_contact_at:nextContactAt,p_reminder_hours:reminderHours});},
  async agendaCompleted(user){const ctx=await context(user);return {completed:await rpc('crm_commercial_team_agenda_completed_list',ctxArgs(ctx))||[]};},
  async referralReadback(user,type,id,activityId=null){const ctx=await context(user);checkId(id);if(activityId!=null)checkId(activityId);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');return referralReadbackInternal(ctx,type,id,activityId??null);},
  async refer(user,type,id,payload={}){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');const to=typeof payload.to==='string'?payload.to.trim():'';const why=typeof payload.why==='string'?payload.why.trim():'';const note=typeof payload.note==='string'?payload.note.trim():'';if(!to||to.length>200||!why||why.length>200||note.length>2000)throw fail(400,'INVALID_REFERRAL');await readScoped(ctx,type,id);return rpc('crm_commercial_team_refer',{...ctxArgs(ctx),p_type:type,p_case:id,p_to:to,p_why:why,p_note:note});},
  async requestAnalysis(user,type,id,requestId){const ctx=await context(user);checkId(id);checkId(requestId);if(type!=='form')throw fail(400,'INVALID_CHANNEL');if(typeof analyzeLead!=='function')throw fail(503,'ANALYSIS_PROVIDER_UNAVAILABLE');await readScoped(ctx,type,id);const pending=await rpc('crm_commercial_team_request_analysis',{...ctxArgs(ctx),p_case:id,p_request:requestId});if(pending?.status==='ready')return pending;if(pending?.status!=='pending')throw fail(503,'ANALYSIS_UNAVAILABLE');try{await analyzeLead({user,superadmin:ctx.p_superadmin,caseId:id,conversationId:pending.conversationId??id,requestId});}catch(error){try{await rpc('crm_commercial_team_analysis_failed',{...ctxArgs(ctx),p_case:id,p_request:requestId,p_reason:String(error?.code||error?.message||'ANALYSIS_FAILED').slice(0,500)});}catch{}throw fail(503,'ANALYSIS_FAILED');}const readback=await rpc('crm_commercial_team_request_analysis',{...ctxArgs(ctx),p_case:id,p_request:requestId});if(readback?.status==='ready')return readback;return {...readback,status:readback?.status||'pending'};},
  async hideTest(user,type,id,expectedVersion=null){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');if(expectedVersion!==null&&expectedVersion!==undefined&&(!Number.isSafeInteger(expectedVersion)||expectedVersion<0))throw fail(400,'INVALID_VISIBILITY');await readScoped(ctx,type,id);return rpc('crm_commercial_team_hide_test',{...ctxArgs(ctx),p_type:type,p_case:id,p_hide:true,p_expected:expectedVersion??null});},
  async progress(user,type,id,version,state,nextStep,nextContactAt,reminderHours,closureOutcome){const ctx=await context(user);checkId(id);if(closureOutcome!==undefined&&closureOutcome!==null&&(!['venta_concretada','no_avanzo'].includes(closureOutcome)||state!=='cerrado'))throw fail(400,'INVALID_CLOSURE_OUTCOME');if(!['form','whatsapp'].includes(type)||!Number.isSafeInteger(version)||version<0||!['nuevo','en_atencion','en_espera','cerrado'].includes(state)||typeof nextStep!=='string'||nextStep.length>2000)throw fail(400,'INVALID_PROGRESS');if(state!=='cerrado'&&nextStep.trim().length<3)throw fail(400,'NEXT_STEP_REQUIRED');if(state!=='nuevo'){const calls=await rpc('crm_commercial_team_calls_list',{...ctxArgs(ctx),p_type:type,p_case:id});if(!(calls||[]).some(c=>c.status==='completed'))throw fail(409,'CALL_SUMMARY_REQUIRED');}if(state!=='cerrado'&&(nextContactAt===undefined||nextContactAt===null))throw fail(400,'NEXT_CONTACT_REQUIRED');if(nextContactAt===undefined)nextContactAt=null;if(reminderHours===undefined)reminderHours=[24,8];if(nextContactAt!==null&&(typeof nextContactAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(nextContactAt)||!Number.isFinite(Date.parse(nextContactAt))||!validCalendarDate(nextContactAt)))throw fail(400,'INVALID_SCHEDULE');if(!Array.isArray(reminderHours)||reminderHours.length<1||reminderHours.length>5||reminderHours.some(h=>!Number.isSafeInteger(h)||h<1||h>720)||new Set(reminderHours).size!==reminderHours.length||(state!=='cerrado'&&nextContactAt!==null&&Date.parse(nextContactAt)<=Date.now()))throw fail(400,'INVALID_SCHEDULE');return rpc(state==='cerrado'?'crm_commercial_team_progress_outcome':'crm_commercial_team_progress_scheduled',{...ctxArgs(ctx),p_type:type,p_case:id,p_version:version,p_state:state,p_next:nextStep,p_next_contact_at:state==='cerrado'?null:nextContactAt,p_reminder_hours:[...reminderHours].sort((a,b)=>b-a),...(state==='cerrado'?{p_outcome:closureOutcome??null,p_update_schedule:true}:{})});},
  async activity(user,type,id,body){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type)||typeof body!=='string'||!body.trim()||body.length>2000)throw fail(400,'INVALID_ACTIVITY');return rpc('crm_commercial_team_activity',{...ctxArgs(ctx),p_type:type,p_case:id,p_body:body});},
  async activities(user,type,id){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_ACTIVITY');return {activities:await rpc('crm_commercial_team_activity_list',{...ctxArgs(ctx),p_type:type,p_case:id})||[]};},
  async calls(user,type,id){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');const calls=await rpc('crm_commercial_team_calls_list',{...ctxArgs(ctx),p_type:type,p_case:id})||[];return {calls:calls.map(c=>({...c,managementType:c.managementType??null}))};},
  async openCall(user,type,id){const ctx=await context(user);checkId(id);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');return rpc('crm_commercial_team_call_open',{...ctxArgs(ctx),p_type:type,p_case:id});},
  async completeCall(user,type,id,callId,situation,discussed,distinguishing,managementType=null){const ctx=await context(user);checkId(id);checkId(callId);if(!['form','whatsapp'].includes(type)||[situation,discussed,distinguishing].some(x=>typeof x!=='string'||x.trim().length<3||x.length>2000))throw fail(400,'CALL_SUMMARY_REQUIRED');if(managementType!==null&&managementType!==undefined&&(typeof managementType!=='string'||!MANAGEMENT_TYPES.has(managementType)))throw fail(400,'INVALID_MANAGEMENT');const result=await rpc('crm_commercial_team_call_complete',{...ctxArgs(ctx),p_type:type,p_case:id,p_call:callId,p_situation:situation,p_discussed:discussed,p_distinguishing:distinguishing,p_management_type:managementType??null});return {...(result&&typeof result==='object'?result:{}),managementType:managementType??null};},
  async media(user,caseId,eventId){const ctx=await context(user);checkId(caseId);checkId(eventId);if(typeof retrieveMemberMedia!=='function')throw fail(409,'CHANNEL_UNAVAILABLE');return retrieveMemberMedia({actor:user,superadmin:ctx.p_superadmin,caseId,eventId});},
  async reply(user,type,id,body,requestId){const ctx=await context(user);checkId(id);checkId(requestId);if(!['form','whatsapp'].includes(type))throw fail(400,'INVALID_CHANNEL');if(type==='form'&&typeof sendFormClaimed!=='function')throw fail(409,'CHANNEL_UNAVAILABLE');if(typeof body!=='string'||!body.trim()||crmReplyLength(body,type==='form'?'email':'whatsapp')>crmReplyLimit(type==='form'?'email':'whatsapp'))throw fail(400,'INVALID_REPLY');if(type==='whatsapp')await assertWhatsappWindow(ctx,type,id);const h=createHash('sha256').update(`${id.toLowerCase()}:${requestId.toLowerCase()}`).digest('hex');const replyId=`${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;const form=type==='form';const claim=await rpc(form?'crm_commercial_team_form_claim_reply':'crm_commercial_team_claim_reply',{...ctxArgs(ctx),[form?'p_case':'p_case_id']:id,p_reply_id:replyId,p_body:body.trim()});if(claim?.blocked)throw fail(409,'REPLY_PENDING');if(!claim?.created)return {status:'already_attempted'};return (form?sendFormClaimed:sendClaimed)({caseId:id,actorId:user.id,replyId,superadmin:ctx.p_superadmin});}
 };
}
function ctxArgs(ctx){return {p_actor:ctx.p_actor,p_superadmin:ctx.p_superadmin};}

// Registration deliberately separate from bootstrap; never enable until all
// data migrations, classifier, email and concurrency paths have been verified.
export function registerCommercialTeamRoutes(app,{api,authUserFromBearer,logger=console}={}) {
 if(!api||typeof authUserFromBearer!=='function')throw Error('COMMERCIAL_TEAM_ROUTES_CONFIG_INVALID');
 const handle=fn=>async(req,res)=>{res.set('Cache-Control','no-store');try{const user=await authUserFromBearer(req);return res.json(await fn(user,req));}catch(e){const status=[400,401,403,404,409].includes(e?.status)?e.status:503;logger?.error?.('[commercial-team]',{code:e?.code||'UNAVAILABLE'});return res.status(status).json({error:e?.code||'UNAVAILABLE'});}};
 app.get('/api/admin/crm/commercial-cases/:id/followup/readiness',handle((u,r)=>api.followupReadiness(u,r.query.channel,r.params.id,r.query.language)));
 app.get('/api/admin/crm/manual-leads/search',handle((u,r)=>api.manualSearch(u,r.query.q)));
 app.post('/api/admin/crm/manual-leads',handle((u,r)=>api.manualCreate(u,r.body)));
 app.get('/api/admin/crm/manual-leads/:id',handle((u,r)=>api.manualRead(u,r.params.id)));
 app.patch('/api/admin/crm/manual-leads/:id',handle((u,r)=>api.manualUpdate(u,r.params.id,r.body)));
 app.post('/api/admin/crm/manual-leads/:id/link',handle((u,r)=>api.manualLink(u,r.params.id,r.body?.conversationId)));
 app.get('/api/admin/crm/commercial-role',handle(u=>api.role(u)));
 app.get('/api/admin/crm/commercial-case-by-conversation/:id',handle((u,r)=>api.resolveConversation(u,r.params.id)));
 app.get('/api/admin/crm/commercial-cases',handle(u=>api.list(u)));
 app.get('/api/admin/crm/commercial-cases/:id',handle((u,r)=>api.read(u,r.query.channel,r.params.id)));
 app.get('/api/admin/crm/commercial-cases/:id/email-history',handle((u,r)=>api.emailHistory(u,r.query.channel,r.params.id)));
 app.post('/api/admin/crm/messages/translate',handle((u,r)=>api.translate(u,r.body)));
 app.post('/api/admin/crm/translate',handle((u,r)=>api.translate(u,r.body)));
 app.put('/api/admin/crm/commercial-cases/:id/assignment',handle((u,r)=>api.assign(u,r.body?.channel,r.params.id,r.body?.advisorId,r.body?.expectedVersion)));
 app.get('/api/admin/crm/commercial-advisors',handle(u=>api.advisors(u)));
 app.get('/api/admin/crm/commercial-advisors/:id/cases',handle((u,r)=>api.advisorCases(u,r.params.id)));
 app.post('/api/admin/crm/commercial-advisors',handle((u,r)=>api.addAdvisor(u,r.body?.email,r.body?.name,r.body?.territory,r.body?.agreedConditions)));
 app.get('/api/admin/crm/commercial-advisor-requests',handle(u=>api.advisorRequests(u)));
 app.post('/api/admin/crm/commercial-advisor-requests/:id/decision',handle((u,r)=>api.decideAdvisor(u,r.params.id,r.body?.decision,r.body?.note)));
 app.patch('/api/admin/crm/commercial-advisors/:id',handle((u,r)=>{if(r.body?.active===true)return api.enableAdvisor(u,r.params.id);if(r.body?.active===false)return api.disableAdvisor(u,r.params.id,r.body?.reassignTo??null);throw fail(400,'INVALID_OPERATION');}));
 app.put('/api/admin/crm/commercial-cases/:id/progress',handle((u,r)=>api.progress(u,r.body?.channel,r.params.id,r.body?.expectedVersion,r.body?.state,r.body?.nextStep,r.body?.nextContactAt,r.body?.reminderHours,r.body?.closureOutcome)));
 app.post('/api/admin/crm/commercial-cases/:id/refer',handle((u,r)=>api.refer(u,r.body?.channel,r.params.id,r.body)));
 app.get('/api/admin/crm/commercial-cases/:id/referral',handle((u,r)=>api.referralReadback(u,r.query.channel,r.params.id,r.query.activityId)));
 app.post('/api/admin/crm/commercial-cases/:id/request-analysis',handle((u,r)=>api.requestAnalysis(u,r.body?.channel,r.params.id,r.body?.requestId)));
 app.post('/api/admin/crm/commercial-cases/:id/hide-test',handle((u,r)=>api.hideTest(u,r.body?.channel,r.params.id,r.body?.expectedVersion)));
 app.get('/api/admin/crm/channels',handle(u=>api.channels(u)));
 app.post('/api/admin/crm/channels/:channel/reconnect',handle((u,r)=>api.reconnectChannel(u,r.params.channel)));
 app.get('/api/admin/crm/commercial-agenda/completed',handle(u=>api.agendaCompleted(u)));
 app.post('/api/admin/crm/commercial-cases/:id/agenda/complete',handle((u,r)=>api.agendaComplete(u,r.body?.channel,r.params.id,r.body?.nextContactAt??null,r.body?.reminderHours)));
 app.post('/api/admin/crm/commercial-cases/:id/agenda/reschedule',handle((u,r)=>api.agendaReschedule(u,r.body?.channel,r.params.id,r.body?.nextContactAt,r.body?.reminderHours)));
 app.get('/api/admin/crm/commercial-cases/:id/delivery-status',handle((u,r)=>api.deliveryStatus(u,r.query.channel,r.params.id)));
 app.post('/api/admin/crm/commercial-cases/:id/replies/:replyId/retry',handle((u,r)=>api.retryReply(u,r.body?.channel,r.params.id,r.params.replyId,r.body?.requestId)));
 app.post('/api/admin/crm/commercial-cases/:id/whatsapp-template',handle((u,r)=>api.whatsappTemplateCheck(u,r.body?.channel,r.params.id,r.body?.language,r.body?.templateKey)));
 app.post('/api/admin/crm/commercial-cases/:id/whatsapp-template/send',handle((u,r)=>api.whatsappTemplateSend(u,r.body?.channel,r.params.id,r.body?.language,r.body?.templateKey,r.body?.requestId)));
 app.post('/api/admin/crm/commercial-cases/:id/followup/start',handle((u,r)=>api.followupStart(u,r.body?.channel,r.params.id,r.body?.language,r.body?.consentEvidence,r.body?.templateKey)));
 app.post('/api/admin/crm/commercial-cases/:id/followup/cancel',handle((u,r)=>api.followupCancel(u,r.body?.channel,r.params.id)));
 app.get('/api/admin/crm/commercial-cases/:id/activities',handle((u,r)=>api.activities(u,r.query.channel,r.params.id)));
 app.post('/api/admin/crm/commercial-cases/:id/activities',handle((u,r)=>api.activity(u,r.body?.channel,r.params.id,r.body?.body)));
 app.get('/api/admin/crm/commercial-cases/:id/calls',handle((u,r)=>api.calls(u,r.query.channel,r.params.id)));
 app.post('/api/admin/crm/commercial-cases/:id/calls',handle((u,r)=>api.openCall(u,r.body?.channel,r.params.id)));
 app.post('/api/admin/crm/commercial-cases/:id/calls/:callId/complete',handle((u,r)=>api.completeCall(u,r.body?.channel,r.params.id,r.params.callId,r.body?.situation,r.body?.discussed,r.body?.distinguishing,r.body?.managementType)));
 app.get('/api/admin/crm/commercial-cases/:id/events/:eventId/media',async(req,res)=>{res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');try{const user=await authUserFromBearer(req);const result=await api.media(user,req.params.id,req.params.eventId);res.set('Content-Type','application/octet-stream');res.set('Content-Disposition',`attachment; filename="${result.filename}"`);return res.status(200).send(result.buffer);}catch(e){const status=[400,401,403,404,409,413].includes(e?.status)?e.status:503;logger?.error?.('[commercial-media]',{code:e?.code||'UNAVAILABLE'});return res.status(status).json({error:e?.code||'UNAVAILABLE'});}});
 app.post('/api/admin/crm/commercial-cases/:id/reply',handle((u,r)=>api.reply(u,r.body?.channel,r.params.id,r.body?.body,r.body?.requestId)));
}
