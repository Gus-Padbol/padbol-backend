import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';

const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69';
const actorA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actorB='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const caseA='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const caseB='dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function fixture({role='manager', advisors=[], wa=[], forms=[], reassign=null}={}){
 const calls=[];const state=advisors.map(a=>({...a}));
 const db={async rpc(name,args){
  calls.push({name,args});
  if(name==='crm_commercial_team_role')return {data:role};
  if(name==='crm_commercial_team_case_list')return {data:wa};
  if(name==='crm_commercial_team_form_list')return {data:forms};
  if(name==='crm_commercial_team_advisors_list')return {data:state};
  if(name==='crm_commercial_advisor_add')return {data:{id:'legacy-add',email:args.p_email,status:'pending',advisorId:null}};
  if(name==='crm_commercial_advisor_disable_reassign'){const found=state.find(a=>a.id===args.p_advisor);if(found)found.active=false;return {data:reassign??{id:args.p_advisor,active:false,reassigned:0,reassignTo:args.p_reassign_to??null,cases:[]}};}
  if(name==='crm_commercial_advisor_request_decide')return {data:{id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',status:'approved'}};
  if(name==='crm_commercial_advisor_request'){const found=state.find(a=>String(a.email||'').toLowerCase()===String(args.p_email||'').toLowerCase());if(found&&args.p_name===''&&args.p_territory===''&&args.p_agreed_conditions===''){found.active=true;return {data:{id:'req-reactivate',email:found.email,name:'',territory:'',agreedConditions:'',status:'approved',advisorId:found.id}};}return {data:{id:'req-request',email:args.p_email,name:args.p_name,status:'pending',advisorId:null}};}
  return {data:[]};
 }};
 return {calls,api:createCommercialTeamApi({db,sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async()=>false})};
}

test('self-deactivation is denied by the server before any disable RPC',async()=>{
 const {calls,api}=fixture({role:'manager'});
 await assert.rejects(api.disableAdvisor({id:manager,email:'sm@padbol.com'},manager),e=>e.status===409&&e.code==='SELF_DEACTIVATION_FORBIDDEN');
 assert.equal(calls.some(c=>c.name==='crm_commercial_advisor_disable_reassign'||c.name==='crm_commercial_advisor_disable'),false);
});

test('manager disabling another advisor invokes one reassign RPC with trusted actor and destination; SQL locking is not executed by this mock test',async()=>{
 const {calls,api}=fixture({role:'manager',advisors:[{id:actorA,email:'a@example.com',active:true},{id:actorB,email:'b@example.com',active:true}],reassign:{id:actorA,active:false,reassigned:2,reassignTo:actorB,cases:[{id:caseA,channel:'whatsapp'},{id:caseB,channel:'form'}]}});
 const result=await api.disableAdvisor({id:manager,email:'sm@padbol.com'},actorA,actorB);
 const write=calls.find(c=>c.name==='crm_commercial_advisor_disable_reassign');
 assert.ok(write);assert.equal(write.args.p_actor,manager);assert.equal(write.args.p_advisor,actorA);assert.equal(write.args.p_reassign_to,actorB);assert.equal(calls.some(c=>c.name==='crm_commercial_case_assign'||c.name==='crm_commercial_case_assign_bulk'),false,'reassignment must not call per-case assign');
 assert.equal(result.ok,true);assert.equal(result.reassigned,2);assert.equal(result.active,false);assert.equal(result.advisor.id,actorA);assert.equal(result.advisor.active,false);assert.equal(result.advisor.reassignTo,actorB);assert.equal(result.advisor.reassignedCount,2);
});

test('reassigning to the same advisor or a malformed destination is rejected before write',async()=>{
 const {calls,api}=fixture({role:'manager'});
 for(const bad of [actorA,'not-a-uuid']){await assert.rejects(api.disableAdvisor({id:manager,email:'sm@padbol.com'},actorA,bad),e=>e.status===400&&e.code==='INVALID_REASSIGNMENT');}
 assert.equal(calls.some(c=>c.name==='crm_commercial_advisor_disable_reassign'),false);
});

test('advisor role cannot list another advisor cases, disable, enable or approve requests',async()=>{
 const {calls,api}=fixture({role:'advisor'});
 const user={id:actorB,email:'b@example.com'};
 for(const call of [()=>api.advisorCases(user,actorA),()=>api.disableAdvisor(user,actorA,actorB),()=>api.enableAdvisor(user,actorA),()=>api.decideAdvisor(user,'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','approved')]){await assert.rejects(call,e=>e.status===403);}
 assert.equal(calls.some(c=>/advisor_disable|advisor_add|request_decide/.test(c.name)),false);
});

test('advisor cases read lists only cases assigned to the requested advisor across both channels',async()=>{
 const {api}=fixture({role:'manager',wa:[{id:caseA,channel:'whatsapp',status:'open',version:2,assignedAdvisor:{id:actorA}},{id:'unrelated',assignedAdvisor:{id:actorB}}],forms:[{id:caseB,channel:'form',status:'nuevo',version:1,assignedAdvisor:{id:actorA}}]});
 const result=await api.advisorCases({id:manager,email:'sm@padbol.com'},actorA);
 assert.deepEqual(result.cases.map(c=>[c.id,c.channel]),[[caseA,'whatsapp'],[caseB,'form']]);
});

test('enabling an existing inactive advisor uses the existing add/enable RPC and is idempotent for active advisors',async()=>{
 const inv=[{id:actorA,email:'a@example.com',active:false,role:'advisor'},{id:actorB,email:'b@example.com',active:true,role:'advisor'}];
 const {calls,api}=fixture({role:'manager',advisors:inv});
 const changed=await api.enableAdvisor({id:manager,email:'sm@padbol.com'},actorA);
 assert.equal(changed.changed,true);assert.equal(changed.active,true);assert.equal(calls.find(c=>c.name==='crm_commercial_advisor_request').args.p_email,'a@example.com');assert.equal(calls.some(c=>c.name==='crm_commercial_advisor_add'),false);
 calls.length=0;const same=await api.enableAdvisor({id:manager,email:'sm@padbol.com'},actorB);
 assert.equal(same.changed,false);assert.equal(calls.some(c=>c.name==='crm_commercial_advisor_request'),false);
});

test('manager can approve advisor requests and missing/inactive destinations fail closed',async()=>{
 const {api}=fixture({role:'manager',advisors:[]});
 const decision=await api.decideAdvisor({id:manager,email:'sm@padbol.com'},'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','approved','ok');
 assert.equal(decision.status,'approved');
 const denied=fixture({role:'manager',advisors:[{id:actorA,email:'a@example.com',active:false}]});
 await assert.rejects(denied.api.enableAdvisor({id:manager,email:'sm@padbol.com'},caseA),e=>e.status===404);
});

test('manager role reports approval capability; advisor role does not',async()=>{
 const m=fixture({role:'manager'}),a=fixture({role:'advisor'});
 const managerRole=await m.api.role({id:manager,email:'sm@padbol.com'});const managerReq=await m.api.advisorRequests({id:manager,email:'sm@padbol.com'});
 assert.equal(managerRole.canApproveAdvisors,true);assert.equal(managerReq.canApprove,true);
 const advisorRole=await a.api.role({id:actorA,email:'a@example.com'});assert.equal(advisorRole.canApproveAdvisors,false);
});
