import test from 'node:test';
import assert from 'node:assert/strict';
import {mountPlayerLightningPlaceQaRoutes} from './playerLightningPlaceQa.js';
import {QA_SERVICE,QA_URL,QA_PROJECT} from '../lib/sedeQaRuntimeGuard.js';

const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env={RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,RENDER_GIT_COMMIT:'a'.repeat(40)};
const reqId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function fixture({auth={user:{id:'server-actor'}},store,assertTournamentVisible=async()=>{}}={}){
 const handlers={},calls=[];const api=store||{
  read:async p=>{calls.push(p);return{ok:true,can_reserve:true}},
  reserve:async p=>{calls.push(p);return{ok:true,action:'reservar'}},
  release:async p=>{calls.push(p);return{ok:true,action:'liberar'}},
 };
 mountPlayerLightningPlaceQaRoutes({get:(path,fn)=>handlers.get?.(path,fn),post:(path,fn)=>handlers.post?.(path,fn)},{pool:{},runtime,env,getAuthenticatedUser:async()=>auth,assertTournamentVisible,store:api});
 // Use a tiny app-shaped recorder because the production mount only calls app.get/post.
 function appRoute(){const routes={};const app={get(path,fn){routes['get '+path]=fn},post(path,fn){routes['post '+path]=fn}};mountPlayerLightningPlaceQaRoutes(app,{pool:{},runtime,env,getAuthenticatedUser:async()=>auth,assertTournamentVisible,store:api});return routes}
 const routes=appRoute();
 async function run(route,params={id:'10'},body={}){const res={statusCode:200,set(){},status(n){this.statusCode=n;return this},json(b){this.body=b;return this}};await routes[route]({params,body},res);return res}
 return {calls,run};
}
test('player place routes require auth and never accept actor/action overflow fields',async()=>{
 const f=fixture({auth:{}});assert.equal((await f.run('get /api/torneos/:id/relampago-qa/plaza')).statusCode,401);assert.equal(f.calls.length,0);
 const g=fixture();assert.equal((await g.run('post /api/torneos/:id/relampago-qa/plaza/reservar',{}, {request_id:reqId,actor_id:'spoof'})).statusCode,400);assert.equal(g.calls.length,0);
});
test('route binds the authenticated actor and canonical tournament id to reserve/release',async()=>{
 const f=fixture();const r=await f.run('post /api/torneos/:id/relampago-qa/plaza/reservar',{id:'10'},{request_id:reqId});
 assert.equal(r.statusCode,200);assert.equal(r.body.action,'reservar');assert.deepEqual(f.calls[0],{actorId:'server-actor',torneoId:10,body:{request_id:reqId}});
 const g=fixture();await g.run('post /api/torneos/:id/relampago-qa/plaza/liberar',{id:'10'},{request_id:reqId});assert.deepEqual(g.calls[0],{actorId:'server-actor',torneoId:10,body:{request_id:reqId}});
});
test('invalid tournament id never calls the store; QA runtime mismatch fails closed at mount',async()=>{
 const f=fixture();assert.equal((await f.run('get /api/torneos/:id/relampago-qa/plaza',{id:'0'})).statusCode,400);assert.equal(f.calls.length,0);
 const routes={};mountPlayerLightningPlaceQaRoutes({get:()=>{},post:()=>{}},{pool:{},runtime:{staging:false},env:{},getAuthenticatedUser:async()=>({user:{id:'x'}}),store:{read:async()=>({ok:true})}});
 assert.equal(Object.keys(routes).length,0);
});

test('hidden tournament never reaches any player place store method',async()=>{
 const f=fixture({assertTournamentVisible:async()=>{throw Object.assign(new Error('hidden'),{status:404,code:'TOURNAMENT_NOT_FOUND'})}});
 for(const route of ['get /api/torneos/:id/relampago-qa/plaza','post /api/torneos/:id/relampago-qa/plaza/reservar','post /api/torneos/:id/relampago-qa/plaza/liberar']){
  assert.equal((await f.run(route,{id:'10'},{request_id:reqId})).statusCode,404);
 }
 assert.equal(f.calls.length,0);
});
