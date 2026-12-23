import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapPortResponse, portResponseMiddleware, PORT_CONTRACT } from '../lib/playerSedePortDto.js';

test('production applies one common marker at top and nested DTO envelopes and removes qa_only everywhere', () => {
  const body={qa_only:true,ok:true,alta:{qa_only:true,id:1},result:{contract:'torneos-player-v1',environment:'production',id:2},plain:{id:3}};
  const out=wrapPortResponse('production',body);
  assert.deepEqual(out,{ok:true,alta:{id:1,contract:PORT_CONTRACT,environment:'production'},result:{id:2,contract:PORT_CONTRACT,environment:'production'},plain:{id:3},contract:PORT_CONTRACT,environment:'production'});
  assert.equal(JSON.stringify(out).includes('qa_only'),false);
  assert.equal(JSON.stringify(out).includes('torneos-player-v1'),false);
});
test('production passes arrays through recursively without inventing a marker on plain objects', () => {
  const arr=[{qa_only:true,id:1},{id:2}];
  assert.deepEqual(wrapPortResponse('production',arr),[{id:1,contract:PORT_CONTRACT,environment:'production'},{id:2}]);
  assert.equal(wrapPortResponse('production',null),null);
  assert.equal(wrapPortResponse('production','x'),'x');
});
test('QA preserves qa_only top and nested; legacy is unchanged', () => {
  const qa={qa_only:true,alta:{qa_only:true,id:1},id:2};
  const out=wrapPortResponse('qa',qa);
  assert.deepEqual(out,{qa_only:true,alta:{qa_only:true,id:1},id:2});
  const legacy={qa_only:true,id:1}; assert.equal(wrapPortResponse('legacy',legacy),legacy);
  const mw=portResponseMiddleware('legacy');let next=0;mw({}, {}, ()=>{next++;});assert.equal(next,1);
});
test('middleware wraps res.json only for production/qa', () => {
  const mw=portResponseMiddleware('production');let sent; const res={json(body){sent=body;return this;}};mw({},res,()=>{});
  res.json({qa_only:true,id:1});
  assert.deepEqual(sent,{id:1,contract:PORT_CONTRACT,environment:'production'});
});
