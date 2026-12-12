import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoiceSpeakerLease } from './courtVoiceSpeakerLease.js';

const TV = { id: 'tv:session-1', role: 'tv_speaker' };
const valid = { principal: TV, sedeId: 7, cancha: 2, token: '11111111-1111-4111-8111-111111111111', fence: 3 };

function poolWith(rows) {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params }); return { rows }; } };
}

test('asserts exact current TV lease by court, token, fence and principal with read-only SQL', async () => {
  const pool = poolWith([{ ok: 1 }]);
  const lease = createCourtVoiceSpeakerLease({ pool });
  assert.equal(await lease.assertSpeakerLease(valid), true);
  assert.equal(pool.calls.length, 1);
  assert.match(pool.calls[0].sql, /court_voice_lease/);
  assert.match(pool.calls[0].sql, /expires_at > clock_timestamp\(\)/);
  assert.doesNotMatch(pool.calls[0].sql, /\b(insert|update|delete|alter|create)\b/i);
  assert.deepEqual(pool.calls[0].params, [7, 2, valid.token, 3, 'tv:session-1']);
});

test('rejects expired/replaced lease and non-TV principal before returning true', async () => {
  const lease = createCourtVoiceSpeakerLease({ pool: poolWith([]) });
  await assert.rejects(lease.assertSpeakerLease(valid), e => e.status === 409 && e.code === 'COURT_VOICE_LEASE_EXPIRED');
  await assert.rejects(lease.assertSpeakerLease({ ...valid, principal: { id: 'admin', role: 'admin_club' } }), e => e.status === 403);
  await assert.rejects(lease.assertSpeakerLease({ ...valid, token: 'not-a-uuid' }), e => e.status === 403);
  await assert.rejects(lease.assertSpeakerLease({ ...valid, fence: 0 }), e => e.status === 403);
});

test('read failure is a bounded 503, not a lease grant', async () => {
  const lease = createCourtVoiceSpeakerLease({ pool: { async query() { throw new Error('db unavailable'); } } });
  await assert.rejects(lease.assertSpeakerLease(valid), e => e.status === 503 && e.code === 'COURT_VOICE_LEASE_UNAVAILABLE');
});
