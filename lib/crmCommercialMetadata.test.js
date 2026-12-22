import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {commercialMetadataMap} from './crmCommercialMetadata.js';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';

const A='11111111-1111-4111-8111-111111111111';
const B='22222222-2222-4222-8222-222222222222';
const C='33333333-3333-4333-8333-333333333333';
const actor={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',email:'manager@example.invalid'};
const analysis={score:88,priority:'A',verdict:'Dictamen',summary:'Resumen',recommendation:'Recomendación',market:'Mercado',climate:'Instalación',next_steps:['Llamar'],risks:['Riesgo']};
function metadataDb({conversations=[],welcome=[],failWelcome=false}={}){
  const calls=[];
  const db={from(table){calls.push({table});const builder={select(fields){calls.push({table,select:fields});return builder;},in(key,values){calls.push({table,key,values});if(table==='crm_form_welcome_dispatches'&&failWelcome)throw Error('welcome unavailable');return Promise.resolve({data:table==='crm_conversations'?conversations:table==='crm_form_welcome_dispatches'?welcome:[],error:null});}};return builder;}};
  return {db,calls};
}
test('metadata enriches only the supplied authorized conversation ids with existing case fields',async()=>{
  const {db,calls}=metadataDb({conversations:[
    {id:A,ticket_number:100001,source_channel:'email',origin:'institutional_email',qualification_data:{lead_analysis:analysis,form_submission:{fields:{'Ciudad o región':'Rosario','País':'Argentina'}}}},
    {id:B,ticket_number:100002,source_channel:'email',origin:'institutional_email',qualification_data:{lead_analysis:{score:40},form_submission:{fields:{'Ciudad':'Madrid','País':'España'}}}},
  ],welcome:[{conversation_id:A,status:'accepted',accepted_at:'2026-12-21T15:00:00Z',created_at:'2026-12-21T14:59:00Z'}]});
  const map=await commercialMetadataMap(db,{conversationIds:[A],formConversationIds:[A]});
  assert.equal(map.size,1);
  assert.deepEqual(map.get(A),{
    ticket_reference:'PB-11111111111141118111111111111111',
    short_ticket_reference:'PB-100001',
    leadAnalysis:analysis,
    qualificationScore:88,
    location:{city:'Rosario',country:'Argentina'},
    welcome:{state:'accepted',at:'2026-12-21T15:00:00Z'},
  });
  const conversationQuery=calls.find((call)=>call.table==='crm_conversations'&&call.values);
  assert.deepEqual(conversationQuery.values,[A]);
  const welcomeQuery=calls.find((call)=>call.table==='crm_form_welcome_dispatches'&&call.values);
  assert.deepEqual(welcomeQuery.values,[A]);
});
test('metadata never invents fields and ignores optional welcome lookup failure',async()=>{
  const {db}=metadataDb({conversations:[{id:A,ticket_number:null,qualification_data:'not-json'}],failWelcome:true});
  const map=await commercialMetadataMap(db,{conversationIds:[A],formConversationIds:[A]});
  assert.deepEqual(map.get(A),{ticket_reference:'PB-11111111111141118111111111111111'});
  assert.equal((await commercialMetadataMap(db,{conversationIds:[]})).size,0);
});
test('metadata also reads only the case conversation for an authorized WhatsApp read, never a global query',async()=>{
  const calls=[];
  const db={from(table){const builder={select(fields){calls.push({table,select:fields});return builder;},eq(key,value){calls.push({table,key,value});return builder;},in(key,values){calls.push({table,key,values});return Promise.resolve({data:table==='crm_conversations'?[{id:B,ticket_number:200002,qualification_data:{lead_analysis:{score:77},form_submission:{fields:{'Ciudad':'Lima','País':'Perú'}}}}]:[],error:null});},async maybeSingle(){return {data:table==='crm_commercial_cases'?{conversation_id:B}:null,error:null};}};return builder;},async rpc(name){if(name==='crm_commercial_team_role')return{data:'manager'};if(name==='crm_commercial_team_case_read')return{data:{id:C,version:1,progressState:'en_atencion',nextStep:'Llamar'}};if(name==='crm_commercial_team_schedule_read')return{data:{nextContactAt:'2099-01-01T12:00:00Z'}};if(name==='crm_commercial_team_case_list')return{data:[]};return{data:null};}};
  const api=createCommercialTeamApi({db,sendClaimed:async()=>{},resolveTrustedSuperadmin:async()=>false});
  const result=await api.read(actor,'whatsapp',C);
  assert.equal(result.id,C);
  assert.equal(result.sourceLabel,'WhatsApp');
  assert.equal(result.ticket_reference,'PB-22222222222242228222222222222222');
  assert.equal(result.short_ticket_reference,'PB-200002');
  assert.equal(result.qualificationScore,77);
  assert.deepEqual(result.location,{city:'Lima',country:'Perú'});
  assert.deepEqual(calls.find(call=>call.table==='crm_conversations'&&call.values).values,[B]);
  assert.ok(!calls.some(call=>call.table==='user_roles'||call.table==='crm_lead_notifications'));
});
test('list enriches the authorized case ids after the three case-scope RPCs and keeps no referral/agenda fabrication',async()=>{
  const sequence=[];let roleCalls=0;
  const conversations=new Map([
    [A,{id:A,ticket_number:100001,qualification_data:{lead_analysis:analysis,form_submission:{fields:{'Ciudad o región':'Rosario','País':'Argentina'}}}}],
    [B,{id:B,ticket_number:200002,qualification_data:{lead_analysis:{score:61},form_submission:{fields:{'Ciudad':'Lima','País':'Perú'}}}}],
  ]);
  const db={async rpc(name){sequence.push({name});if(name==='crm_commercial_team_role'){roleCalls++;return{data:'manager'};}if(name==='crm_commercial_team_case_list')return{data:[{id:C,version:1}]};if(name==='crm_commercial_team_form_list')return{data:[{id:A,channel:'form',version:1}]};if(name==='crm_commercial_team_schedule_list')return{data:[{id:C,channel:'whatsapp',conversationId:B,nextContactAt:'2099-01-01T12:00:00Z',reminderHours:[24,8]},{id:A,channel:'form',conversationId:A,nextContactAt:'2099-01-02T12:00:00Z',reminderHours:[24,8]}]};return{data:[]};},from(table){const builder={select(fields){return builder;},in(key,values){sequence.push({table,values});if(table==='crm_form_welcome_dispatches')return Promise.resolve({data:[{conversation_id:A,status:'accepted',accepted_at:'2026-12-21T15:00:00Z'}],error:null});if(table==='crm_conversations')return Promise.resolve({data:values.map(id=>conversations.get(id)).filter(Boolean),error:null});return Promise.resolve({data:[],error:null});},eq(){return builder;},async maybeSingle(){return{data:null,error:null};}};return builder;}};
  const api=createCommercialTeamApi({db,sendClaimed:async()=>{},resolveTrustedSuperadmin:async()=>false});
  const result=await api.list(actor);
  const form=result.cases.find(item=>item.channel==='form');
  const whatsapp=result.cases.find(item=>item.channel==='whatsapp');
  assert.equal(roleCalls,1);
  assert.equal(form.ticket_reference,'PB-11111111111141118111111111111111');
  assert.equal(form.short_ticket_reference,'PB-100001');
  assert.equal(form.qualificationScore,88);
  assert.deepEqual(form.location,{city:'Rosario',country:'Argentina'});
  assert.deepEqual(form.welcome,{state:'accepted',at:'2026-12-21T15:00:00Z'});
  assert.equal(whatsapp.ticket_reference,'PB-22222222222242228222222222222222');
  assert.equal(whatsapp.qualificationScore,61);
  assert.equal(Object.hasOwn(form,'referral'),false);
  assert.equal(Object.hasOwn(form,'agendaCompletions'),false);
  const firstTable=sequence.findIndex(entry=>entry.table);
  const lastRpc=Math.max(...sequence.map((entry,index)=>entry.name?index:-1));
  assert.ok(firstTable>lastRpc,'metadata query must follow the authorizing RPCs');
  const conversationCalls=sequence.filter(entry=>entry.table==='crm_conversations');
  assert.ok(conversationCalls.every(entry=>entry.values.every(id=>[A,B].includes(id))));
  assert.ok(sequence.some(entry=>entry.table==='crm_form_welcome_dispatches'&&entry.values.length===1&&entry.values[0]===A));
});
test('denied case reads perform no metadata query',async()=>{
  const calls=[];
  const db={async rpc(name){if(name==='crm_commercial_team_role')return{data:'manager'};if(name==='crm_commercial_team_form_read')return{data:null};return{data:null};},from(table){calls.push(table);throw Error('metadata must not be queried');}};
  const api=createCommercialTeamApi({db,sendClaimed:async()=>{},resolveTrustedSuperadmin:async()=>false});
  await assert.rejects(api.read(actor,'form',A),{status:404,code:'NOT_AVAILABLE'});
  assert.deepEqual(calls,[]);
});
test('metadata DTO and query batches stay bounded',async()=>{
  const many=Array.from({length:14},(_,index)=>`Paso ${index+1}`),risks=Array.from({length:14},(_,index)=>`Riesgo ${index+1}`);
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{lead_analysis:{next_steps:many,risks}}}]});
  const metadata=(await commercialMetadataMap(db,{conversationIds:[A]})).get(A);
  assert.equal(metadata.leadAnalysis.next_steps.length,12);
  assert.equal(metadata.leadAnalysis.risks.length,12);
  const ids=Array.from({length:101},(_,index)=>`00000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`);
  const {db:batchDb,calls}=metadataDb({});
  await commercialMetadataMap(batchDb,{conversationIds:ids});
  assert.deepEqual(calls.filter((call)=>call.table==='crm_conversations'&&call.values).map((call)=>call.values.length),[100,1]);
});
test('metadata contract adds no metadata route and does not touch accepted notifications; F10 referral route is explicit',async()=>{
  const source=await readFile(new URL('./crmCommercialTeamApi.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/\/metadata\b/);
  const referralRoutes=[...source.matchAll(/['\"](\/api\/admin\/crm\/[^'\"]*\/referral[^'\"]*)['\"]/g)].map(match=>match[1]);
  assert.deepEqual(referralRoutes,['/api/admin/crm/commercial-cases/:id/referral']);
  const agendaRoutes=[...source.matchAll(/['\"](\/api\/admin\/crm\/[^'\"]*agenda[^'\"]*)['\"]/g)].map(match=>match[1]).sort();
  assert.deepEqual(agendaRoutes,['/api/admin/crm/commercial-agenda/completed','/api/admin/crm/commercial-cases/:id/agenda/complete','/api/admin/crm/commercial-cases/:id/agenda/reschedule']);
  assert.doesNotMatch(source,/crm_lead_notifications/);
  assert.doesNotMatch(source,/\/api\/admin\/crm\/lead-notifications/);
});


test('score is projected only when it is a real finite number between 0 and 100 and grade is explicit A-D',async()=>{
  for(const score of [null,false,'','   ',[],NaN,undefined,'0']){
    const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{lead_analysis:{score,verdict:'Dictamen válido'}}}]});
    const metadata=(await commercialMetadataMap(db,{conversationIds:[A]})).get(A);
    assert.equal(Object.hasOwn(metadata,'qualificationScore'),false,String(score));
    assert.equal(Object.hasOwn(metadata.leadAnalysis||{},'score'),false,String(score));
  }
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{lead_analysis:{score:0,grade:'B',verdict:'Cero real'}}}]});
  const metadata=(await commercialMetadataMap(db,{conversationIds:[A]})).get(A);
  assert.equal(metadata.qualificationScore,0);
  assert.equal(metadata.leadAnalysis.score,0);
  assert.equal(metadata.qualificationGrade,'B');
  assert.equal(metadata.leadAnalysis.grade,'B');
});
test('leadAnalysis is a bounded allowlisted DTO and never the arbitrary provider object',async()=>{
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{lead_analysis:{
    verdict:'  Dictamen  ',summary:'Resumen',recommendation:'Recomendación',market:'Mercado',climate:'Clima',priority:'B',
    next_steps:['Paso 1',7,'Paso 2','x'.repeat(501)],risks:['Riesgo 1'],
    score:75,grade:'A',analysis_id:'internal-analysis-id',token:'provider-secret',debug:{internal:true},sources:[{url:'https://private.invalid'}],identity:'Private identity',
  }}}]});
  const metadata=(await commercialMetadataMap(db,{conversationIds:[A]})).get(A);
  assert.deepEqual(metadata.leadAnalysis,{
    verdict:'Dictamen',summary:'Resumen',recommendation:'Recomendación',market:'Mercado',climate:'Clima',priority:'B',
    next_steps:['Paso 1','Paso 2'],risks:['Riesgo 1'],score:75,grade:'A',
  });
  assert.equal(metadata.qualificationScore,75);
  assert.equal(metadata.qualificationGrade,'A');
  assert.equal(Object.hasOwn(metadata.leadAnalysis,'analysis_id'),false);
  assert.equal(Object.hasOwn(metadata.leadAnalysis,'token'),false);
  assert.equal(Object.hasOwn(metadata.leadAnalysis,'debug'),false);
  assert.equal(Object.hasOwn(metadata.leadAnalysis,'sources'),false);
  assert.equal(Object.hasOwn(metadata.leadAnalysis,'identity'),false);
});
test('accepted welcome is not delivery and never takes created_at/updated_at as acceptance time',async()=>{
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{}}],welcome:[{conversation_id:A,status:'accepted',accepted_at:null,created_at:'2026-12-21T15:00:00Z',updated_at:'2026-12-21T15:05:00Z'}]});
  const metadata=(await commercialMetadataMap(db,{conversationIds:[A],formConversationIds:[A]})).get(A);
  assert.deepEqual(metadata.welcome,{state:'accepted'});
  assert.notEqual(metadata.welcome.state,'sent');
});
test('formConversationIds is always a subset of authorized conversationIds',async()=>{
  const {db,calls}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{}}],welcome:[{conversation_id:B,status:'accepted',accepted_at:'2026-12-21T15:00:00Z'}]});
  const map=await commercialMetadataMap(db,{conversationIds:[A],formConversationIds:[B]});
  assert.equal(map.size,1);
  assert.equal(Object.hasOwn(map.get(A),'welcome'),false);
  assert.ok(!calls.some((call)=>call.table==='crm_form_welcome_dispatches'&&call.values?.includes(B)));
});

