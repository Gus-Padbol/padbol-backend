import test from 'node:test';
import assert from 'node:assert/strict';
import {registerAltaSedeRoutes} from '../routes/altaSede.js';
const response=()=>({statusCode:200,set(){return this;},status(s){this.statusCode=s;return this;},json(body){this.body=body;return this;}});
function fixture(overrides={}) {
 const routes=[];const auth=()=>{};const strict=()=>{};
 const service={crear:async()=>({ok:true,alta:{id:1,estado:'provisoria'}}),getOwn:async()=>({ok:true,alta:{id:1}}),approve:async()=>({ok:true,alta:{id:1}}),revoke:async()=>({ok:true,alta:{id:1}}),...overrides};
 registerAltaSedeRoutes({app:{post:(...a)=>routes.push(a),get:(...a)=>routes.push(a)},authenticate:auth,requireSuperAdmin:strict,service});
 return {routes,auth,strict};
}
test('all routes require injected auth; no principal returns 401 without service call',async()=>{
 let called=false;const {routes,auth}=fixture({crear:()=>{called=true;}});
 assert.equal(routes.length,4);for(const route of routes) assert.equal(route[1],auth);
 const res=response();await routes[0][2]({body:{principal:{id:'spoof'}}},res);assert.equal(res.statusCode,401);assert.equal(called,false);
});
test('create uses only authenticated principal and header key; hides repository internals',async()=>{
 let args;const principal={id:'verified'};
 const {routes}=fixture({crear:async a=>{args=a;return {ok:true,idempotente:false,alta:{id:1,estado:'provisoria',idempotency_key:'secret',titular_email:'private',principal_user_id:'internal'}};}});
 const body={principal:{id:'spoof'},clave:'spoof'};const res=response();
 await routes[0][2]({user:principal,headers:{'idempotency-key':'real'},body},res);
 assert.equal(args.principal,principal);assert.equal(args.clave,'real');assert.equal(args.payload,body);assert.equal(res.statusCode,201);
 assert.deepEqual(res.body,{ok:true,alta:{id:1,estado:'provisoria'},idempotente:false});
});
test('idempotent create returns 200',async()=>{
 const {routes}=fixture({crear:async()=>({ok:true,idempotente:true,alta:{id:1}})});const res=response();await routes[0][2]({user:{id:'verified'}},res);assert.equal(res.statusCode,200);
});
test('approval and revoke receive verified principal and route id, never client principal',async()=>{
 const calls=[];const {routes,strict}=fixture({approve:async a=>{calls.push(a);return {ok:false,status:403};},revoke:async a=>{calls.push(a);return {ok:false,status:403};}});
 const req={user:{id:'verified'},params:{id:'9'},body:{principal:'spoof',motivo:'reason'}};
 for(const route of routes.slice(2)){const res=response();assert.equal(route[2],strict);await route[3](req,res);assert.equal(res.statusCode,403);}
 assert.deepEqual(calls,[{principal:req.user,id:'9'},{principal:req.user,id:'9',motivo:'reason'}]);
});
test('errors preserve bounded status without leaking SQL or private data',async()=>{
 for(const failure of [{ok:false,status:409,error:'secret SQL'},new Error('secret SQL')]){
  const {routes}=fixture({getOwn:async()=>{if(failure instanceof Error)throw failure;return failure;}});const res=response();await routes[1][2]({user:{id:'verified'}},res);
  assert.equal(res.statusCode,failure.status||503);assert.doesNotMatch(JSON.stringify(res.body),/secret|SQL/);
 }
});
