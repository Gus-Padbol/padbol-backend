import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialTemplateTransport,createMetaTemplateCatalogResolver,sendApprovedTemplateToMeta} from './crmCommercialTemplateTransport.js';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';
import {initializeCommercialRollout} from './crmCommercialTeamBootstrap.js';

const requestId='33333333-3333-4333-8333-333333333333';
const caseId='11111111-1111-4111-8111-111111111111';
const actor={id:'7225442b-defd-42c1-a5a2-b9c1c339fa69',email:'sm@padbol.com'};
const env={
 CRM_WHATSAPP_MANUAL_SEND_ENABLED:'true',CRM_WHATSAPP_MANUAL_SECURITY_APPROVED:'true',BACKEND_RUNTIME_MODE:'production',OUTBOUND_DELIVERY_ENABLED:'true',
 WHATSAPP_META_GRAPH_VERSION:'v26.0',CRM_WHATSAPP_PHONE_NUMBER_ID:'1376102838911694',CRM_WHATSAPP_WABA_ID:'928900479733370',
 CRM_WHATSAPP_CHANNEL_ID:'1bad838f-b5cc-4ae4-b28d-e63c998c6474',CRM_WHATSAPP_ORGANIZATION_ID:'067d7269-27e3-4aaf-9da4-c80ba56e1d2a',CRM_WHATSAPP_ACCESS_TOKEN:'fixture-token',
 CRM_COMMERCIAL_FOLLOWUP_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false',
};
const approved={approved:true,key:'presupuesto_es',language:'es',templateName:'presupuesto_es',languageCode:'es',body:'Hola, te compartimos el presupuesto aprobado.'};
const config={graphVersion:'v26.0',phoneNumberId:'1376102838911694',wabaId:'928900479733370',channelId:'1bad838f-b5cc-4ae4-b28d-e63c998c6474',organizationId:'067d7269-27e3-4aaf-9da4-c80ba56e1d2a',accessToken:'fixture-token'};

test('template transport is closed without existing provider guards and no catalog resolver',()=>{
 assert.equal(createCommercialTemplateTransport({env:{...env,OUTBOUND_DELIVERY_ENABLED:'false'},resolveApprovedTemplate:async()=>null,claimTemplate:async()=>null,sendClaimed:async()=>null}),null);
 assert.equal(createMetaTemplateCatalogResolver({env:{...env,OUTBOUND_DELIVERY_ENABLED:'false'},fetchImpl:async()=>{throw Error('no call');}}),null);
});