test('testVisibilityVersion is projected only from the real conversation visibility counter',async()=>{
 const withVisibility=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{},test_visibility_version:0}]});
 const shown=(await commercialMetadataMap(withVisibility.db,{conversationIds:[A]})).get(A);
 assert.equal(shown.testVisibilityVersion,0);
 const absent=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{}}]});
 const hidden=(await commercialMetadataMap(absent.db,{conversationIds:[A]})).get(A);
 assert.equal(Object.hasOwn(hidden,'testVisibilityVersion'),false);
});

test('isTest is projected only from the four exact SQL test markers and never from QA names',async()=>{
 for(const marker of ['is_test','isTest','test','commercial_test']){
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{[marker]:true}}]});
  assert.equal((await commercialMetadataMap(db,{conversationIds:[A]})).get(A).isTest,true,marker);
 }
 for(const qualification_data of [{is_test:false},{is_test:'true'},{isTest:1},{name:'QA'},{email:'qa@example.test'},{commercial_test:null},{}]){
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data}]});
  assert.equal(Object.hasOwn((await commercialMetadataMap(db,{conversationIds:[A]})).get(A),'isTest'),false);
 }
});

test('testVisibilityVersion accepts only raw non-negative integer number or canonical PG numeric string',async()=>{
 for(const raw of [0,7,'0','7']){
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{},test_visibility_version:raw}]});
  assert.equal((await commercialMetadataMap(db,{conversationIds:[A]})).get(A).testVisibilityVersion,Number(raw),String(raw));
 }
 for(const raw of [null,false,true,'','  ',' 0','0 ','00','01','1.0','abc','-1',-1,-0.5,1.5,NaN,Infinity,{},[]]){
  const {db}=metadataDb({conversations:[{id:A,ticket_number:1,qualification_data:{},test_visibility_version:raw}]});
  assert.equal(Object.hasOwn((await commercialMetadataMap(db,{conversationIds:[A]})).get(A),'testVisibilityVersion'),false,JSON.stringify(raw));
 }
});
test('API read never invents visibility 0 from an unknown raw DB field',async()=>{
 for(const raw of [null,false,'','00','abc']){
  const db={from(table){const builder={select(){return builder;},in(){return Promise.resolve({data:table==='crm_conversations'?[{id:B,ticket_number:200002,qualification_data:{},test_visibility_version:raw}]:[],error:null});},async maybeSingle(){return {data:table==='crm_commercial_cases'?{conversation_id:B}:null,error:null};}};return builder;},async rpc(name){if(name==='crm_commercial_team_role')return{data:'manager'};if(name==='crm_commercial_team_case_read')return{data:{id:C,version:1,progressState:'en_atencion',nextStep:'Llamar'}};if(name==='crm_commercial_team_schedule_read')return{data:{nextContactAt:null}};if(name==='crm_commercial_team_case_list')return{data:[]};return{data:null};}};
  const api=createCommercialTeamApi({db,sendClaimed:async()=>{},resolveTrustedSuperadmin:async()=>false});
  const result=await api.read(actor,'whatsapp',C);
  assert.equal(Object.hasOwn(result,'testVisibilityVersion'),false,JSON.stringify(raw));
 }
});
