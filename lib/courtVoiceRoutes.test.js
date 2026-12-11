import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCourtVoiceRoutes } from '../routes/courtVoice.js';
function fixture(service) {
 const routes=[];const app=Object.fromEntries(['get','put','post','patch','delete'].map(method=>[method,(...args)=>routes.push({method,args})]));
 const authenticate=()=>{};registerCourtVoiceRoutes({app,authenticate,service});
 const response=()=>({statusCode:200,headers:{},status(s){this.statusCode=s;return this;},set(k,v){this.headers[k]=v;return this;},json(body){this.body=body;return this;}});
 return {routes,authenticate,response};
}
test('all five voice routes require supplied authentication',()=>{
 const f=fixture({});assert.equal(f.routes.length,5);for(const r of f.routes)assert.equal(r.args[1],f.authenticate);
 assert.throws(()=>registerCourtVoiceRoutes({app:{},service:{}}));
});
test('speaker grant receives authenticated principal and strict court; token not cached',async()=>{
 const calls=[];const f=fixture({acquire:async(...args)=>{calls.push(args);return {token:'grant'};}});const handler=f.routes.find(r=>r.method==='post').args[2];
 let res=f.response();await handler({params:{sedeId:'1junk',cancha:'2'},user:{id:'u'}},res);assert.equal(res.statusCode,400);assert.equal(calls.length,0);
 res=f.response();await handler({params:{sedeId:'1',cancha:'2'}},res);assert.equal(res.statusCode,401);
 const user={id:'u'};res=f.response();await handler({params:{sedeId:'1',cancha:'2'},user},res);assert.deepEqual(calls,[[user,1,2]]);assert.equal(res.headers['Cache-Control'],'no-store');
});
test('storage failures do not expose database details or grant a speaker',async()=>{
 const f=fixture({acquire:async()=>{throw new Error('secret DB connection details');}});const res=f.response();
 await f.routes.find(r=>r.method==='post').args[2]({params:{sedeId:'1',cancha:'1'},user:{id:'u'}},res);
 assert.equal(res.statusCode,503);assert.deepEqual(res.body,{error:'Voz no disponible'});
});
test('renew and release preserve the authenticated owner and body fence',async()=>{
 const calls=[];const f=fixture({renew:async(...args)=>{calls.push(['renew',...args]);return {ok:true};},release:async(...args)=>{calls.push(['release',...args]);return true;}});
 const user={id:'tv:session',role:'tv_speaker'};
 for(const method of ['patch','delete']){
  const res=f.response();await f.routes.find(r=>r.method===method).args[2]({params:{sedeId:'1',cancha:'2'},user,body:{token:'lease',fence:7}},res);
  assert.equal(res.statusCode,200);
 }
 assert.deepEqual(calls,[['renew',user,1,2,'lease',7],['release',user,1,2,'lease',7]]);
});
