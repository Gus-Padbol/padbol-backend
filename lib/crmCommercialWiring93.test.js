import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';
import {initializeCommercialRollout} from './crmCommercialTeamBootstrap.js';
import {createCommercialChannelProbe} from './crmCommercialChannelProbe.js';
import {createWhatsappMetaQaStartupCheck, META_QA_STARTUP_FLAG, META_QA_RESUBSCRIBE_FLAG} from './whatsappMetaStartupCheck.js';
import {EXPECTED} from './verify-meta-sandbox-v26.mjs';

const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69';
const user={id:manager,email:'sm@padbol.com'};
const caseId='11111111-1111-4111-8111-111111111111';
const requestId='22222222-2222-4222-8222-222222222222';
const env={CRM_COMMERCIAL_TEAM_ENABLED:'true',CRM_COMMERCIAL_CASES_ENABLED:'true',CRM_COMMERCIAL_CASES_RECOVERY_VERIFIED:'true',CRM_COMMERCIAL_TEAM_VERIFIED:'true',CRM_COMMERCIAL_CASES_DATABASE_URL:'fixture',CRM_WHATSAPP_CHANNEL_ID:'33333333-3333-4333-8333-333333333333',CRM_WHATSAPP_PHONE_NUMBER_ID:'1376102838911694',OUTBOUND_DELIVERY_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false'};
const app=()=>({get(){},post(){},put(){},patch(){}});
const db={async rpc(name){if(name==='crm_commercial_team_role')return {data:'manager'};return {data:[]};},from(){return{};}};
const base=()=>({db,resolveTrustedSuperadmin:async()=>false,sendClaimed:async()=>({status:'sent',providerMessageId:'wamid.test'}),env});
const completeEvidence=(over={})=>({code:'META_QA_PREFLIGHT_PASSED',metaPreflightPassed:true,wabaAppSubscribed:true,sandboxPhoneMatches:true,phoneBelongsToWaba:true,webhookCallbackMatches:true,messagesFieldSubscribed:true,webhookSubscriptionActive:true,phoneConnected:true,phoneVerified:true,...over});

test('no implicit provider or analyzer is invoked when wiring is absent',async()=>{
 let fetches=0,sends=0;const api=createCommercialTeamApi({...base(),sendClaimed:async()=>{sends++;return {status:'sent',providerMessageId:'wamid.test'};},fetchImpl:async()=>{fetches++;throw Error('unexpected provider call');}});
 await assert.rejects(api.translate(user,{text:'hola',channel:'form'}),{status:503,code:'TRANSLATION_UNAVAILABLE'});
 await assert.rejects(api.requestAnalysis(user,'form',caseId,requestId),{status:503,code:'ANALYSIS_PROVIDER_UNAVAILABLE'});
 await assert.rejects(api.whatsappTemplateSend(user,'whatsapp',caseId,'es','commercial_waiting_es_v1',requestId),{status:409,code:'TEMPLATE_TRANSPORT_UNAVAILABLE'});
 const channels=await api.channels(user);
 assert.equal(channels.probeVerified,false);
 assert.equal(channels.channels.every(c=>c.connection==='unverified'),true);
 assert.equal(fetches,0);assert.equal(sends,0);
});

test('explicit translation consumer is called through the real API contract',async()=>{
 let seen=null;const api=createCommercialTeamApi({...base(),translateMessage:async args=>{seen=args;return {translation:'hola traducido',sourceLanguage:null,provider:'fixture',model:'fixture',cached:false};}});
 const result=await api.translate(user,{text:'hello',channel:'email'});
 assert.equal(result.translation,'hola traducido');assert.equal(result.originalUnchanged,true);assert.equal(result.cached,false);
 assert.equal(seen.text,'hello');assert.equal(seen.channel,'email');assert.equal(seen.db,db);assert.equal(seen.env,env);
});

test('bootstrap forwards explicit consumers with the scoped env/fetch identity and never invokes them at startup',async()=>{
 let translations=0,probes=0,seen=null;
 const scopedEnv={...env,CRM_WIRING_SCOPED_ENV:'fixture-identity'};
 const scopedFetch=async()=>{throw Error('no provider call expected');};
 const result=initializeCommercialRollout({app:app(),env:scopedEnv,fetchImpl:scopedFetch,authUserFromBearer:async()=>null,legacyBootstrap:()=>({enabled:false}),db,resolveTrustedSuperadmin:async()=>false,manualWhatsappSender:async()=>{},emailSender:async()=>{},poolFactory:()=>({connect(){}}),translateMessage:async args=>{translations++;seen=args;return {translation:'hola'};},channelProbe:async()=>{probes++;return {verified:true,channels:[{key:'whatsapp',connected:false,verified:true,reason:'QA_DISABLED'}]};}});
 assert.equal(result.enabled,true);assert.equal(translations,0);assert.equal(probes,0);
 await result.api.translate(user,{text:'hello',channel:'form'});
 assert.equal(translations,1);assert.equal(seen.env,scopedEnv);assert.equal(seen.fetchImpl,scopedFetch);
 const channels=await result.api.channels(user);
 assert.equal(probes,1);
 assert.equal(channels.probeVerified,true);
 assert.equal(channels.channels.find(c=>c.key==='whatsapp').connection,'unavailable');
 assert.equal(channels.channels.find(c=>c.key==='whatsapp').verified,true);
});

test('bootstrap default wiring remains unavailable and no template ACK is invented',async()=>{
 const result=initializeCommercialRollout({app:app(),env,authUserFromBearer:async()=>null,legacyBootstrap:()=>({enabled:false}),db,resolveTrustedSuperadmin:async()=>false,manualWhatsappSender:async()=>{},emailSender:async()=>{},poolFactory:()=>({connect(){}})});
 await assert.rejects(result.api.translate(user,{text:'hello',channel:'form'}),{status:503,code:'TRANSLATION_UNAVAILABLE'});
 assert.equal((await result.api.channels(user)).probeVerified,false);
 await assert.rejects(result.api.requestAnalysis(user,'form',caseId,requestId),{status:503,code:'ANALYSIS_PROVIDER_UNAVAILABLE'});
 await assert.rejects(result.api.whatsappTemplateSend(user,'whatsapp',caseId,'es','commercial_waiting_es_v1',requestId),{status:409,code:'TEMPLATE_TRANSPORT_UNAVAILABLE'});
});

test('injected template transport must return a real provider ACK for acknowledged/sent',async()=>{
 const inboundAt=new Date(Date.now()-25*60*60*1000).toISOString();const calls=[];
 const templateDb={async rpc(name){if(name==='crm_commercial_team_role')return {data:'manager'};if(name==='crm_commercial_team_case_read')return {data:{id:caseId,origin:'whatsapp:1376102838911694',inbound:[{id:'in1',received_at:inboundAt,origin:'whatsapp:1376102838911694'}],progressState:'nuevo',nextStep:'Llamar',version:1}};if(name==='crm_commercial_team_schedule_read')return {data:{nextContactAt:null,reminderHours:[24,8]}};if(name==='crm_commercial_team_calls_list')return {data:[]};return {data:[]};}};
 const api=createCommercialTeamApi({...base(),db:templateDb,getFollowupReadiness:async({language,templateKey})=>({ready:true,language,templateKey}),sendApprovedTemplate:async args=>{calls.push(args);return {status:'sent'};}});
 const result=await api.whatsappTemplateSend(user,'whatsapp',caseId,'es','commercial_waiting_es_v1',requestId);
 assert.equal(calls.length,1);assert.equal(calls[0].language,'es');assert.equal(calls[0].templateKey,'commercial_waiting_es_v1');assert.equal(calls[0].requestId,requestId);
 assert.equal(result.status,'unconfirmed');assert.equal(result.acknowledged,false);assert.equal(result.sent,false);assert.equal(result.providerMessageId,null);
});

test('real channel adapter reads only completed startup snapshot and preserves evidence/unprobed states',async()=>{
 const snapshot={result:completeEvidence(),checkedAt:'2026-12-22T00:00:00.000Z'};
 const connectedProbe=createCommercialChannelProbe({readSnapshot:async()=>snapshot});
 const api=createCommercialTeamApi({...base(),channelProbe:connectedProbe});
 const connected=await api.channels(user);
 assert.equal(connected.probeVerified,true);
 const whatsapp=connected.channels.find(c=>c.key==='whatsapp');
 assert.equal(whatsapp.connected,true);assert.equal(whatsapp.verified,true);assert.equal(whatsapp.connection,'connected');assert.equal(whatsapp.checkedAt,snapshot.checkedAt);
 assert.equal(connected.channels.filter(c=>c.key!=='whatsapp').every(c=>c.connection==='unverified'&&c.connected===null),true);
 const reconnect=await api.reconnectChannel(user,'whatsapp');
 assert.equal(reconnect.verified,false);assert.equal(reconnect.connected,false);assert.equal(reconnect.reconnectAttempted,false);assert.equal(reconnect.sent,false);assert.equal(reconnect.reason,'CHANNEL_RECONNECT_UNSUPPORTED');
 const disconnected=await createCommercialTeamApi({...base(),channelProbe:createCommercialChannelProbe({readSnapshot:async()=>({result:completeEvidence({code:'META_QA_PREFLIGHT_INCOMPLETE',metaPreflightPassed:false,wabaAppSubscribed:false,sandboxPhoneMatches:false,phoneBelongsToWaba:false,webhookCallbackMatches:false,messagesFieldSubscribed:false,webhookSubscriptionActive:false,phoneConnected:false,phoneVerified:false}),checkedAt:'2026-12-22T00:00:01.000Z'})})}).channels(user);
 const down=disconnected.channels.find(c=>c.key==='whatsapp');
 assert.equal(disconnected.probeVerified,true);assert.equal(down.connected,false);assert.equal(down.verified,true);assert.equal(down.connection,'unavailable');assert.equal(down.reason,'META_QA_PREFLIGHT_INCOMPLETE');
});
test('channel probe rejects missing/empty/partial evidence and does not invent verified state',async()=>{
 const cases=[
  ['missing verified',{channels:[{key:'whatsapp',connected:true}]}],
  ['global only',{verified:true,channels:[]}],
  ['entry partial',{verified:true,channels:[{key:'whatsapp',connected:true}]}],
  ['global false entry true',{verified:false,channels:[{key:'whatsapp',connected:true,verified:true}]}],
  ['connected missing',{verified:true,channels:[{key:'whatsapp',verified:true}]}],
  ['connected null',{verified:true,channels:[{key:'whatsapp',connected:null,verified:true}]}],
  ['unknown key only',{verified:true,channels:[{key:'unknown',connected:true,verified:true}]}],
  ['empty',{verified:false,channels:[]}],
  ['null',null],
 ];
 for(const [label,probeResult] of cases){
  const api=createCommercialTeamApi({...base(),channelProbe:async()=>probeResult});
  const result=await api.channels(user);
  assert.equal(result.probeVerified,false,label);
  assert.equal(result.channels.every(c=>c.connection==='unverified'&&c.connected===null),true,label);
 }
 const threw=await createCommercialTeamApi({...base(),channelProbe:async()=>{throw Error('probe error');}}).channels(user);
 assert.equal(threw.probeVerified,false);assert.equal(threw.probeError,'CHANNEL_PROBE_FAILED');assert.equal(threw.channels.every(c=>c.connection==='unverified'&&c.connected===null),true);
});
test('adapter rejects incomplete/error/malformed-date snapshots without fresh timestamps',async()=>{
 const valid='2026-12-22T00:00:00.000Z';
 const snapshots=[
  ['partial booleans',{result:{code:'META_QA_PREFLIGHT_INCOMPLETE',metaPreflightPassed:false,phoneConnected:false},checkedAt:valid}],
  ['error without evidence',{result:{code:'META_QA_CHECK_UNAVAILABLE'},checkedAt:valid}],
  ['malformed checkedAt',{result:completeEvidence(),checkedAt:'not-a-date'}],
 ];
 for(const [label,snapshot] of snapshots){
  const api=createCommercialTeamApi({...base(),channelProbe:createCommercialChannelProbe({readSnapshot:async()=>snapshot})});
  const result=await api.channels(user);
  assert.equal(result.probeVerified,false,label);
  assert.equal(result.channels.every(c=>c.connection==='unverified'&&c.connected===null),true,label);
 }
});
test('channel endpoint never starts startup runner or mutates; resubscribe flag cannot cause IO on read',async()=>{
 let fetchCalls=0,verifyCalls=0;
 const qaEnv={ [META_QA_STARTUP_FLAG]:'true',[META_QA_RESUBSCRIBE_FLAG]:'true',BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:EXPECTED.origin,WHATSAPP_META_APP_SECRET:'fixture-app-secret',WHATSAPP_META_TOKEN_TEST:'fixture-token',WHATSAPP_META_VERIFY_TOKEN:'fixture-verify',WHATSAPP_META_GRAPH_VERSION:'v26.0',OUTBOUND_DELIVERY_ENABLED:'false',WHATSAPP_CLOUD_SEND_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false',WHATSAPP_CLOUD_MAX_SEND_ATTEMPTS:'1'};
 const runner=createWhatsappMetaQaStartupCheck({env:qaEnv,verifyImpl:async()=>{verifyCalls++;return {metaPreflightPassed:true};},fetchImpl:async()=>{fetchCalls++;throw Error('read must not fetch');},logger:()=>{}});
 assert.equal(runner.readSnapshot(),null);
 const probe=createCommercialChannelProbe({readSnapshot:runner.readSnapshot});
 const api=createCommercialTeamApi({...base(),env:qaEnv,channelProbe:probe});
 const channels=await api.channels(user);
 assert.equal(channels.probeVerified,false);assert.equal(channels.channels.every(c=>c.connection==='unverified'),true);
 const reconnect=await api.reconnectChannel(user,'whatsapp');
 assert.equal(reconnect.reconnectAttempted,false);
 assert.equal(fetchCalls,0);assert.equal(verifyCalls,0);
});
test('channel startup snapshot is completed safe data with real checkedAt and stable reads',async()=>{
 let verifyCalls=0;const env={ [META_QA_STARTUP_FLAG]:'true',[META_QA_RESUBSCRIBE_FLAG]:'false',BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:EXPECTED.origin,WHATSAPP_META_APP_SECRET:'fixture-app-secret',WHATSAPP_META_TOKEN_TEST:'fixture-token',WHATSAPP_META_VERIFY_TOKEN:'fixture-verify',WHATSAPP_META_GRAPH_VERSION:'v26.0',OUTBOUND_DELIVERY_ENABLED:'false',WHATSAPP_CLOUD_SEND_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false',WHATSAPP_CLOUD_MAX_SEND_ATTEMPTS:'1'};
 const runner=createWhatsappMetaQaStartupCheck({env,verifyImpl:async()=>{verifyCalls++;return completeEvidence();},fetchImpl:async()=>{throw Error('verifyImpl replacement should not fetch');},logger:()=>{}});
 const api=createCommercialTeamApi({...base(),env,channelProbe:createCommercialChannelProbe({readSnapshot:runner.readSnapshot})});
 assert.equal((await api.channels(user)).probeVerified,false);
 await runner();
 const first=await api.channels(user),second=await api.channels(user);
 assert.equal(first.probeVerified,true);assert.equal(first.channels.find(c=>c.key==='whatsapp').connected,true);assert.equal(verifyCalls,1);
 assert.equal(first.channels.find(c=>c.key==='whatsapp').checkedAt,second.channels.find(c=>c.key==='whatsapp').checkedAt);
 assert.equal(runner.readSnapshot().checkedAt,runner.readSnapshot().checkedAt);
});
