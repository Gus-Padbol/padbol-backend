import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoiceHost, registerCourtVoiceHost } from './courtVoiceHost.js';

const future = '2099-01-01T00:00:00.000Z';
const response = () => ({
  statusCode: 200, headers: {}, body: null,
  set(k, v) { this.headers[k] = v; return this; },
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});
const appFake = () => {
  const routes = [];
  const app = {
    get: (...a) => routes.push({ method: 'GET', args: a }), put: (...a) => routes.push({ method: 'PUT', args: a }),
    post: (...a) => routes.push({ method: 'POST', args: a }), patch: (...a) => routes.push({ method: 'PATCH', args: a }),
    delete: (...a) => routes.push({ method: 'DELETE', args: a }), routes,
  };
  return app;
};
const voiceRepo = (over = {}) => ({ getConfig: async () => ({ config: { activo: true } }), saveConfig: async () => ({}), acquire: async () => null, renew: async () => null, release: async () => false, ...over });
const pairingRepo = (over = {}) => ({
  issue: async () => ({ expires_at: future, server_time: future }),
  consume: async () => ({ sede_id: 1, cancha: 2, expires_at: future, server_time: future }),
  session: async () => ({ id: 'uuid-1', sede_id: 1, cancha: 2, display_id: 'tv-1', expires_at: future }),
  revoke: async () => true, ...over,
});
const base = (over = {}) => {
  const calls = { auth: [], admin: [], court: [], rate: [] };
  const host = createCourtVoiceHost({
    authUserFromBearer: async () => ({ id: 'u1', email: 'admin@example.com' }),
    authorizeAdmin: async (p, scope) => { calls.admin.push([p, scope]); return scope.sedeId === 1; },
    courtExists: async (scope) => { calls.court.push(scope); return true; },
    rateLimit: async (scope) => { calls.rate.push(scope); return true; },
    voiceRepository: voiceRepo(),
    pairingRepository: pairingRepo(),
    ...over,
  });
  return { host, calls };
};
const next = () => { let n = 0; return () => { n += 1; }; };
const reqAdmin = (method = 'GET', path = '/api/scoreboard/voz/1/2') => ({ method, path, params: { sedeId: '1', cancha: '2' }, headers: { authorization: 'Bearer admin-token-123456' }, body: {}, ip: '10.0.0.7' });

test('dependencias obligatorias y repos fail-closed', () => {
  assert.throws(() => createCourtVoiceHost({}), /obligatorios/);
  assert.throws(() => createCourtVoiceHost({ authUserFromBearer: () => null, authorizeAdmin: () => true, courtExists: () => true, rateLimit: () => true, voiceRepository: {}, pairingRepository: {} }), /voiceRepository/);
});

test('registro real: 5 rutas de voz + 3 de pairing y middlewares', () => {
  const { host } = base(); const app = appFake();
  const r = host.register(app);
  assert.deepEqual(r, { voiceRoutes: 5, pairingRoutes: 3 });
  assert.equal(app.routes.length, 8);
  const getConfig = app.routes.find((x) => x.method === 'GET' && x.args[0] === '/api/scoreboard/voz/:sedeId/:cancha');
  assert.equal(getConfig.args[1], host.authenticate);
  const pair = app.routes.find((x) => x.method === 'POST' && x.args[0] === '/api/scoreboard/voz/pair');
  assert.equal(pair.args.length, 2); // público, sin authenticateAdmin
  const issue = app.routes.find((x) => x.method === 'POST' && x.args[0] === '/api/scoreboard/voz/:sedeId/:cancha/pairing');
  assert.equal(issue.args[1], host.authenticateAdmin);
});

test('admin exacto: courtExists + authorizeAdmin reciben sede/cancha y rol server-side; panel no speaker', async () => {
  const { host, calls } = base();
  const req = reqAdmin('GET'); const res = response(); const n = next();
  await host.authenticate(req, res, n);
  assert.equal(res.statusCode, 200); assert.equal(req.user.id, 'u1'); assert.equal(req.user.role, 'admin_club');
  assert.deepEqual(calls.court, [{ sedeId: 1, cancha: 2 }]);
  assert.deepEqual(calls.admin[0][1], { sedeId: 1, cancha: 2, action: 'read' });

  const speakerReq = reqAdmin('POST', '/api/scoreboard/voz/1/2/speaker');
  const speakerRes = response(); await host.authenticate(speakerReq, speakerRes, next());
  assert.equal(speakerRes.statusCode, 403);
  assert.equal(calls.admin.length, 1); // no se consulta authorizeAdmin para speaker admin
});

test('venue inexistente o no autorizada falla cerrado sin secreto', async () => {
  const { host } = base({ courtExists: async () => false });
  const res = response(); await host.authenticate(reqAdmin('GET'), res, next());
  assert.equal(res.statusCode, 403); assert.deepEqual(res.body, { error: 'Sin permiso para esta cancha' });

  const denied = base({ authorizeAdmin: async () => false });
  const res2 = response(); await denied.host.authenticate(reqAdmin('PUT'), res2, next());
  assert.equal(res2.statusCode, 403); assert.doesNotMatch(JSON.stringify(res2.body), /token|admin/i);
});