test('real catalog resolver only returns an exact APPROVED key/locale with human-readable body from fixed Meta host',async()=>{
 const calls=[];const fetchImpl=async(url,options)=>{calls.push({url:new URL(url),options});return {ok:true,redirected:false,status:200,json:async()=>({data:[{name:'presupuesto_es',status:'APPROVED',language:'es',category:'UTILITY',components:[{type:'BODY',text:'Hola, te compartimos el presupuesto aprobado.'}]},{name:'otra_es',status:'APPROVED',language:'es',components:[{type:'BODY',text:'Otra.'}]},{name:'presupuesto_en',status:'PENDING',language:'en',components:[{type:'BODY',text:'Hello.'}]}],paging:{}})};};
 const run=createMetaTemplateCatalogResolver({env,fetchImpl});
 assert.ok(run);
 assert.deepEqual(await run({language:'es',templateKey:'presupuesto_es'}),approved);
 assert.equal(await run({language:'en',templateKey:'presupuesto_es'}),null);
 assert.equal(await run({language:'es',templateKey:'presupuesto_en'}),null);
 assert.equal(calls[0].url.origin,'https://graph.facebook.com');assert.equal(calls[0].url.pathname,'/v26.0/928900479733370/message_templates');
 assert.equal(calls[0].options.method,'GET');assert.equal(calls[0].options.headers.Authorization,'Bearer fixture-token');
});
test('catalog resolver inspects bounded pages and rejects ambiguity, unsupported components, cursor loops and truncation',async()=>{
 const item=(over={})=>({name:'presupuesto_es',status:'APPROVED',language:'es',components:[{type:'BODY',text:'Hola, presupuesto aprobado.'}],...over});
 const page=(data,paging={})=>({ok:true,redirected:false,status:200,json:async()=>({data,paging})});
 let cursorCalls=0;
 let run=createMetaTemplateCatalogResolver({env,fetchImpl:async(url)=>{cursorCalls++;const u=new URL(url);return u.searchParams.get('after')?page([item()]):page([],{next:'next',cursors:{after:'page-2'}});}});
 const paged=await run({language:'es',templateKey:'presupuesto_es'});assert.equal(paged.approved,true);assert.equal(paged.templateName,'presupuesto_es');assert.equal(paged.language,'es');assert.equal(paged.body,'Hola, presupuesto aprobado.');assert.equal(cursorCalls,2);
 run=createMetaTemplateCatalogResolver({env,fetchImpl:async(url)=>{const u=new URL(url);return u.searchParams.get('after')?page([item({language:'es_AR'})]):page([item()],{next:'next',cursors:{after:'page-2'}});}});
 await assert.rejects(run({language:'es',templateKey:'presupuesto_es'}),{code:'TEMPLATE_CATALOG_AMBIGUOUS'});
 run=createMetaTemplateCatalogResolver({env,fetchImpl:async()=>page([item({components:[{type:'BODY',text:'Hola'},{type:'BUTTON',text:'Ver'}]})])});
 await assert.rejects(run({language:'es',templateKey:'presupuesto_es'}),{code:'TEMPLATE_COMPONENTS_UNSUPPORTED'});
 run=createMetaTemplateCatalogResolver({env,fetchImpl:async()=>page([item({components:[{type:'HEADER',text:'Presupuesto'},{type:'BODY',text:'Hola, presupuesto aprobado.'}]})])});
 await assert.rejects(run({language:'es',templateKey:'presupuesto_es'}),{code:'TEMPLATE_COMPONENTS_UNSUPPORTED'});
 let loopCalls=0;run=createMetaTemplateCatalogResolver({env,fetchImpl:async()=>{loopCalls++;return page([],{next:'next',cursors:{after:'same'}});}});
 await assert.rejects(run({language:'es',templateKey:'presupuesto_es'}),{code:'TEMPLATE_CATALOG_CURSOR_LOOP'});assert.equal(loopCalls,2);
 let truncatedCalls=0;run=createMetaTemplateCatalogResolver({env,fetchImpl:async()=>{truncatedCalls++;return page([],{next:'next',cursors:{after:`cursor-${truncatedCalls}`}});}});
 await assert.rejects(run({language:'es',templateKey:'presupuesto_es'}),{code:'TEMPLATE_CATALOG_TRUNCATED'});assert.equal(truncatedCalls,20);
 run=createMetaTemplateCatalogResolver({env,fetchImpl:async()=>({ok:true,redirected:true,status:200,json:async()=>({data:[]})})});
 await assert.rejects(run({language:'es',templateKey:'presupuesto_es'}),{code:'TEMPLATE_CATALOG_UNAVAILABLE'});
});
test('Meta template sender uses fixed host and accepts only a non-empty provider message id',async()=>{
 let seen=null;const fetchImpl=async(url,options)=>{seen={url,options};return {ok:true,redirected:false,json:async()=>({messages:[{id:'wamid.template-1'}]})};};
 assert.deepEqual(await sendApprovedTemplateToMeta({config,approved,recipient:'5491155555555',fetchImpl}),{providerMessageId:'wamid.template-1'});
 assert.equal(seen.url,'https://graph.facebook.com/v26.0/1376102838911694/messages');assert.equal(seen.options.method,'POST');
 const body=JSON.parse(seen.options.body);assert.deepEqual(body,{messaging_product:'whatsapp',recipient_type:'individual',to:'5491155555555',type:'template',template:{name:'presupuesto_es',language:{code:'es'}}});
 assert.equal(JSON.stringify(body).includes('requestId'),false);assert.equal(JSON.stringify(body).includes('replyId'),false);
 for(const flag of ['true',1,{},null,undefined]){
  await assert.rejects(sendApprovedTemplateToMeta({config,approved:{...approved,approved:flag},recipient:'5491155555555',fetchImpl:async()=>({ok:true,redirected:false,json:async()=>({messages:[{id:'wamid.ok'}]})})}),{code:'TEMPLATE_NOT_APPROVED'});
 }
 for(const data of [{data:false},{messages:[]},{messages:[{id:''}]},{}, {messages:[{id:'wamid.ok'}],error:{message:'bad'}}]){
  await assert.rejects(sendApprovedTemplateToMeta({config,approved,recipient:'5491155555555',fetchImpl:async()=>({ok:true,redirected:false,json:async()=>data})}),{code:'TEMPLATE_SEND_UNCONFIRMED'});
 }
 await assert.rejects(sendApprovedTemplateToMeta({config,approved,recipient:'5491155555555',fetchImpl:async()=>({ok:true,redirected:true,url:'https://graph.facebook.com/v26.0/1376102838911694/messages',json:async()=>({messages:[{id:'wamid.ok'}]})})}),{code:'TEMPLATE_SEND_UNCONFIRMED'});
 await assert.rejects(sendApprovedTemplateToMeta({config,approved,recipient:'5491155555555',fetchImpl:async()=>({ok:true,redirected:false,url:'https://evil.example/messages',json:async()=>({messages:[{id:'wamid.ok'}]})})}),{code:'TEMPLATE_SEND_UNCONFIRMED'});
 await assert.rejects(sendApprovedTemplateToMeta({config,approved,recipient:'5491155555555',fetchImpl:async()=>({ok:false,redirected:false,json:async()=>({messages:[{id:'wamid.ok'}]})})}),{code:'TEMPLATE_SEND_UNCONFIRMED'});
});
test('transport resolves exact approved template, claims once with human-readable body, and returns only an authentic ACK',async()=>{
 let claimArgs=null,deliverArgs=null;let claims=0,delivers=0;
 const transport=createCommercialTemplateTransport({env,fetchImpl:async()=>{throw Error('provider fetch must not be called by injected deliver');},resolveApprovedTemplate:async({language,templateKey})=>language==='es'&&templateKey==='presupuesto_es'?approved:null,claimTemplate:async args=>{claims++;claimArgs=args;return {created:true,recipient:'5491155555555',attemptStatus:'reserved'};},sendClaimed:async args=>{delivers++;deliverArgs=args;return {status:'sent',providerMessageId:'wamid.ack'};}});
 assert.ok(transport);
 const result=await transport({user:actor,superadmin:false,type:'whatsapp',caseId,language:'es',templateKey:'presupuesto_es',requestId,window:{outside24h:true,lastInboundAt:null}});
 assert.equal(claims,1);assert.equal(delivers,1);assert.equal(result.status,'sent');assert.equal(result.acknowledged,true);assert.equal(result.providerMessageId,'wamid.ack');
 assert.equal(claimArgs.body,approved.body);assert.equal(claimArgs.body.includes(requestId),false);assert.equal(claimArgs.body.includes('"requestId"'),false);
 assert.equal(claimArgs.templateKey,'presupuesto_es');assert.equal(claimArgs.language,'es');assert.equal(claimArgs.providerConfig.graphVersion,'v26.0');
 assert.equal(JSON.stringify(claimArgs.providerConfig).includes('fixture-token'),false);
 assert.equal(deliverArgs.actorId,actor.id);assert.match(deliverArgs.replyId,/^[0-9a-f-]{36}$/);
});
test('repeated unknown request never calls provider again; blocked and invalid claims are honest',async()=>{
 let sends=0;
 const duplicate=createCommercialTemplateTransport({env,resolveApprovedTemplate:async()=>approved,claimTemplate:async()=>({created:false,attemptStatus:'uncertain',replyStatus:'pending'}),sendClaimed:async()=>{sends++;return {status:'sent',providerMessageId:'wamid.should-not-send'};}});
 const repeated=await duplicate({user:actor,type:'whatsapp',caseId,language:'es',templateKey:'presupuesto_es',requestId,window:{outside24h:true}});
 assert.equal(repeated.status,'uncertain');assert.equal(repeated.acknowledged,false);assert.equal(repeated.providerMessageId,null);assert.equal(sends,0);
 const blocked=createCommercialTemplateTransport({env,resolveApprovedTemplate:async()=>approved,claimTemplate:async()=>({blocked:true}),sendClaimed:async()=>{sends++;return {status:'sent',providerMessageId:'wamid.should-not-send'};}});
 const blockedResult=await blocked({user:actor,type:'whatsapp',caseId,language:'es',templateKey:'presupuesto_es',requestId,window:{outside24h:true}});
 assert.equal(blockedResult.status,'blocked');assert.equal(blockedResult.acknowledged,false);assert.equal(sends,0);
 const invalidRecipient=createCommercialTemplateTransport({env,resolveApprovedTemplate:async()=>approved,claimTemplate:async()=>({created:true,recipient:'not-a-phone'}),sendClaimed:async()=>{sends++;return {status:'sent',providerMessageId:'wamid.should-not-send'};}});
 await assert.rejects(invalidRecipient({user:actor,type:'whatsapp',caseId,language:'es',templateKey:'presupuesto_es',requestId,window:{outside24h:true}}),{code:'TEMPLATE_CLAIM_UNCONFIRMED'});
 assert.equal(sends,0);
 let claims=0;
 const wrong=createCommercialTemplateTransport({env,resolveApprovedTemplate:async()=>({...approved,language:'en'}),claimTemplate:async()=>{claims++;return {created:true,recipient:'5491155555555'};},sendClaimed:async()=>{sends++;return {status:'sent',providerMessageId:'wamid.nope'};}});
 await assert.rejects(wrong({user:actor,type:'whatsapp',caseId,language:'es',templateKey:'presupuesto_es',requestId,window:{outside24h:true}}),{code:'TEMPLATE_NOT_APPROVED'});
 assert.equal(claims,0);assert.equal(sends,0);
});
test('handler dispatch accepts a generic approved key through explicit resolver and passes type to the transport',async()=>{
 const calls=[];const db={async rpc(name){if(name==='crm_commercial_team_role')return {data:'manager'};if(name==='crm_commercial_team_case_read')return {data:{id:caseId,origin:'whatsapp:1376102838911694',inbound:[{received_at:'2026-12-20T00:00:00.000Z',origin:'whatsapp:1376102838911694'}],progressState:'nuevo',nextStep:'x',version:1}};if(name==='crm_commercial_team_schedule_read')return {data:{nextContactAt:null,reminderHours:[24,8]}};if(name==='crm_commercial_team_calls_list')return {data:[]};return {data:[]};}};
 const api=createCommercialTeamApi({db,resolveTrustedSuperadmin:async()=>false,resolveApprovedTemplate:async({language,templateKey})=>language==='es'&&templateKey==='presupuesto_es'?approved:null,sendApprovedTemplate:async args=>{calls.push(args);return {status:'sent',providerMessageId:'wamid.api'};},sendClaimed:async()=>{throw Error('not used');}});
 const result=await api.whatsappTemplateSend(actor,'whatsapp',caseId,'es','presupuesto_es',requestId);
 assert.equal(result.acknowledged,true);assert.equal(result.status,'sent');assert.equal(calls.length,1);assert.equal(calls[0].type,'whatsapp');assert.equal(calls[0].caseId,caseId);assert.equal(calls[0].templateKey,'presupuesto_es');
});

