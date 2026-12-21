import test from 'node:test';import assert from 'node:assert/strict';import {initializeQaCommercialCore} from './crmCommercialQaBootstrap.js';
const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env={RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',RENDER_GIT_COMMIT:'a'.repeat(40)};
const user={id:'11111111-1111-4111-8111-111111111111',email:'fixture@example.invalid'};
// availability: respuesta de db.from('crm_lead_notifications') -> {data, error}
function fixture({role='manager',badTarget=false,availability={data:[],error:null},trackNotif=null}={}){
  let calls=[];let writes=0;const routes=new Map();
  const app={get:(p,h)=>routes.set('GET '+p,h),post:(p,h)=>routes.set('POST '+p,h),patch:(p,h)=>routes.set('PATCH '+p,h),put:(p,h)=>routes.set('PUT '+p,h),delete:(p,h)=>routes.set('DELETE '+p,h)};
  const db={
    rpc:async(n,a)=>{calls.push(n);if(n==='crm_commercial_team_role')return {data:role};return {data:[]};},
    from(table){
      if(table==='crm_lead_notifications'){
        let seenSelect=null,seenEq=null,seenLimit=null;
        const builder={
          select(col){seenSelect=col;return this;},
          eq(col,val){seenEq={col,val};return this;},
          async limit(n){seenLimit=n;if(trackNotif)trackNotif({seenSelect,seenEq,seenLimit});return availability;},
        };
        return builder;
      }
      writes++;throw Error('unexpected table access');
    }
  };
  const pool={connect:async()=>({connectionParameters:{host:badTarget?'production.invalid':'db.vxikhdulhuvghfqeutnp.supabase.co',user:'postgres',database:'postgres'},query:async q=>({rows:q.includes('current_database')?[{database_name:'postgres',sql_role:'postgres',isolation:'read committed',readonly:'on'}]:[]}),release(){}})};
  const result=initializeQaCommercialCore({app,db,pool,runtime,env,authUserFromBearer:async r=>r.user,resolveTrustedSuperadmin:async()=>false});
  return {result,routes,calls,get writes(){return writes;}};
}
test('production does not mount or instantiate any dependency',()=>{assert.deepEqual(initializeQaCommercialCore({runtime:{staging:false},env:{}}),{enabled:false});});
test('unattested QA fails closed',()=>{assert.throws(()=>initializeQaCommercialCore({runtime,env:{...env,RENDER_GIT_COMMIT:''}}),e=>e.code==='QA_RUNTIME_UNAVAILABLE');});
test('empty existing table => notifications true (available)',async()=>{const f=fixture({availability:{data:[],error:null}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,true);assert.equal(role.canApproveAdvisors,false);assert.equal(role.capabilities.outbound,false);assert.equal(f.writes,0);});
test('absent table PGRST205 => notifications false',async()=>{const f=fixture({availability:{data:null,error:{code:'PGRST205',message:'table missing'}}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,false);assert.equal(f.writes,0);});
test('permission denied 42501 => notifications false',async()=>{const f=fixture({availability:{data:null,error:{code:'42501',message:'permission denied'}}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,false);});
test('malformed response => notifications false',async()=>{const f=fixture({availability:{data:'not-an-array',error:null}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,false);});
test('response without error field (undefined) => notifications false',async()=>{const f=fixture({availability:{data:[]}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,false);});
test('one valid uuid row => notifications true',async()=>{const f=fixture({availability:{data:[{id:'22222222-2222-4222-8222-222222222222'}],error:null}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,true);});
test('row without valid uuid id => notifications false',async()=>{const f=fixture({availability:{data:[{id:'not-a-uuid'}],error:null}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,false);});
test('rows>1 (should be limit1) => notifications false',async()=>{const f=fixture({availability:{data:[{id:'22222222-2222-4222-8222-222222222222'},{id:'33333333-3333-4333-8333-333333333333'}],error:null}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,false);});
test('null data with null error => notifications false',async()=>{const f=fixture({availability:{data:null,error:null}});const role=await f.result.api.role(user);assert.equal(role.capabilities.notifications,false);});
test('availability read filters exact actor + limit 1',async()=>{let seen=null;const f=fixture({trackNotif:v=>{seen=v;}});await f.result.api.role(user);assert.deepEqual(seen.seenEq,{col:'user_id',val:user.id});assert.equal(seen.seenSelect,'id');assert.equal(seen.seenLimit,1);});
test('actor without role => no availability read',async()=>{let reads=0;const f=fixture({role:'none',trackNotif:()=>{reads++;}});await assert.rejects(f.result.api.role(user),e=>e.status===403);assert.equal(reads,0);});
test('nonmember remains forbidden; no fallback manager',async()=>{const f=fixture({role:'none'});await assert.rejects(f.result.api.role(user),e=>e.status===403);await assert.rejects(f.result.api.manualCreate(user,{email:'x@example.invalid'}),e=>e.status===403);assert.equal(f.writes,0);});
test('wrong connected DB is rejected before role RPC',async()=>{const f=fixture({badTarget:true});await assert.rejects(f.result.api.role(user),e=>e.code==='QA_RUNTIME_UNAVAILABLE');assert.equal(f.calls.length,0);});
test('outbound/provider/advisor mutations blocked before claims/writes',async()=>{const f=fixture();for(const n of ['reply','retryReply','whatsappTemplateSend','translate','followupStart','followupCancel','addAdvisor','decideAdvisor','disableAdvisor','enableAdvisor'])await assert.rejects(f.result.api[n](user),e=>e.code===('addAdvisor decideAdvisor disableAdvisor enableAdvisor'.split(' ').includes(n)?'QA_PERMISSION_CHANGES_DISABLED':'OUTBOUND_DISABLED'));assert.ok(f.calls.every(n=>n==='crm_commercial_team_role'));assert.equal(f.writes,0);assert.equal(f.result.background,false);});
test('existing route contract rejects missing session 401',async()=>{const f=fixture();let status;let body;const res={set(){},status(s){status=s;return this;},json(v){body=v;return this;}};await f.routes.get('GET /api/admin/crm/commercial-role')({},res);assert.equal(status,401);assert.equal(body.error,'UNAUTHENTICATED');});
test('missing original default manager blocks manual create before any mutation',async()=>{const {createManualLead}=await import('/Users/padbol2022/PADBOL-LAB-DEEPSEEK/padbol-backend-canonical/.worktrees/jefe26-alta-voice-qa-20261211/lib/crmManualLead.js');let mutations=0;const read={select(){return this;},eq(){return this;},async maybeSingle(){return {data:null,error:null};},insert(){mutations++;throw Error('unexpected mutation');}};const db={from:()=>read,rpc:async()=>({data:'none',error:null})};await assert.rejects(createManualLead(db,{actor:user.id,role:'manager',superadmin:true},{name:'Local fixture',email:'local@example.invalid'}),e=>e.status===400&&e.code==='MANUAL_INVALID_ADVISOR');assert.equal(mutations,0);});
