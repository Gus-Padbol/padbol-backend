import test from 'node:test';
import assert from 'node:assert/strict';
import { createAltaSedeHost } from './altaSedeHost.js';
import { registerAltaSedeRoutes } from '../routes/altaSede.js';

const response = () => ({ statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; },
  status(s) { this.statusCode = s; return this; }, json(body) { this.body = body; return this; } });
function fixture(options = {}) {
  let transactions = 0;
  const calls = [];
  const repository = { transaction: async fn => { transactions++; return fn({
    findLatestByPrincipal: async id => ({ id: 9, principal_user_id: id, estado: 'provisoria', provisoria_hasta: '2027-01-01T00:00:00Z' }),
    findByIdForUpdate: async id => ({ id, principal_user_id: 'other', estado: 'provisoria', provisoria_hasta: '2027-01-01T00:00:00Z' }),
    updateAlta: async (id, patch) => ({ id, ...patch }), insertAuditoria: async () => ({}),
  }); }, now: () => new Date('2026-12-11T00:00:00Z') };
  const supabaseAdmin = {};
  const dependencies = { repository, supabaseAdmin,
    authUserFromBearer: async () => ({ id: 'verified', email: ' VERIFIED@example.com ', user_metadata: { role: 'super_admin' } }),
    resolveRole: async identity => { calls.push(['role', identity]); return { role: 'player' }; },
    strictSuperAdminRole: async (client, id) => { calls.push(['strict', client, id]); return false; },
    ...options };
  return { host: createAltaSedeHost(dependencies), dependencies, calls, transactions: () => transactions };
}
async function authenticate(host, req = {}) {
  const res = response(); let next = 0;
  await host.authenticate(req, res, () => { next++; });
  return { req, res, next };
}

test('requires explicit dependencies and valid repository', () => {
  assert.throws(() => createAltaSedeHost(), TypeError);
  for (const key of ['authUserFromBearer', 'resolveRole', 'strictSuperAdminRole', 'supabaseAdmin', 'repository']) {
    assert.throws(() => fixture({ [key]: undefined }), TypeError);
  }
});

test('verified identity wins over body/user metadata and existing req.user; principal frozen', async () => {
  const { host, calls } = fixture();
  const { req, next } = await authenticate(host, { user: { id: 'spoof' }, body: { principal: { id: 'spoof' }, role: 'super_admin', email: 'spoof@example.com' } });
  assert.equal(next, 1);
  assert.deepEqual(req.user, { id: 'verified', email: 'verified@example.com', role: 'player' });
  assert.ok(Object.isFrozen(req.user));
  assert.deepEqual(calls[0][1], { id: 'verified', email: 'verified@example.com' });
  assert.equal(host.authorize({ principal: req.user, action: 'approve' }), false);
  assert.equal(host.authorize({ principal: { ...req.user }, action: 'create' }), false);
});

test('missing/invalid verified identity is 401; auth and role errors are sanitized 503', async () => {
  for (const user of [null, { id: '', email: 'a@b.c' }, { id: 'bad\n', email: 'a@b.c' }, { id: 'ok' }]) {
    const { host } = fixture({ authUserFromBearer: async () => user });
    const result = await authenticate(host, { user: { id: 'spoof' } });
    assert.equal(result.res.statusCode, 401); assert.equal(result.next, 0); assert.equal(result.req.user, undefined);
  }
  for (const options of [{ authUserFromBearer: async () => { throw Error('private bearer'); } },
    { resolveRole: async () => { throw Error('private SQL'); } }, { resolveRole: async () => [] }]) {
    const { host } = fixture(options); const result = await authenticate(host);
    assert.equal(result.res.statusCode, 503); assert.equal(result.next, 0); assert.equal(result.req.user, undefined);
    assert.doesNotMatch(JSON.stringify(result.res.body), /private|SQL|bearer/);
  }
});

test('verified player without role can create and read only own alta', async () => {
  const { host } = fixture({ resolveRole: async () => null }); const { req } = await authenticate(host);
  assert.equal(host.authorize({ principal: req.user, action: 'create' }), true);
  assert.equal(host.authorize({ principal: req.user, action: 'create', alta: { id: 2 } }), false);
  assert.equal(host.authorize({ principal: req.user, action: 'getOwn', alta: { principal_user_id: 'verified' } }), true);
  assert.equal(host.authorize({ principal: req.user, action: 'getOwn', alta: { principal_user_id: 'other' } }), false);
  assert.equal(host.authorize({ principal: req.user, action: 'getOwn' }), false);
  assert.equal(host.authorize({ principal: req.user, action: 'unknown' }), false);
  const result = await host.service.getOwn({ principal: req.user });
  assert.equal(result.ok, true);
});

test('role string and legacy email never replace strict DB check; lookup failure revokes previous grant', async () => {
  let strictResult = true;
  const { host, dependencies, calls } = fixture({ resolveRole: async () => ({ role: 'super_admin' }),
    strictSuperAdminRole: async (client, id) => { calls.push(['strict', client, id]); if (strictResult instanceof Error) throw strictResult; return strictResult; } });
  const { req } = await authenticate(host); let next = 0;
  assert.equal(host.authorize({ principal: req.user, action: 'approve' }), false);
  await host.requireSuperAdmin(req, response(), () => { next++; });
  assert.equal(next, 1); assert.equal(host.authorize({ principal: req.user, action: 'approve' }), true);
  assert.equal(host.authorize({ principal: req.user, action: 'review' }), true);
  assert.deepEqual(calls.at(-1), ['strict', dependencies.supabaseAdmin, 'verified']);
  for (const failure of [false, 'true', new Error('private role database')]) {
    strictResult = failure; const res = response();
    await host.requireSuperAdmin(req, res, () => { next++; });
    assert.equal(res.statusCode, failure instanceof Error ? 503 : 403);
    assert.equal(host.authorize({ principal: req.user, action: 'revoke' }), false);
    assert.equal(host.authorize({ principal: req.user, action: 'review' }), false);
    assert.doesNotMatch(JSON.stringify(res.body), /private|database/);
  }
  assert.equal(next, 1);
});

test('strict middleware rejects forged or absent principals without DB lookup', async () => {
  const { host, calls } = fixture();
  for (const req of [{}, { user: { id: 'verified', role: 'super_admin' } }]) {
    const res = response(); await host.requireSuperAdmin(req, res, () => assert.fail('must deny'));
    assert.equal(res.statusCode, 401);
  }
  assert.equal(calls.length, 0);
});

test('composition fits actual route contract and denied admin request never starts transaction', async () => {
  const { host, transactions } = fixture(); const routes = [];
  registerAltaSedeRoutes({ app: { get: (...args) => routes.push(args), post: (...args) => routes.push(args) }, ...host });
  const route = routes.find(r => r[0].endsWith('/aprobar'));
  const req = { params: { id: '9' }, body: { role: 'super_admin', principal: { id: 'spoof' } } };
  const res = response();
  await route[1](req, res, async () => route[2](req, res, async () => route[3](req, res)));
  assert.equal(res.statusCode, 403); assert.equal(transactions(), 0);
});

test('verified strict grant authorizes real service transition without role network lookup inside tx', async () => {
  let strictCalls = 0;
  const { host } = fixture({ strictSuperAdminRole: async () => { strictCalls++; return true; } });
  const { req } = await authenticate(host); await host.requireSuperAdmin(req, response(), () => {});
  const approved = await host.service.approve({ principal: req.user, id: '9' });
  assert.equal(approved.ok, true); assert.equal(approved.alta.estado, 'habilitada'); assert.equal(strictCalls, 1);
});