test('bootstrap forwards explicit resolver and template transport only when injected',async()=>{
 const app=()=>({get(){},post(){},put(){},patch(){}});
 const rpcDb={async rpc(name){if(name==='crm_commercial_team_role')return {data:'manager'};if(name==='crm_commercial_team_case_read')return {data:{id:caseId,origin:'whatsapp:1376102838911694',inbound:[{received_at:'2026-12-20T00:00:00.000Z',origin:'whatsapp:1376102838911694'}],progressState:'nuevo',nextStep:'x',version:1}};if(name==='crm_commercial_team_schedule_read')return {data:{nextContactAt:null,reminderHours:[24,8]}};if(name==='crm_commercial_team_calls_list')return {data:[]};return {data:[]};},from(){return{};}};
 const teamEnv={...env,CRM_COMMERCIAL_TEAM_ENABLED:'true',CRM_COMMERCIAL_CASES_ENABLED:'true',CRM_COMMERCIAL_CASES_RECOVERY_VERIFIED:'true',CRM_COMMERCIAL_TEAM_VERIFIED:'true',CRM_COMMERCIAL_CASES_DATABASE_URL:'fixture'};
 let resolved=0,sent=0,wire=null;
 const result=initializeCommercialRollout({app:app(),env:teamEnv,authUserFromBearer:async()=>null,legacyBootstrap:()=>({enabled:false}),db:rpcDb,resolveTrustedSuperadmin:async()=>false,manualWhatsappSender:async()=>{},emailSender:async()=>{},poolFactory:()=>({connect(){}}),resolveApprovedTemplate:async()=>{resolved++;return approved;},sendApprovedTemplate:async args=>{sent++;wire=args;return {status:'sent',providerMessageId:'wamid.bootstrap'};}});
 assert.equal(result.enabled,true);assert.equal(resolved,0);assert.equal(sent,0);
 const outbound=await result.api.whatsappTemplateSend(actor,'whatsapp',caseId,'es','presupuesto_es',requestId);
 assert.equal(resolved,1);assert.equal(sent,1);assert.equal(wire.type,'whatsapp');assert.equal(outbound.acknowledged,true);assert.equal(outbound.providerMessageId,'wamid.bootstrap');
});

test('transport requires literal approved/work-result booleans and never treats string/object approval as success',async()=>{
 let claims=0,sends=0;
 for(const flag of ['true',1,{},null,undefined]){
  const transport=createCommercialTemplateTransport({env,resolveApprovedTemplate:async()=>({...approved,approved:flag}),claimTemplate:async()=>{claims++;return {created:true,recipient:'5491155555555'};},sendClaimed:async()=>{sends++;return {status:'sent',providerMessageId:'wamid.x'};}});
  await assert.rejects(transport({user:actor,type:'whatsapp',caseId,language:'es',templateKey:'presupuesto_es',requestId,window:{outside24h:true}}),{code:'TEMPLATE_NOT_APPROVED'});
 }
 assert.equal(claims,0);assert.equal(sends,0);
});
