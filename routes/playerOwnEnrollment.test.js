import {QA_SERVICE,QA_URL,QA_PROJECT} from '../lib/sedeQaRuntimeGuard.js';
const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env={RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,RENDER_GIT_COMMIT:'a'.repeat(40)};
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mountPlayerOwnEnrollmentRoutes} from './playerOwnEnrollment.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const requestId = 'dddddddd-dddd-4ddd-8ddd-000000000001';

async function setup(store = {}, assertTournamentVisible = async()=>{}, assertQaTournamentWritable = async()=>{}) {
  const calls = [];
  const fakeStore = {
    read: async args => { calls.push({method: 'read', args}); return {ok: true, inscripcion: {equipo_id: 20}}; },
    withdraw: async args => { calls.push({method: 'withdraw', args}); return {ok: true, retirado: true}; },
    ...store,
  };
  const app = express();
  app.use(express.json());
  mountPlayerOwnEnrollmentRoutes(app, {runtime,env,assertQaTournamentWritable,assertTournamentVisible,
    store: fakeStore,
    getAuthenticatedUser: async req => req.headers.authorization === 'Bearer actor'
      ? {user: {id: A, email: 'ana@example.invalid'}}
      : {user: null, status: 401},
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {base, calls, close: () => new Promise(resolve => server.close(resolve))};
}

test('own-enrollment routes require auth and take actor/tournament from auth and route only', async () => {
  const f = await setup();
  try {
    const unauth = await fetch(`${f.base}/api/torneos/10/mi-inscripcion`);
    assert.equal(unauth.status, 401);
    assert.equal((await unauth.json()).code, 'AUTH_REQUIRED');

    const read = await fetch(`${f.base}/api/torneos/10/mi-inscripcion`, {headers: {authorization: 'Bearer actor'}});
    assert.equal(read.status, 200);
    assert.equal((await read.json()).ok, true);
    assert.equal(f.calls[0].method, 'read');
    assert.equal(f.calls[0].args.actorId, A);
    assert.equal(f.calls[0].args.torneoId, 10);

    const badId = await fetch(`${f.base}/api/torneos/no-numero/mi-inscripcion`, {headers: {authorization: 'Bearer actor'}});
    assert.equal(badId.status, 400);
    assert.equal((await badId.json()).code, 'OWN_ENROLLMENT_TOURNAMENT_INVALID');

    const post = await fetch(`${f.base}/api/torneos/10/mi-inscripcion/retirar`, {
      method: 'POST',
      headers: {authorization: 'Bearer actor', 'content-type': 'application/json'},
      body: JSON.stringify({request_id: requestId, expected_equipo_id: 20, expected_version: '1:2:3', actor_id: C}),
    });
    assert.equal(post.status, 200);
    assert.equal(f.calls.filter(call => call.method === 'withdraw')[0].args.actorId, A);
    assert.equal(f.calls.filter(call => call.method === 'withdraw')[0].args.actorEmail, 'ana@example.invalid');
    assert.deepEqual(f.calls.filter(call => call.method === 'withdraw')[0].args.body, {
      request_id: requestId, expected_equipo_id: 20, expected_version: '1:2:3', actor_id: C,
    });
  } finally { await f.close(); }
});

test('own-enrollment route maps missing auth on POST and store contract errors without leaking internals', async () => {
  const f = await setup({
    withdraw: async () => { throw Object.assign(new Error('TEAM_CANCEL_UNSUPPORTED'), {status: 409, code: 'TEAM_CANCEL_UNSUPPORTED'}); },
  });
  try {
    const noAuth = await fetch(`${f.base}/api/torneos/10/mi-inscripcion/retirar`, {
      method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({}),
    });
    assert.equal(noAuth.status, 401);
    const rejected = await fetch(`${f.base}/api/torneos/10/mi-inscripcion/retirar`, {
      method: 'POST', headers: {authorization: 'Bearer actor', 'content-type': 'application/json'}, body: JSON.stringify({}),
    });
    assert.equal(rejected.status, 409);
    assert.deepEqual(await rejected.json(), {ok: false, code: 'TEAM_CANCEL_UNSUPPORTED'});
  } finally { await f.close(); }
});

test('own enrollment visibility denies hidden QA tournament before any store access',async()=>{
 const f=await setup({},async()=>{throw Object.assign(new Error('hidden'),{status:404,code:'TOURNAMENT_NOT_FOUND'})});
 try{
  for(const method of ['GET','POST']){
   const suffix=method==='POST'?'/retirar':'';
   const r=await fetch(`${f.base}/api/torneos/10/mi-inscripcion${suffix}`,{method,headers:{authorization:'Bearer actor'}});
   assert.equal(r.status,404);
  }
  assert.equal(f.calls.length,0);
 }finally{await f.close()}
});

test('visible own enrollment read does not permit writes to a non-QA fixture',async()=>{
 const f=await setup({},async()=>{},async()=>{throw Object.assign(new Error('not QA'),{status:404,code:'TOURNAMENT_NOT_FOUND'})});
 try{
  assert.equal((await fetch(`${f.base}/api/torneos/10/mi-inscripcion`,{headers:{authorization:'Bearer actor'}})).status,200);
  assert.equal((await fetch(`${f.base}/api/torneos/10/mi-inscripcion/retirar`,{method:'POST',headers:{authorization:'Bearer actor'}})).status,404);
  assert.equal(f.calls.filter(c=>c.method==='withdraw').length,0);
 }finally{await f.close()}
});
