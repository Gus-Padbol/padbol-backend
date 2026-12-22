import {createHash} from 'node:crypto';
import {createCommercialTeamSender} from './crmCommercialTeamSender.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEMPLATE_NAME=/^[a-z0-9_]{1,512}$/;
const GRAPH_VERSION='v26.0';
const GRAPH_HOST='https://graph.facebook.com';
const fail=(status,code,message=code)=>Object.assign(new Error(message),{status,code});
const trim=value=>typeof value==='string'?value.trim():'';

function providerConfig(env){
  const version=trim(env?.WHATSAPP_META_GRAPH_VERSION),phone=trim(env?.CRM_WHATSAPP_PHONE_NUMBER_ID);
  const waba=trim(env?.CRM_WHATSAPP_WABA_ID),channel=trim(env?.CRM_WHATSAPP_CHANNEL_ID),organization=trim(env?.CRM_WHATSAPP_ORGANIZATION_ID),accessToken=trim(env?.CRM_WHATSAPP_ACCESS_TOKEN);
  const enabled=env?.CRM_WHATSAPP_MANUAL_SEND_ENABLED==='true'&&env?.CRM_WHATSAPP_MANUAL_SECURITY_APPROVED==='true'&&env?.BACKEND_RUNTIME_MODE==='production'&&env?.OUTBOUND_DELIVERY_ENABLED==='true';
  if(!enabled||version!==GRAPH_VERSION||!/^\d{5,30}$/.test(phone)||!/^\d{5,30}$/.test(waba)||!UUID.test(channel)||!UUID.test(organization)||!accessToken)return null;
  return Object.freeze({graphVersion:version,phoneNumberId:phone,wabaId:waba,channelId:channel,organizationId:organization,accessToken});
}
const publicConfig=config=>Object.freeze({graphVersion:config.graphVersion,phoneNumberId:config.phoneNumberId,wabaId:config.wabaId,channelId:config.channelId,organizationId:config.organizationId});
const languageCodeMatches=(language,languageCode)=>typeof language==='string'&&typeof languageCode==='string'&&new RegExp(`^${language}(?:_[A-Z]{2})?$`).test(languageCode);

export function createMetaTemplateCatalogResolver({env=process.env,fetchImpl=globalThis.fetch,timeoutMs=10000}={}){
  const config=providerConfig(env);
  if(!config||typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)return null;
  return async function resolveApprovedTemplate({language,templateKey}={}){
    const key=trim(templateKey);
    if(!['es','en'].includes(language)||key.length<3||key.length>120||!TEMPLATE_NAME.test(key))return null;
    let after=null;const seenCursors=new Set();const matches=[];let pages=0;
    for(;;){
      if(pages>=20)throw fail(409,'TEMPLATE_CATALOG_TRUNCATED');
      pages+=1;
      const url=new URL(`${GRAPH_HOST}/${config.graphVersion}/${config.wabaId}/message_templates`);
      url.searchParams.set('fields','name,status,language,category,components');url.searchParams.set('limit','100');if(after)url.searchParams.set('after',after);
      const response=await fetchImpl(url.toString(),{method:'GET',redirect:'error',headers:{Authorization:`Bearer ${config.accessToken}`},signal:AbortSignal.timeout(timeoutMs)});
      if(!response.ok||response.redirected||(response.url&&response.url!==url.toString()))throw fail(503,'TEMPLATE_CATALOG_UNAVAILABLE');
      const data=await response.json();
      if(!Array.isArray(data?.data))throw fail(503,'TEMPLATE_CATALOG_UNAVAILABLE');
      for(const item of data.data){
        if(item?.status==='APPROVED'&&item?.name===key&&typeof item?.language==='string'&&languageCodeMatches(language,item.language))matches.push(item);
      }
      if(matches.length>1)throw fail(409,'TEMPLATE_CATALOG_AMBIGUOUS');
      if(!data.paging?.next){
        if(matches.length===0)return null;
        const item=matches[0];const components=Array.isArray(item.components)?item.components:[];
        if(components.length!==1||components[0]?.type!=='BODY')throw fail(409,'TEMPLATE_COMPONENTS_UNSUPPORTED');
        const body=components[0]?.text;
        if(typeof body!=='string'||!body.trim()||body.length>4096||body.includes('{{'))throw fail(409,'TEMPLATE_COMPONENTS_UNSUPPORTED');
        return {approved:true,key,language,templateName:item.name,languageCode:item.language,body:body.trim()};
      }
      const next=typeof data.paging?.cursors?.after==='string'?data.paging.cursors.after:'';
      if(!next)throw fail(503,'TEMPLATE_CATALOG_UNAVAILABLE');
      if(seenCursors.has(next))throw fail(409,'TEMPLATE_CATALOG_CURSOR_LOOP');
      seenCursors.add(next);after=next;
    }
  };
}

