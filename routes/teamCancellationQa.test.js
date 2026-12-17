import test from 'node:test';
import assert from 'node:assert/strict';
import {mountTeamCancellationQaRoutes} from './teamCancellationQa.js';
import {QA_PROJECT,QA_SERVICE,QA_URL} from '../lib/sedeQaRuntimeGuard.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const requestId = 'dddddddd-dddd-4ddd-8ddd-000000000001';
const runtime = {staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env = {RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,RENDER_GIT_COMMIT:'a'.repeat(40)};

function setup({auth={user:{id:A,email:'a@example.invalid'}}, store={}}={}) {
  const routes={}; const calls=[];
  const app={get:(p,f)=>routes['GET '+p]=f, post:(p,f)=>routes['POST '+p]=f};
  const fakeStore={read:async args=>{calls.push({method:'read',args});return {ok:true,equipo:{cancelado:false}};},cancel:async args=>{calls.push({method:'cancel',args});return {ok:true,cancelado:true};},...store};
  mountTeamCancellationQaRoutes(app,{pool:{},runtime,env,assertTournamentVisible:async()=>{},getAuthenticatedUser:async()=>auth,store:fakeStore});
  return {routes,calls};
}
function res(){return {statusCode:200,body:null,status(s){this.statusCode=s;return this;},json(b){this.body=b;return this;}};}

test('production runtime does not register the QA cancellation writer', () => {
  const routes={}; const app={get:(p)=>routes[p]=1,post:(p)=>routes[p]=1};
  const mounted=mountTeamCancellationQaRoutes(app,{pool:{},runtime:{staging:false,mode:'production'},env:{},assertTournamentVisible:async()=>{},getAuthenticatedUser:async()=>({user:{id:A}}),store:{}});
  assert.equal(mounted,false);
  assert.deepEqual(routes,{});
});

test('QA route uses auth/path, validates body and preserves the route/store split', async () => {
  const f=setup();
  const read=res();
  await f.routes['GET /api/torneos/:id/mi-equipo/cancelacion']({params:{id:'10'}},read);
  assert.equal(read.statusCode,200);
  assert.equal(read.body.ok,true);
  assert.equal(f.calls[0].args.actorId,A);
  assert.equal(f.calls[0].args.torneoId,10);

  const injected=res();
  await f.routes['POST /api/torneos/:id/mi-equipo/cancelar']({params:{id:'10'},body:{request_id:requestId,expected_equipo_id:20,expected_version:'1',motivo:'QA',actor_id:C}},injected);
  assert.equal(injected.statusCode,400);
  assert.equal(injected.body.code,'TEAM_CANCEL_REQUEST_INVALID');

  const ok=res();
  await f.routes['POST /api/torneos/:id/mi-equipo/cancelar']({params:{id:'10'},body:{request_id:requestId,expected_equipo_id:20,expected_version:'1',motivo:'QA cancelación'}},ok);
  assert.equal(ok.statusCode,200);
  assert.equal(f.calls.at(-1).args.actorId,A);
  assert.deepEqual(f.calls.at(-1).args.body,{request_id:requestId,expected_equipo_id:20,expected_version:'1',motivo:'QA cancelación'});
});

test('QA route fails closed before auth on a non-attested runtime and maps missing auth', async () => {
  const f=setup({auth:{user:null,status:401}});
  const res1=res();
  await f.routes['GET /api/torneos/:id/mi-equipo/cancelacion']({params:{id:'10'}},res1);
  assert.equal(res1.statusCode,401);
  assert.equal(res1.body.code,'AUTH_REQUIRED');

  const routes={}; const app={get:(p,f)=>routes['GET '+p]=f,post:(p,f)=>routes['POST '+p]=f};
  mountTeamCancellationQaRoutes(app,{pool:{},runtime,env:{...env,RENDER_GIT_COMMIT:''},assertTournamentVisible:async()=>{},getAuthenticatedUser:async()=>({user:{id:A}}),store:{}});
  const res2=res();
  await routes['GET /api/torneos/:id/mi-equipo/cancelacion']({params:{id:'10'}},res2);
  assert.equal(res2.statusCode,503);
  assert.equal(res2.body.code,'QA_RUNTIME_UNAVAILABLE');
});
