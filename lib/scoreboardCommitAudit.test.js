import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitScoreboardMutation } from '../src/scoreboard/casualPolicyHydration.js';

test('commitScoreboardMutation selects audited RPC and threads p_audit_context (start)', async () => {
  const calls = [];
  const db = { rpc: async (name, input) => { calls.push({ name, input }); return { data: {}, error: null }; } };
  const row = { id: '00000000-0000-4000-8000-000000000001', estado: 'en_curso' };
  await commitScoreboardMutation(db, row, {
    p_id: row.id, p_expected_updated_at: null, p_next: row, p_kind: 'update',
    p_audit_context: { actor_id: '11111111-1111-4111-8111-111111111111', actor_name: 'Admin Club', accion: 'scoreboard:clock:start' },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'scoreboard_commit_mutation_audited');
  assert.equal(calls[0].input.p_audit_context.accion, 'scoreboard:clock:start');
  assert.equal(calls[0].input.p_audit_context.actor_name, 'Admin Club');
  assert.equal(calls[0].input.p_kind, 'update');
});

test('commitScoreboardMutation without audit context keeps original RPC and no p_audit_context', async () => {
  const calls = [];
  const db = { rpc: async (name, input) => { calls.push({ name, input }); return { data: {}, error: null }; } };
  const row = { id: '00000000-0000-4000-8000-000000000001' };
  await commitScoreboardMutation(db, row, { p_id: row.id, p_expected_updated_at: null, p_next: row, p_kind: 'update' });
  assert.equal(calls[0].name, 'scoreboard_commit_mutation');
  assert.ok(!('p_audit_context' in calls[0].input));
});

for(const [code,status] of [['PGRST202',503],['42883',503],['42P01',503],['42501',403],['22023',400],['P0002',404],['40001',409]])test(`audited RPC ${code} fails with truthful ${status}`,async()=>{
 const db={rpc:async()=>({data:null,error:{code}})};const row={id:'00000000-0000-4000-8000-000000000001'};
 const result=await commitScoreboardMutation(db,row,{p_next:row,p_audit_context:{actor_id:'11111111-1111-4111-8111-111111111111',accion:'scoreboard:clock:start'}});
 assert.equal(result.error.status,status);
});
