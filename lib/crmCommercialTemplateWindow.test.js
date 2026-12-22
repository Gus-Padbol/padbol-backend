import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';

const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69',caseId='11111111-1111-4111-8111-111111111111';
function fixture({inbound,origin}={}){
 const db={async rpc(name){if(name==='crm_commercial_team_role')return {data:'manager'};if(name==='crm_commercial_team_case_read')return {data:{id:caseId,inbound,origin,progressState:'nuevo',nextStep:'x',version:1}};if(name==='crm_commercial_team_schedule_read')return {data:{nextContactAt:null,reminderHours:[24,8]}};if(name==='crm_commercial_team_calls_list')return {data:[]};return {data:[]};}};
 return createCommercialTeamApi({db,resolveTrustedSuperadmin:async()=>false,getFollowupReadiness:async({language,templateKey})=>({ready:true,language,templateKey}),sendClaimed:async()=>{throw Error('not used');}});
}
const user={id:manager,email:'sm@padbol.com'};
const key='commercial_waiting_es_v1',current='whatsapp:1376102838911694';
test('API template window fails closed for future/malformed/missing and ignores a different inbound origin',async()=>{
 for(const inbound of [[{received_at:'2099-01-01T00:00:00.000Z',origin:current}],[{received_at:'not-a-date',origin:current}],[{received_at:null,origin:current}],[]]){
  await assert.rejects(fixture({inbound,origin:current}).whatsappTemplateCheck(user,'whatsapp',caseId,'es',key),{status:409,code:'TEMPLATE_WINDOW_UNKNOWN'});
 }
 await assert.rejects(fixture({inbound:[{received_at:'2026-12-20T00:00:00.000Z',origin:current}]}).whatsappTemplateCheck(user,'whatsapp',caseId,'es',key),{status:409,code:'TEMPLATE_WINDOW_UNKNOWN'});
 await assert.rejects(fixture({inbound:[{received_at:'2026-12-20T00:00:00.000Z'}],origin:current}).whatsappTemplateCheck(user,'whatsapp',caseId,'es',key),{status:409,code:'TEMPLATE_WINDOW_UNKNOWN'});
 await assert.rejects(fixture({inbound:[{received_at:'2026-12-20T00:00:00.000Z',origin:'whatsapp:999999999999999'}],origin:current}).whatsappTemplateCheck(user,'whatsapp',caseId,'es',key),{status:409,code:'TEMPLATE_WINDOW_UNKNOWN'});
 const old='2026-12-20T00:00:00.000Z';
 const mixed=await fixture({inbound:[{received_at:'2099-01-01T00:00:00.000Z',origin:'whatsapp:999999999999999'},{received_at:old,origin:current}],origin:current}).whatsappTemplateCheck(user,'whatsapp',caseId,'es',key);
 assert.equal(mixed.window.outside24h,true);assert.equal(mixed.window.lastInboundAt,new Date(old).toISOString());
 const near=await fixture({inbound:[{received_at:new Date(Date.now()-24*60*60*1000+60000).toISOString(),origin:current}],origin:current}).whatsappTemplateCheck(user,'whatsapp',caseId,'es',key);
 assert.equal(near.window.outside24h,false);
});
