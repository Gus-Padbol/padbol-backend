import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoiceAuthorization } from './courtVoiceAuthorization.js';

test('paired TV cannot configure, pair or move to another court', async () => {
  let adminCalls = 0; const authorize = createCourtVoiceAuthorization({ authorizeAdmin: async () => { adminCalls++; return true; } });
  const tv = { id: 'tv:session', role: 'tv_speaker', sedeId: 1, cancha: 2 };
  for (const action of ['read', 'speaker']) assert.equal(await authorize(tv, { sedeId: 1, cancha: 2, action }), true);
  for (const action of ['configure', 'pair']) assert.equal(await authorize(tv, { sedeId: 1, cancha: 2, action }), false);
  assert.equal(await authorize(tv, { sedeId: 1, cancha: 3, action: 'speaker' }), false);
  assert.equal(adminCalls, 0);
});
test('admin panel is never a speaker and still requires a current venue check', async () => {
  const calls = []; const authorize = createCourtVoiceAuthorization({ authorizeAdmin: async (p, scope) => { calls.push([p, scope]); return scope.sedeId === 1; } });
  const admin = { id: 'jwt-id', role: 'admin_club' };
  assert.equal(await authorize(admin, { sedeId: 1, cancha: 2, action: 'speaker' }), false);
  assert.equal(calls.length, 0);
  assert.equal(await authorize(admin, { sedeId: 1, cancha: 2, action: 'configure' }), true);
  assert.equal(await authorize(admin, { sedeId: 3, cancha: 2, action: 'configure' }), false);
  assert.equal(await authorize({ ...admin, role: 'player' }, { sedeId: 1, cancha: 2, action: 'configure' }), false);
  assert.throws(() => createCourtVoiceAuthorization({}));
});
