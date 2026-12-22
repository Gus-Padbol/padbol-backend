import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';
import {commercialMetadataMap} from './crmCommercialMetadata.js';

const A='11111111-1111-4111-8111-111111111111';
const B='22222222-2222-4222-8222-222222222222';
const C='33333333-3333-4333-8333-333333333333';
const actor={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',email:'manager@example.invalid'};
function fixture({estadoA='derivado',estadoB='derivado',formStatus='derivado',waStatus='open',formProgress='en_atencion',waProgress='en_atencion'}={}){
 const calls=[];
 const conversationRow=id=>({id,estado:id===A?estadoA:estadoB,ticket_number:id===A?100001:200002,source_channel:id===A?'email':'whatsapp',origin:id===A?'manual':'whatsapp:1376102838911694',qualification_data:{}});
 const builder=table=>{let fields='';const b={select(value){fields=value;return b;},in(key,values){calls.push({table,key,values,fields});if(table==='crm_conversations')return Promise.resolve({data:values.map(conversationRow),error:null});if(table==='crm_form_welcome_dispatches')return Promise.resolve({data:[],error:null});return Promise.resolve({data:[],error:null});},eq(key,value){calls.push({table,key,value,fields});return b;},async maybeSingle(){calls.push({table,maybeSingle:true});return {data:table==='crm_commercial_cases'?{conversation_id:B}:null,error:null};}};return b;};
 const db={async rpc(name,args){calls.push({name,args});if(name==='crm_commercial_team_role')return{data:'manager'};if(name==='crm_commercial_team_form_list')return{data:[{id:A,channel:'form',status:formStatus,version:1,progressState:formProgress,nextStep:'Seguir'}]};if(name==='crm_commercial_team_case_list')return{data:[{id:C,status:waStatus,version:1,progressState:waProgress,nextStep:'Responder'}]};if(name==='crm_commercial_team_schedule_list')return{data:[{id:C,channel:'whatsapp',conversationId:B,nextContactAt:'2099-01-01T12:00:00Z',reminderHours:[24,8]},{id:A,channel:'form',conversationId:A,nextContactAt:'2099-01-02T12:00:00Z',reminderHours:[24,8]}]};if(name==='crm_commercial_team_form_read')return{data:{id:A,channel:'form',status:formStatus,version:1,progressState:formProgress,inbound:[],replies:[]}};if(name==='crm_commercial_team_case_read')return{data:{id:C,status:waStatus,version:1,progressState:waProgress,inbound:[],replies:[]}};if(name==='crm_commercial_team_schedule_read')return{data:{nextContactAt:'2099-01-01T12:00:00Z',reminderHours:[24,8]}};if(name==='crm_commercial_team_calls_list')return{data:[]};return{data:[]};},from(table){calls.push({table,from:true});return builder(table);}};
 const api=createCommercialTeamApi({db,sendClaimed:async()=>{},resolveTrustedSuperadmin:async()=>false});
 return {api,calls};
}

test('list projects current derived state for both channels while preserving contract status/progress',async()=>{
 const {api,calls}=fixture();
 const {cases}=await api.list(actor);
 const form=cases.find(x=>x.channel==='form'),wa=cases.find(x=>x.channel==='whatsapp');
 assert.equal(form.status,'derivado');assert.equal(form.progressState,'en_atencion');assert.equal(form.conversationState,'derivado');
 assert.equal(wa.status,'open');assert.equal(wa.progressState,'en_atencion');assert.equal(wa.conversationState,'derivado');
 assert.equal(calls.some(x=>x.table==='crm_commercial_team_audit'),false);
 assert.equal(calls.some(x=>x.table==='crm_conversations'&&String(x.fields).split(',').includes('estado')),true);
});

test('read projects current conversation state for WhatsApp and form without replacing case status',async()=>{
 const {api}=fixture();
 const form=await api.read(actor,'form',A),wa=await api.read(actor,'whatsapp',C);
 assert.equal(form.status,'derivado');assert.equal(form.progressState,'en_atencion');assert.equal(form.conversationState,'derivado');
 assert.equal(wa.status,'open');assert.equal(wa.progressState,'en_atencion');assert.equal(wa.conversationState,'derivado');
});

test('current conversation state change removes derivation source; unknown state is omitted, not guessed',async()=>{
 const db={from(table){const b={select(){return b;},in(){return Promise.resolve({data:table==='crm_conversations'?[{id:A,estado:'en_atencion'},{id:B,estado:'invented'}]:[],error:null});}};return b;}};
 const map=await commercialMetadataMap(db,{conversationIds:[A,B]});
 assert.equal(map.get(A).conversationState,'en_atencion');
 assert.equal(Object.hasOwn(map.get(B),'conversationState'),false);
});
