import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoicePairingService, createCourtVoicePairingRepository, authorizePairedTv } from './courtVoicePairing.js';
import { createCourtVoiceControlService } from './courtVoicePersistence.js';
import { createCourtVoiceAuthorization } from './courtVoiceAuthorization.js';

function fixture(options = {}) {
  const codes = new Map(), sessions = new Map();
  const repository = {
    async issue(value) { codes.set(value.codeHash, value); return { expires_at: 'future', server_time: 'now' }; },
    async consume(value) {
      const code = codes.get(value.codeHash); if (!code) return null; codes.delete(value.codeHash);
      const row = { id: value.sessionId, sede_id: code.sedeId, cancha: code.cancha, display_id: value.displayId, expires_at: '2026-12-09T12:10:00.000Z' };
      sessions.set(value.tokenHash, row); return row;
    },
    async session(tokenHash) { return sessions.get(tokenHash); },
    async revoke({ sedeId, cancha, sessionId }) {
      for (const [key, row] of sessions) if (row.id === sessionId && row.sede_id === sedeId && row.cancha === cancha) { sessions.delete(key); return true; }
      return false;
    },
  };
  return { codes, sessions, service: createCourtVoicePairingService({ repository, authorize: async () => true, rateLimit: async () => true, ...options }) };
}
test('pairing requires authorization and rate limits before storing codes', async () => {
  assert.throws(() => createCourtVoicePairingService({ repository: {}, authorize: () => true }));
  const denied = fixture({ authorize: async () => false });
  await assert.rejects(() => denied.service.issue({ id: 'u' }, 1, 2), { status: 403 });
  assert.equal(denied.codes.size, 0);
  const limited = fixture({ rateLimit: async () => false });
  await assert.rejects(() => limited.service.issue({ id: 'u' }, 1, 2), { status: 429 });
  await assert.rejects(() => limited.service.exchange({ pairingCode: 'invalid', displayId: 'tv' }, 'trusted'), { status: 429 });
});
test('code consumed once under concurrent exchange; raw credentials are not stored', async () => {
  const f = fixture(); const code = await f.service.issue({ id: 'admin' }, 1, 2);
  assert.equal(f.codes.has(code.pairingCode), false);
  const results = await Promise.allSettled([1, 2].map(() => f.service.exchange({ pairingCode: code.pairingCode, displayId: 'tv' }, 'client')));
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  const token = results.find(x => x.status === 'fulfilled').value;
  assert.equal(f.sessions.has(token.tvToken), false); assert.deepEqual(token.scopes, ['read', 'speaker']);
  const principal = await f.service.authenticate(token.tvToken);
  assert.equal(authorizePairedTv(principal, { sedeId: 1, cancha: 2, action: 'speaker' }), true);
  assert.equal(authorizePairedTv(principal, { sedeId: 1, cancha: 2, action: 'configure' }), false);
  assert.equal(authorizePairedTv(principal, { sedeId: 1, cancha: 3, action: 'speaker' }), false);
});
test('revocation preserves scope and invalidates authentication', async () => {
  const f = fixture(); const code = await f.service.issue({ id: 'admin' }, 1, 2);
  const token = await f.service.exchange({ pairingCode: code.pairingCode, displayId: 'tv' }, 'client');
  const principal = await f.service.authenticate(token.tvToken);
  assert.deepEqual(await f.service.revoke({ id: 'admin' }, 2, 2, principal.sessionId), { revoked: false });
  assert.deepEqual(await f.service.revoke({ id: 'admin' }, 1, 2, principal.sessionId), { revoked: true });
  await assert.rejects(() => f.service.authenticate(token.tvToken), { status: 401 });
});
test('SQL uses atomic consumption, DB expiry and token-hash/session revocation fencing', async () => {
  const calls = []; const repo = createCourtVoicePairingRepository({ query: async (sql, args) => { calls.push([sql, args]); return { rows: [] }; } });
  await repo.consume({ codeHash: 'hash', tokenHash: 'token-hash', sessionId: 'uuid', displayId: 'tv', ttlSeconds: 60 });
  await repo.session('token-hash'); await repo.revoke({ sedeId: 1, cancha: 2, sessionId: 'uuid' });
  assert.match(calls[0][0], /consumed_at IS NULL AND expires_at>clock_timestamp/);
  assert.match(calls[0][0], /FROM consumed/); assert.match(calls[1][0], /revoked_at IS NULL/);
  assert.match(calls[2][0], /fence=fence\+1/); assert.match(calls[2][0], /principal_id IN/);
});
test('authenticated TV principal carries its session deadline into the voice service',async()=>{
  const f=fixture();const code=await f.service.issue({id:'admin'},1,2);
  const token=await f.service.exchange({pairingCode:code.pairingCode,displayId:'tv'},'trusted');
  const principal=await f.service.authenticate(token.tvToken);let call;
  const service=createCourtVoiceControlService({
    authorize:createCourtVoiceAuthorization({authorizeAdmin:async()=>false}),
    repository:{acquire:async(...args)=>{call=args;return {token:'lease',fence:1,principal_id:principal.id,server_time:'2026-12-09T12:00:00.000Z',issued_at:'2026-12-09T12:00:00.000Z',expires_at:'2026-12-09T12:00:15.000Z',max_expires_at:principal.sessionExpiresAt};}},
  });
  const grant=await service.acquire(principal,1,2);
  assert.equal(call[4],principal.sessionExpiresAt);assert.equal(grant.lease.principalId,principal.id);
  await assert.rejects(()=>service.acquire(principal,1,3),{status:403});
  await assert.rejects(()=>service.saveConfig(principal,1,2,{},0),{status:403});
});