export async function sendApprovedTemplateToMeta({config,approved,recipient,fetchImpl=globalThis.fetch,timeoutMs=10000}={}){
  if(!config||config.graphVersion!==GRAPH_VERSION||!/^\d{5,30}$/.test(config.phoneNumberId||'')||!config.accessToken)throw fail(503,'TEMPLATE_TRANSPORT_UNAVAILABLE');
  if(typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw fail(503,'TEMPLATE_TRANSPORT_UNAVAILABLE');
  if(approved?.approved!==true||!TEMPLATE_NAME.test(approved.templateName||'')||!languageCodeMatches(approved.language,approved.languageCode)||typeof approved.body!=='string'||!approved.body.trim()||approved.body.includes('{{'))throw fail(409,'TEMPLATE_NOT_APPROVED');
  if(!/^\d{8,15}$/.test(recipient||''))throw fail(409,'TEMPLATE_RECIPIENT_UNAVAILABLE');
  const url=`${GRAPH_HOST}/${config.graphVersion}/${config.phoneNumberId}/messages`;
  const response=await fetchImpl(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{Authorization:`Bearer ${config.accessToken}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to:recipient,type:'template',template:{name:approved.templateName,language:{code:approved.languageCode}}})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||response.redirected||(response.url&&response.url!==url)||data?.error)throw fail(503,'TEMPLATE_SEND_UNCONFIRMED');
  const providerMessageId=trim(data?.messages?.[0]?.id);
  if(!providerMessageId||providerMessageId.length>512)throw fail(503,'TEMPLATE_SEND_UNCONFIRMED');
  return {providerMessageId};
}

export function createCommercialTemplateTransport({
  pool=null,env=process.env,fetchImpl=globalThis.fetch,resolveApprovedTemplate=null,claimTemplate=null,sendClaimed=null,timeoutMs=10000,
}={}){
  const config=providerConfig(env);
  if(!config||typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)return null;
  const resolve=typeof resolveApprovedTemplate==='function'?resolveApprovedTemplate:createMetaTemplateCatalogResolver({env,fetchImpl,timeoutMs});
  if(typeof resolve!=='function')return null;
  const claim=typeof claimTemplate==='function'?claimTemplate:(pool&&typeof pool.query==='function'?async args=>{
    const result=await pool.query('select public.crm_commercial_team_claim_template($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) value',[args.actor,args.superadmin,args.caseId,args.replyId,args.requestId,args.language,args.templateKey,args.templateName,args.languageCode,args.body,args.providerConfig]);
    return result?.rows?.[0]?.value??null;
  }:null);
  if(typeof claim!=='function')return null;
  const claimed=new Map();
  const deliver=typeof sendClaimed==='function'?sendClaimed:(pool&&typeof pool.connect==='function'?createCommercialTeamSender({pool,revalidate:async({client,conversation,caseId,actorId,replyId,superadmin})=>{
    const plan=claimed.get(replyId);
    if(!plan||conversation?.source_channel!=='whatsapp'||conversation?.origin!=='whatsapp:1376102838911694'||conversation?.identity_used!==plan.recipient)return {ok:false,reason:'claim_unconfirmed'};
    const checked=await client.query('select public.crm_commercial_team_template_dispatch_check($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) value',[actorId,Boolean(superadmin),caseId,replyId,plan.requestId,plan.language,plan.key,plan.templateName,plan.languageCode,plan.providerConfig]);
    return checked?.rows?.[0]?.value??{ok:false,reason:'dispatch_check_unavailable'};
  },send:async({conversation,replyId})=>{
    const plan=claimed.get(replyId);
    if(!plan||conversation?.source_channel!=='whatsapp'||conversation?.origin!=='whatsapp:1376102838911694'||conversation?.identity_used!==plan.recipient)throw fail(503,'TEMPLATE_CLAIM_UNCONFIRMED');
    return sendApprovedTemplateToMeta({config,approved:plan.approved,recipient:plan.recipient,fetchImpl,timeoutMs});
  }}):null);
  if(typeof deliver!=='function')return null;
  return async function sendApprovedTemplate({user,superadmin=false,type='whatsapp',caseId,language,templateKey,requestId,window}={}){
    if(type!=='whatsapp'||!UUID.test(String(caseId||''))||!UUID.test(String(requestId||''))||!UUID.test(String(user?.id||''))||!['es','en'].includes(language))throw fail(400,'INVALID_FOLLOWUP');
    const key=trim(templateKey);
    if(key.length<3||key.length>120||!TEMPLATE_NAME.test(key))throw fail(400,'INVALID_FOLLOWUP');
    const approved=await resolve({user,superadmin:Boolean(superadmin),type,caseId,language,templateKey:key});
    if(approved?.approved!==true||approved.key!==key||approved.language!==language||!TEMPLATE_NAME.test(approved.templateName||'')||!languageCodeMatches(language,approved.languageCode)||typeof approved.body!=='string'||!approved.body.trim()||approved.body.includes('{{'))throw fail(409,'TEMPLATE_NOT_APPROVED');
    const digest=createHash('sha256').update(`${caseId.toLowerCase()}:${type}:${requestId.toLowerCase()}`).digest('hex');
    const replyId=`${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
    const plan={replyId,requestId,language,key,recipient:null,approved:{...approved},templateName:approved.templateName,languageCode:approved.languageCode,providerConfig:publicConfig(config)};
    const result=await claim({actor:user.id,superadmin:Boolean(superadmin),caseId,replyId,requestId,language,templateKey:key,templateName:approved.templateName,languageCode:approved.languageCode,body:approved.body.trim(),providerConfig:publicConfig(config)});
    if(!result)throw fail(503,'TEMPLATE_CLAIM_UNCONFIRMED');
    if(result.blocked)return {status:'blocked',acknowledged:false,providerMessageId:null,requestId,template:{key,language},window:window||null};
    if(result.created!==true){
      const status=result.attemptStatus==='uncertain'?'uncertain':result.attemptStatus==='cancelled'?'cancelled':result.replyStatus==='sent'?'already_attempted':result.attemptStatus==='sent'?'already_attempted':'already_attempted';
      return {status,acknowledged:false,providerMessageId:null,requestId,template:{key,language},window:window||null};
    }
    if(typeof result.recipient!=='string'||!/^\d{8,15}$/.test(result.recipient))throw fail(503,'TEMPLATE_CLAIM_UNCONFIRMED');
    plan.recipient=result.recipient;claimed.set(replyId,plan);
    try{
      const attempt=await deliver({caseId,actorId:user.id,replyId,superadmin:Boolean(superadmin)});
      if(attempt?.status==='sent'&&typeof attempt.providerMessageId==='string'&&attempt.providerMessageId.trim()&&attempt.providerMessageId.trim().length<=512)return {status:'sent',acknowledged:true,providerMessageId:attempt.providerMessageId.trim(),requestId,template:{key,language},window:window||null};
      return {status:attempt?.status&&attempt.status!=='sent'?attempt.status:'unconfirmed',acknowledged:false,providerMessageId:null,requestId,template:{key,language},window:window||null};
    }finally{claimed.delete(replyId);}
  };
}
