import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoiceRateLimit } from './courtVoiceRateLimit.js';

const issue={action:'issue',principalId:'verified-user',sedeId:1,cancha:2};
test('requires explicit pool and bounded configuration',()=>{
  assert.throws(()=>createCourtVoiceRateLimit(),TypeError);
  for(const config of [{windowSeconds:0},{windowSeconds:3601},{issueLimit:101},{exchangeLimit:1001},{issueLimit:1.5}]) assert.throws(()=>createCourtVoiceRateLimit({pool:{query(){}},...config}),TypeError);
});
test('one atomic DB-clock upsert stores hashed keys only and uses explicit default thresholds',async()=>{
  const calls=[];const limit=createCourtVoiceRateLimit({pool:{query:async(...args)=>{calls.push(args);return {rows:[{allowed:true}]};}}});
  assert.equal(await limit(issue),true);assert.equal(await limit({action:'exchange',clientId:'192.0.2.10'}),true);
  assert.equal(calls.length,2);
  for(const [sql,values] of calls){assert.match(sql,/ON CONFLICT \(rate_key\) DO UPDATE/);assert.match(sql,/clock_timestamp\(\)/);assert.match(sql,/RETURNING attempts <= \$3 AS allowed/);assert.doesNotMatch(sql,/CREATE|raw|192\.0\.2|verified-user/);assert.match(values[0],/^[a-f0-9]{64}$/);assert.equal(values[1],60);}
  assert.equal(calls[0][1][2],5);assert.equal(calls[1][1][2],30);assert.notEqual(calls[0][1][0],calls[1][1][0]);
});
test('hash is stable per scope and separated across action/principal/court/client',async()=>{
  const keys=[];const limit=createCourtVoiceRateLimit({pool:{query:async(_,params)=>{keys.push(params[0]);return {rows:[{allowed:true}]};}}});
  for(const input of [issue,issue,{...issue,cancha:3},{...issue,principalId:'other'},
    {action:'exchange',clientId:'verified-user'},{action:'exchange',clientId:'other'}]) await limit(input);
  assert.equal(keys[0],keys[1]);assert.equal(new Set(keys).size,5);
});
test('parallel attempts each execute exactly one statement with database decision returned strictly',async()=>{
  let calls=0;const limit=createCourtVoiceRateLimit({pool:{query:async()=>{calls++;return {rows:[{allowed:calls%2===0}]};}}});
  const decisions=await Promise.all(Array.from({length:20},()=>limit(issue)));
  assert.equal(calls,20);assert.equal(decisions.filter(Boolean).length,10);
  // SQL contention itself is verified by the separate real PostgreSQL runner.
});
test('invalid input does not touch DB; DB errors and malformed responses fail closed',async()=>{
  let calls=0;const limit=createCourtVoiceRateLimit({pool:{query:async()=>{calls++;throw Error('private IP and SQL');}}});
  for(const input of [undefined,{},null,{action:'issue',principalId:'spoof'}, {...issue,sedeId:0},
    {...issue,principalId:'bad\n'},{action:'exchange',clientId:''},{action:'exchange',clientId:'x'.repeat(201)}]) {
    assert.equal(await limit(input),false);
  }
  assert.equal(calls,0);assert.equal(await limit(issue),false);assert.equal(calls,1);
  for(const result of [undefined,{}, {rows:[]},{rows:[{allowed:'true'}]},{rows:[{allowed:true},{allowed:true}]}]) {
    assert.equal(await createCourtVoiceRateLimit({pool:{query:async()=>result}})(issue),false);
  }
});
