import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createCommercialTeamApi,registerCommercialTeamRoutes} from './crmCommercialTeamApi.js';

const manager='7225442b-defd-42c1-a5a2-b9c1c339fa69';
const actorA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actorB='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const caseA='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const caseB='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const user={id:manager,email:'sm@padbol.com'};

async function serve(api){
 const app=express();app.use(express.json());registerCommercialTeamRoutes(app,{api,authUserFromBearer:async()=>user,logger:{error(){}}});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 return {base:`http://127.0.0.1:${server.address().port}/api/admin/crm/commercial`,close:()=>new Promise(r=>server.close(r))};
}
function advisorFixture({advisors=[],reassign=null,requestMode='pending',addMode='approved',readbackMode='ok'}={}){
 const state=advisors.map(a=>({...a}));const calls=[];const reads={count:0};
 const bad=()=>readbackMode==='fail'?{error:{message:'unavailable'}}:readbackMode==='malformed'?{data:null}:readbackMode==='wrongId'?{data:state.map(a=>({...a,id:a.id===actorA&&a.active?actorB:a.id}))}:readbackMode==='wrongEmail'?{data:state.map(a=>({...a,email:a.active?'other@x.test':a.email}))}:null;
 const db={async rpc(name,args){calls.push({name,args});
  if(name==='crm_commercial_team_role')return {data:'manager'};
  if(name==='crm_commercial_team_advisors_list'){const badResult=bad();if(badResult)return badResult;reads.count++;return {data:state};}
  if(name==='crm_commercial_advisor_disable_reassign'){
   const found=state.find(a=>a.id===args.p_advisor);if(found)found.active=false;
   return {data:reassign??{id:args.p_advisor,active:false,reassigned:0,reassignTo:args.p_reassign_to??null,cases:[]}};
  }
  if(name==='crm_commercial_advisor_add')return {data:{id:'legacy-add',email:args.p_email,status:'pending',advisorId:null}};
  if(name==='crm_commercial_advisor_request'){
   const found=state.find(a=>String(a.email||'').toLowerCase()===String(args.p_email||'').toLowerCase());
   const reactivation=Boolean(found&&args.p_name===''&&args.p_territory===''&&args.p_agreed_conditions==='');
   if(reactivation){if(addMode==='pending')return {data:{id:'req-reactivate',email:args.p_email,status:'pending',advisorId:null}};if(addMode==='pending_verification')return {data:{id:'req-reactivate',email:args.p_email,status:'pending_verification',advisorId:null}};found.active=true;return {data:{id:'req-reactivate',email:args.p_email,status:'approved',advisorId:found.id}};}
   if(requestMode==='pending')return {data:{id:'req-pending',email:args.p_email,name:args.p_name,territory:args.p_territory,agreedConditions:args.p_agreed_conditions,status:'pending',advisorId:null}};
   if(requestMode==='pending_verification')return {data:{id:'req-pending-ver',email:args.p_email,name:args.p_name,territory:args.p_territory,agreedConditions:args.p_agreed_conditions,status:'pending_verification',advisorId:null}};
   if(found)found.active=true;
   return {data:{id:'req-approved',email:args.p_email,name:args.p_name,territory:args.p_territory,agreedConditions:args.p_agreed_conditions,status:'approved',advisorId:found?.id}};
  }
  return {data:[]};
 }};
 const api=createCommercialTeamApi({db,sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async()=>false});
 return {api,state,calls,reads};
}
test('HTTP D02: deactivate 0/N cases returns flat B DTO + Web advisor envelope only after advisor readback',async()=>{
 const f=advisorFixture({advisors:[{id:actorA,email:'a@x.test',name:'Ana',active:true,role:'advisor'},{id:actorB,email:'b@x.test',name:'Bob',active:true,role:'advisor'}],reassign:{id:actorA,active:false,reassigned:0,reassignTo:null,cases:[]}});
 const s=await serve(f.api);try{
  let r=await fetch(`${s.base}-advisors/${actorA}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:false})});assert.equal(r.status,200);
  let j=await r.json();assert.equal(j.ok,true);assert.equal(j.id,actorA);assert.equal(j.active,false);assert.equal(j.reassigned,0);assert.equal(j.reassignTo,null);assert.deepEqual(j.advisor,{id:actorA,active:false,reassignTo:null,reassignedCount:0});
  assert.ok(f.calls.some(c=>c.name==='crm_commercial_team_advisors_list'));assert.ok(f.reads.count>=1);
  // N cases + reassignment destination must be read back as active.
  f.state[0].active=true;
  f.records=f.records;
  const copy=advisorFixture({advisors:[{id:actorA,email:'a@x.test',name:'Ana',active:true,role:'advisor'},{id:actorB,email:'b@x.test',name:'Bob',active:true,role:'advisor'}],reassign:{id:actorA,active:false,reassigned:2,reassignTo:actorB,cases:[{id:caseA,channel:'whatsapp'},{id:caseB,channel:'form'}]}});
  const s2=await serve(copy.api);try{
   r=await fetch(`${s2.base}-advisors/${actorA}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:false,reassignTo:actorB})});assert.equal(r.status,200);
   j=await r.json();assert.equal(j.reassigned,2);assert.equal(j.reassignTo,actorB);assert.deepEqual(j.advisor,{id:actorA,active:false,reassignTo:actorB,reassignedCount:2});
  }finally{await s2.close();}
 }finally{await s.close();}
 // readback failure and partial/malformed RPC never confirm.
 for(const mode of ['fail','malformed']){
  const bad=advisorFixture({advisors:[{id:actorA,email:'a@x.test',active:true,role:'advisor'}],readbackMode:mode});
  const s3=await serve(bad.api);try{const res=await fetch(`${s3.base}-advisors/${actorA}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:false})});assert.equal(res.status,503);}finally{await s3.close();}
 }
 const partial=advisorFixture({advisors:[{id:actorA,email:'a@x.test',active:false,role:'advisor'}],reassign:{id:actorA,active:true,reassigned:0,reassignTo:null,cases:[]}});
 const s4=await serve(partial.api);try{const res=await fetch(`${s4.base}-advisors/${actorA}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:false})});assert.equal(res.status,503);}finally{await s4.close();}
});
test('HTTP F15: approved add/reactivate requires active advisor readback; pending never active',async()=>{
 const pending=advisorFixture({advisors:[{id:actorA,email:'a@x.test',name:'Ana',active:false,role:'advisor'}],requestMode:'pending_verification'});
 const s=await serve(pending.api);try{
  let r=await fetch(`${s.base}-advisors`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'new@x.test',name:'Nueva',territory:'Sur',agreedConditions:'ok'})});
  assert.equal(r.status,200);let j=await r.json();assert.equal(j.status,'pending_verification');assert.equal(j.advisor,undefined);assert.equal(pending.calls.some(c=>c.name==='crm_commercial_advisor_add'),false);assert.equal(pending.calls.filter(c=>c.name==='crm_commercial_advisor_request').length,1);
 }finally{await s.close();}
 const approved=advisorFixture({advisors:[{id:actorB,email:'new@x.test',name:'Nueva',active:false,role:'advisor'}],requestMode:'approved'});
 const s2=await serve(approved.api);try{
  let r=await fetch(`${s2.base}-advisors`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'new@x.test',name:'Nueva',territory:'Sur',agreedConditions:'ok'})});
  assert.equal(r.status,200);let j=await r.json();assert.equal(j.status,'approved');assert.equal(j.advisor.id,actorB);assert.equal(j.advisor.active,true);
  // reactivation pending must not become active
  const pendingRe=advisorFixture({advisors:[{id:actorA,email:'a@x.test',name:'Ana',active:false,role:'advisor'}],addMode:'pending'});
  const s3=await serve(pendingRe.api);try{const rr=await fetch(`${s3.base}-advisors/${actorA}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:true})});assert.equal(rr.status,200);const jj=await rr.json();assert.equal(jj.active,false);assert.equal(jj.changed,false);assert.equal(jj.advisor.active,false);}finally{await s3.close();}
  const react=advisorFixture({advisors:[{id:actorA,email:'a@x.test',name:'Ana',active:false,role:'advisor'}],addMode:'approved'});
  const s4=await serve(react.api);try{const rr=await fetch(`${s4.base}-advisors/${actorA}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:true})});assert.equal(rr.status,200);const jj=await rr.json();assert.equal(jj.active,true);assert.equal(jj.changed,true);assert.equal(jj.advisor.active,true);}finally{await s4.close();}
  for(const readbackMode of ['malformed','wrongId','wrongEmail']){
   const noRead=advisorFixture({advisors:[{id:actorA,email:'a@x.test',name:'Ana',active:false,role:'advisor'}],addMode:'approved',readbackMode});
   const s5=await serve(noRead.api);try{const rr=await fetch(`${s5.base}-advisors/${actorA}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:true})});assert.equal(rr.status,503,readbackMode);}finally{await s5.close();}
  }
 }finally{await s2.close();}
});
function referralDb({rows,auditError=false,revokeSecondRead=false}={}){
 let readCount=0,auditQueries=0;
 const chain=(table,kind)=>{let filter={};const q={
  select(){return q},eq(key,value){filter[key]=value;return q},filter(key,op,value){if(String(key).startsWith('details->>'))filter['json:'+String(key).slice(10)]=value;else filter[key]=value;return q},order(){return q},limit(){return q},
  async maybeSingle(){if(table==='crm_commercial_cases')return {data:{conversation_id:caseA}};return {data:null,error:null};},
  then(resolve,reject){const run=async()=>{
   if(table==='crm_commercial_team_audit'){auditQueries++;if(auditError)return {data:null,error:{message:'audit unavailable'}};return {data:rows.filter(r=>String(r.subject_id)===String(filter.subject_id)&&(!filter.action||r.action===filter.action)&&Object.entries(filter).filter(([k])=>k.startsWith('json:')).every(([k,v])=>String(r.details?.[k.slice(5)]??'')===String(v))),error:null};}
   return {data:[],error:null};
  };return run().then(resolve,reject);}
 };return q;};
 const db={from(table){if(!['crm_commercial_team_audit','crm_commercial_cases'].includes(table))throw Error('unexpected table '+table);return chain(table);},async rpc(name,args){
  if(name==='crm_commercial_team_role')return {data:'manager'};
  if(name==='crm_commercial_team_form_read'){readCount++;if(revokeSecondRead&&readCount>1)return {data:null};return {data:{id:args.p_id,fields:{},inbound:[],replies:[]}};}
  if(name==='crm_commercial_team_schedule_read')return {data:{nextContactAt:null,reminderHours:[24,8],closureOutcome:null}};
  if(name==='crm_commercial_team_calls_list')return {data:[]};
  if(name==='crm_commercial_team_case_read')return {data:{id:args.p_case,inbound:[],replies:[]}};
  throw Error('unexpected rpc '+name);
 }};
 return {db,get readCount(){return readCount},get auditQueries(){return auditQueries}};
}
function referralApi(db){return createCommercialTeamApi({db,sendClaimed:async()=>({status:'sent'}),resolveTrustedSuperadmin:async()=>false});}
const activityId='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const auditRow={id:1,actor_id:manager,action:'case_referred',subject_id:caseA,created_at:'2026-12-22T01:00:00.000Z',details:{to:'direction',why:'Otro',note:'Nota persistida',activityId,channel:'form',conversationId:caseA}};
test('HTTP F10 referral readback is explicit, actor/case/channel/activity scoped and fails closed on audit/scope errors',async()=>{
 const f=referralDb({rows:[auditRow]});const s=await serve(referralApi(f.db));try{
  const r=await fetch(`${s.base}-cases/${caseA}/referral?channel=form&activityId=${activityId}`);assert.equal(r.status,200);
  const j=await r.json();assert.deepEqual(j,{channel:'form',caseId:caseA,conversationId:caseA,activityId,state:'derivado',to:'direction',why:'Otro',note:'Nota persistida',actorId:manager,createdAt:'2026-12-22T01:00:00.000Z'});
  assert.equal(f.readCount,2);assert.ok(f.auditQueries>=1);
  // Another authorized actor for the same case may read the legitimate audit history.
  const actorOther=referralApi(referralDb({rows:[{...auditRow,actor_id:actorA}]}).db);const so=await serve(actorOther);try{const resp=await fetch(`${so.base}-cases/${caseA}/referral?channel=form&activityId=${activityId}`);assert.equal(resp.status,200);assert.equal((await resp.json()).actorId,actorA);}finally{await so.close();}
  const channelMismatch=referralApi(referralDb({rows:[{...auditRow,details:{...auditRow.details,channel:'whatsapp'}}]}).db);const sc=await serve(channelMismatch);try{assert.equal((await fetch(`${sc.base}-cases/${caseA}/referral?channel=form&activityId=${activityId}`)).status,404);}finally{await sc.close();}
  assert.equal((await fetch(`${s.base}-cases/${caseA}/referral?channel=form&activityId=${actorB}`)).status,404);
  assert.equal((await fetch(`${s.base}-cases/${caseB}/referral?channel=form&activityId=${activityId}`)).status,404);
 }finally{await s.close();}
 const unavailable=referralApi(referralDb({rows:[auditRow],auditError:true}).db);const su=await serve(unavailable);try{assert.equal((await fetch(`${su.base}-cases/${caseA}/referral?channel=form&activityId=${activityId}`)).status,503);}finally{await su.close();}
 const revoked=referralDb({rows:[auditRow],revokeSecondRead:true});const sr=await serve(referralApi(revoked.db));try{assert.equal((await fetch(`${sr.base}-cases/${caseA}/referral?channel=form&activityId=${activityId}`)).status,404);assert.ok(revoked.readCount>=2);}finally{await sr.close();}
 const corrupt=referralDb({rows:[{...auditRow,details:{...auditRow.details,activityId:undefined}}]});const sx=await serve(referralApi(corrupt.db));try{assert.equal((await fetch(`${sx.base}-cases/${caseA}/referral?channel=form`)).status,503);}finally{await sx.close();}
});