test('TV autentica por sesión en CADA request, sólo read/speaker, y no configura', async () => {
  let sessions = 0;
  const tvRepo = pairingRepo({ session: async () => { sessions += 1; return { id: 'uuid-tv', sede_id: 1, cancha: 2, display_id: 'tv-1', expires_at: future }; } });
  const { host } = base({ authUserFromBearer: async () => null, pairingRepository: tvRepo });
  const tvReq = (method = 'GET', path = '/api/scoreboard/voz/1/2') => ({ method, path, params: { sedeId: '1', cancha: '2' }, headers: { authorization: 'Bearer abcdefghijklmnop' } });
  const r1 = response(); await host.authenticate(tvReq('GET'), r1, next());
  const r2 = response(); await host.authenticate(tvReq('GET'), r2, next());
  assert.equal(sessions, 2); assert.equal(r1.statusCode, 200); assert.equal(r2.statusCode, 200);
  const put = response(); await host.authenticate(tvReq('PUT'), put, next());
  assert.equal(put.statusCode, 403); assert.equal(sessions, 2);
  const speaker = response(); await host.authenticate(tvReq('POST', '/api/scoreboard/voz/1/2/speaker'), speaker, next());
  assert.equal(speaker.statusCode, 200); assert.equal(sessions, 3);
});

test('TV vencida/revocada y token TV en pairing admin fallan sin aceptar principal del body', async () => {
  const { host } = base({ authUserFromBearer: async () => null, pairingRepository: pairingRepo({ session: async () => null }) });
  const res = response();
  await host.authenticate({ method: 'GET', path: '/api/scoreboard/voz/1/2', params: { sedeId: '1', cancha: '2' }, headers: { authorization: 'Bearer abcdefghijklmnop' }, body: { principal: { id: 'fake', role: 'admin_sede' } } }, res, next());
  assert.equal(res.statusCode, 401); assert.doesNotMatch(JSON.stringify(res.body), /fake|token/i);

  const adminRes = response();
  await host.authenticateAdmin({ params: { sedeId: '1', cancha: '2' }, headers: { authorization: 'Bearer abcdefghijklmnop' }, body: { principal: { id: 'fake' } } }, adminRes, next());
  assert.equal(adminRes.statusCode, 401);
});

test('pairing exchange usa req.ip y rateLimit inyectado, ignorando clientId del body', async () => {
  const rate = [];
  const { host, calls } = base({ rateLimit: async (scope) => { rate.push(scope); return true; } });
  const app = appFake(); host.register(app);
  const pair = app.routes.find((x) => x.method === 'POST' && x.args[0] === '/api/scoreboard/voz/pair');
  const req = { ip: '10.0.0.7', body: { pairingCode: '1234567890123456', displayId: 'tv-1', clientId: 'spoofed' } };
  const res = response(); await pair.args[1](req, res);
  assert.equal(res.statusCode, 200);
  const exchange = rate.find((x) => x.action === 'exchange');
  assert.equal(exchange.clientId, '10.0.0.7');
  assert.equal(rate.some((x) => x.clientId === 'spoofed'), false);

  const limited = base({ rateLimit: async () => false });
  const app2 = appFake(); limited.host.register(app2);
  const pair2 = app2.routes.find((x) => x.method === 'POST' && x.args[0] === '/api/scoreboard/voz/pair');
  const res2 = response(); await pair2.args[1]({ ip: '10.0.0.8', body: { pairingCode: '1234567890123456', displayId: 'tv-1' } }, res2);
  assert.equal(res2.statusCode, 429); assert.doesNotMatch(JSON.stringify(res2.body), /rate|token|secret/i);
});


test('issue/revoke son admin: authenticateAdmin exige pair y rate limit de issue', async () => {
  const { host, calls } = base();
  const req = reqAdmin('POST', '/api/scoreboard/voz/1/2/pairing');
  const res = response(); await host.authenticateAdmin(req, res, next());
  assert.equal(res.statusCode, 200);
  assert.equal(req.user.role, 'admin_club');
  assert.deepEqual(calls.admin.at(-1)[1], { sedeId: 1, cancha: 2, action: 'pair' });

  const app = appFake(); host.register(app);
  const issue = app.routes.find((x) => x.method === 'POST' && x.args[0] === '/api/scoreboard/voz/:sedeId/:cancha/pairing');
  const issueRes = response();
  await issue.args[2]({ params: { sedeId: '1', cancha: '2' }, user: { id: 'u1', role: 'admin_club' } }, issueRes);
  assert.equal(issueRes.statusCode, 200);
  assert.equal(calls.rate.some((x) => x.action === 'issue'), true);
});


test('acepta Bearer JWT de admin (puntos) y rechaza ausente', async () => {
  const { host } = base();
  const req = reqAdmin('GET');
  req.headers.authorization = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.signature-part-1234567890';
  const res = response(); await host.authenticate(req, res, next());
  assert.equal(res.statusCode, 200); assert.equal(req.user.id, 'u1');

  const no = response(); await host.authenticate({ params: { sedeId: '1', cancha: '2' }, headers: {} }, no, next());
  assert.equal(no.statusCode, 401);
});


test('registerCourtVoiceHost compone fábrica + registro', () => {
  const app = appFake();
  const r = registerCourtVoiceHost({
    app,
    authUserFromBearer: async () => ({ id: 'u1', email: 'a@b.c' }),
    authorizeAdmin: async () => true,
    courtExists: async () => true,
    rateLimit: async () => true,
    voiceRepository: voiceRepo(),
    pairingRepository: pairingRepo(),
  });
  assert.deepEqual(r, { voiceRoutes: 5, pairingRoutes: 3 });
  assert.equal(app.routes.length, 8);
});
