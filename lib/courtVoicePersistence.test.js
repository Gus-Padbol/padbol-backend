import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoiceControlService, createCourtVoiceRepository } from './courtVoicePersistence.js';
const config = {activo:true,idioma:'es-AR',voz:'tomas',tanteo:true,avisos:true};
test('authorization fails closed for every operation before repository access',async()=>{
  let touched=0;const repository=new Proxy({}, {get(){return ()=>{touched++;};}});
  const service=createCourtVoiceControlService({repository,authorize:async()=>false});
  for(const call of [()=>service.getConfig('u',1,1),()=>service.saveConfig('u',1,1,config,0),()=>service.acquire('u',1,1),()=>service.renew('u',1,1,'x'),()=>service.release('u',1,1,'x')]) await assert.rejects(call,{status:403});
  assert.equal(touched,0);
});
test('scope and operation are passed to authorization; failures propagate',async()=>{
  const scopes=[];const service=createCourtVoiceControlService({repository:{getConfig:async()=>config},authorize:async(p,s)=>{scopes.push([p,s]);return true;}});
  assert.equal(await service.getConfig('u',2,3),config);assert.deepEqual(scopes,[['u',{sedeId:2,cancha:3,action:'read'}]]);
  await assert.rejects(()=>service.acquire('u',-1,1),{status:400});
});
test('busy acquisition and expired renewal fail; bounded TTL passed to repository',async()=>{
  const calls=[];const service=createCourtVoiceControlService({repository:{acquire:async(...a)=>{calls.push(a);return null;},renew:async()=>null},authorize:async()=>true});
  await assert.rejects(()=>service.acquire({id:'u',role:'admin_sede'},1,2),{status:409});assert.deepEqual(calls,[[1,2,15,'u',null]]);
  await assert.rejects(()=>service.renew({id:'u',role:'admin_sede'},1,2,'12345678-1234-1234-1234-123456789abc',1),{status:409});
  assert.throws(()=>createCourtVoiceControlService({repository:{},authorize:()=>true,ttlSeconds:300}));
});
test('invalid config never reaches persistence; stale revision produces conflict',async()=>{
  let calls=0;const repo=createCourtVoiceRepository({query:async()=>{calls++;return {rows:[]};}});
  await assert.rejects(()=>repo.saveConfig(1,1,{...config,activo:'true'},0),{status:400});assert.equal(calls,0);
  await assert.rejects(()=>repo.saveConfig(1,1,config,7),{status:409});assert.equal(calls,1);
});
test('SQL lease operations fence tokens and use database expiration',async()=>{
  const calls=[];const repo=createCourtVoiceRepository({query:async(sql,args)=>{calls.push([sql,args]);return {rows:[{token:'result'}],rowCount:1};}});
  await repo.acquire(1,2,15,'owner');await repo.renew(1,2,'old-token',15,'owner',7);await repo.release(1,2,'old-token','owner',7);
  assert.match(calls[0][0],/ON CONFLICT/);assert.match(calls[0][0],/expires_at<=clock_timestamp/);
  assert.match(calls[1][0],/token=\$3 AND expires_at>clock_timestamp/);assert.equal(calls[1][1][2],'old-token');assert.match(calls[2][0],/token=\$3/);
});

test('lease owner and fence are required before storage and release conflicts are explicit',async()=>{
  const calls=[]; const repository={acquire:async(...args)=>{calls.push(args);return {token:'t'};},renew:async(...args)=>{calls.push(args);return null;},release:async(...args)=>{calls.push(args);return false;}};
  const service=createCourtVoiceControlService({repository,authorize:async()=>true});
  await assert.rejects(()=>service.acquire({},1,2),{status:403});assert.equal(calls.length,0);
  const token='12345678-1234-1234-1234-123456789abc';
  await assert.rejects(()=>service.renew({id:'owner',role:'admin_sede'},1,2,token),{status:400});assert.equal(calls.length,0);
  await assert.rejects(()=>service.release({id:'owner'},1,2,token,7),{status:409});
  assert.deepEqual(calls[0],[1,2,token,'owner',7]);
});
test('repository rejects unbounded TTL and keeps fence across release/reacquisition',async()=>{
  const calls=[];const repo=createCourtVoiceRepository({query:async(sql,args)=>{calls.push([sql,args]);return {rows:[],rowCount:0};}});
  await assert.rejects(()=>repo.acquire(1,2,300,'owner'),{status:400});assert.equal(calls.length,0);
  await repo.acquire(1,2,15,'owner');await repo.renew(1,2,'token',15,'owner',2);await repo.release(1,2,'token','owner',2);
  assert.match(calls[0][0],/fence=court_voice_lease.fence\+1/);
  assert.match(calls[1][0],/principal_id=\$5 AND fence=\$6/);assert.match(calls[1][0],/LEAST/);
  assert.match(calls[2][0],/UPDATE court_voice_lease/);assert.match(calls[2][0],/principal_id=\$4 AND fence=\$5/);
  assert.doesNotMatch(calls[2][0],/DELETE/);
});

test('successful grants match client contract and do not trust a caller-supplied owner',async()=>{
 const now=Date.parse('2026-12-09T12:00:00Z');
 const row={token:'lease-token',principal_id:'tv-user',fence:'8',server_time:new Date(now),expires_at:new Date(now+15000),issued_at:new Date(now),max_expires_at:new Date(now+900000)};
 const repository={acquire:async()=>row,renew:async()=>row};const service=createCourtVoiceControlService({repository,authorize:async()=>true});
 const p={id:'tv-user',role:'admin_sede'};const result=await service.acquire(p,1,2);
 assert.deepEqual(result.lease,{token:'lease-token',principalId:'tv-user',principalRole:'admin_sede',fence:8,sedeId:1,cancha:2,serverTime:new Date(now).toISOString(),expiresAt:new Date(now+15000).toISOString(),issuedAt:new Date(now).toISOString(),maxExpiresAt:new Date(now+900000).toISOString(),renewAfterSeconds:6});
 await assert.rejects(()=>service.acquire({id:'other',role:'admin_sede'},1,2),{status:409});
 await assert.rejects(()=>service.acquire({id:'tv-user',role:'player'},1,2),{status:403});
});

test('TV grants require authenticated session expiry and constrain the database lease deadline',async()=>{
 let args;const service=createCourtVoiceControlService({repository:{acquire:async(...a)=>{args=a;return null;}},authorize:async()=>true});
 await assert.rejects(()=>service.acquire({id:'tv',role:'tv_speaker'},1,2),{status:403});assert.equal(args,undefined);
 const expiry='2026-12-09T23:00:00.000Z';await assert.rejects(()=>service.acquire({id:'tv',role:'tv_speaker',sessionExpiresAt:expiry},1,2),{status:409});
 assert.deepEqual(args,[1,2,15,'tv',expiry]);
 const calls=[];const repo=createCourtVoiceRepository({query:async(sql,a)=>{calls.push([sql,a]);return {rows:[]};}});
 await repo.acquire(1,2,15,'tv',expiry);assert.equal(calls[0][1][5],expiry);
 assert.match(calls[0][0],/LEAST/);assert.match(calls[0][0],/interval '4 seconds'/);
});
