import test from 'node:test';
import assert from 'node:assert/strict';
import {mountQaTeamJoinRoutes} from './qaTeamJoin.js';
import {QA_SERVICE,QA_URL,QA_PROJECT} from '../lib/sedeQaRuntimeGuard.js';

const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env={RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,RENDER_GIT_COMMIT:'a'.repeat(40)};
const reqId='ffffffff-ffff-4fff-8fff-ffffffffffff';
function fixture({auth={user:{id:'server-actor',email:'server@example.invalid'}},store,assertTournamentVisible=async()=>{}}={}){
 const calls=[];const api=store||{
  requestJoin:async p=>{calls.push(p);return{ok:true,request_id:p.body.request_id}},
  readOwn:async p=>{calls.push(p);return{ok:true,solicitud:null}},
  notifyTeamComplete:async p=>{calls.push(p);return{ok:true,notified:1}},
 };
 const routes={};const app={get(path,fn){routes['get '+path]=fn},post(path,fn){routes['post '+path]=fn}};
 mountQaTeamJoinRoutes(app,{pool:{},runtime,env,getAuthenticatedUser:async()=>auth,assertTournamentVisible,store:api});
 async function run(route,params={id:'10',equipoId:'55'},body={}){const res={statusCode:200,set(){},status(n){this.statusCode=n;return this},json(b){this.body=b;return this}};await routes[route]({params,body},res);return res}
 return {calls,run};
}
test('team join routes require auth, bind actor from session and reject body identity',async()=>{
 const f=fixture({auth:{}});assert.equal((await f.run('post /api/torneos/notificar-equipo-completo',{}, {equipo_id:55,torneo_id:10})).statusCode,401);assert.equal(f.calls.length,0);
 const g=fixture();assert.equal((await g.run('post /api/torneos/:id/equipos/:equipoId/solicitudes',{id:'10',equipoId:'55'},{request_id:reqId,actor_id:'spoof'})).statusCode,400);assert.equal(g.calls.length,0);
 const r=await g.run('post /api/torneos/:id/equipos/:equipoId/solicitudes',{id:'10',equipoId:'55'},{request_id:reqId});assert.equal(r.statusCode,200);assert.deepEqual(g.calls[0],{actorId:'server-actor',actorEmail:'server@example.invalid',torneoId:10,equipoId:55,body:{request_id:reqId}});
});
test('read and complete-team routes use session actor and canonical IDs; body overflows reject',async()=>{
 const f=fixture();await f.run('get /api/torneos/:id/equipos/:equipoId/solicitudes');assert.deepEqual(f.calls[0],{actorId:'server-actor',actorEmail:'server@example.invalid',torneoId:10,equipoId:55});
 const g=fixture();await g.run('post /api/torneos/notificar-equipo-completo',{}, {equipo_id:55,torneo_id:10});assert.deepEqual(g.calls[0],{actorId:'server-actor',equipoId:55,torneoId:10});
 const h=fixture();assert.equal((await h.run('post /api/torneos/notificar-equipo-completo',{}, {equipo_id:55,torneo_id:10,actor_id:'spoof'})).statusCode,400);assert.equal(h.calls.length,0);
});
test('invalid scope and QA runtime mismatch fail closed',async()=>{
 const f=fixture();assert.equal((await f.run('get /api/torneos/:id/equipos/:equipoId/solicitudes',{id:'0',equipoId:'55'})).statusCode,400);assert.equal(f.calls.length,0);
 const routes={};mountQaTeamJoinRoutes({get(path,fn){routes[path]=fn},post(path,fn){routes[path]=fn}},{pool:{},runtime:{staging:false},env:{},getAuthenticatedUser:async()=>({user:{id:'x'}}),store:{readOwn:async()=>({ok:true})}});assert.deepEqual(Object.keys(routes),[]);
});

test('hidden QA team cannot be read, joined or notified',async()=>{
 const f=fixture({assertTournamentVisible:async()=>{throw Object.assign(new Error('hidden'),{status:404,code:'TOURNAMENT_NOT_FOUND'})}});
 for(const route of ['get /api/torneos/:id/equipos/:equipoId/solicitudes','post /api/torneos/:id/equipos/:equipoId/solicitudes','post /api/torneos/notificar-equipo-completo']){
  const body=route.endsWith('completo')?{equipo_id:55,torneo_id:10}:{request_id:reqId};
  assert.equal((await f.run(route,{id:'10',equipoId:'55'},body)).statusCode,404);
 }
 assert.equal(f.calls.length,0);
});
