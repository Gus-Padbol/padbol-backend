import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCourtVoicePairingRoutes, createPairedTvAuthentication } from '../routes/courtVoicePairing.js';
const response = () => ({ statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
function fixture(service) {
  const routes = []; const auth = () => {};
  const app = { post: (...args) => routes.push(args), delete: (...args) => routes.push(args) };
  registerCourtVoicePairingRoutes({ app, authenticateAdmin: auth, service, trustedClientId: () => 'trusted-client' });
  return { routes, auth };
}
test('admin routes require supplied auth; exchange uses only trusted host client identity', async () => {
  const calls = []; const f = fixture({ exchange: async (...a) => { calls.push(a); return { tvToken: 'secret' }; } });
  assert.equal(f.routes[0][1], f.auth); assert.equal(f.routes[2][1], f.auth);
  const req = { body: { pairingCode: 'code', displayId: 'tv', clientId: 'spoofed' } }; const res = response();
  await f.routes[1][1](req, res);
  assert.deepEqual(calls, [[{ pairingCode: 'code', displayId: 'tv' }, 'trusted-client']]);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});
test('pairing failures preserve bounded HTTP status without exposing tokens or database errors', async () => {
  for (const status of [409, 429, undefined]) {
    const f = fixture({ exchange: async () => { throw Object.assign(new Error('secret database token'), { status }); } });
    const res = response(); await f.routes[1][1]({ body: {} }, res);
    assert.equal(res.statusCode, status || 503); assert.doesNotMatch(JSON.stringify(res.body), /secret|database|token/);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  }
});
test('TV middleware requires a valid session and forwards server principal only', async () => {
  let calls = 0; let next = 0; const principal = { id: 'tv:session', role: 'tv_speaker' };
  const middleware = createPairedTvAuthentication({ authenticate: async () => { calls++; return principal; } });
  await middleware({ headers: {} }, response(), () => next++); assert.equal(calls, 0);
  const req = { headers: { authorization: 'Bearer abcdefghijklmnop' } }; await middleware(req, response(), () => next++);
  assert.equal(next, 1); assert.equal(req.user, principal);
  const revoked = createPairedTvAuthentication({ authenticate: async () => { throw Object.assign(new Error('revoked'), { status: 401 }); } });
  const res = response(); await revoked(req, res, () => next++); assert.equal(res.statusCode, 401); assert.equal(next, 1);
});
