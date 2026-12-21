import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCrmLeadNotificationRoutes } from './crmLeadNotificationRoutes.js';

function fixture(notifications = {}) {
  const routes = new Map();
  const app = {
    get: (path, handler) => routes.set(`GET ${path}`, handler),
    post: (path, handler) => routes.set(`POST ${path}`, handler),
  };
  const service = {
    list: async (userId) => ({ notifications: [{ id: 'n1', user_id: userId, read_at: null }], unread: 1 }),
    markRead: async (userId, id) => ({ ok: true, id, read_at: '2026-12-21T16:00:00Z', unread: 0 }),
    markAllRead: async (userId) => ({ ok: true, updated: 1, confirmed: [{ id: 'notice-id', read_at: '2026-12-21T16:00:00Z' }], unread: 0 }),
    ...notifications,
  };
  registerCrmLeadNotificationRoutes(app, { authUserFromBearer: async (req) => req.user || null, notifications: service });
  return { routes, service };
}

function response() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    set(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('list and read/read-all use the authenticated server identity and ignore arbitrary body identity', async () => {
  const calls = [];
  const { routes } = fixture({
    list: async (userId) => { calls.push(['list', userId]); return { notifications: [], unread: 0 }; },
    markRead: async (userId, id) => { calls.push(['markRead', userId, id]); return { ok: true, id, read_at: '2026-12-21T16:00:00Z', unread: 0 }; },
    markAllRead: async (userId) => { calls.push(['markAllRead', userId]); return { ok: true, updated: 0, confirmed: [], unread: 0 }; },
  });
  const req = { user: { id: 'server-user' }, body: { user_id: 'attacker' }, params: {}, query: { user_id: 'attacker' } };
  const list = response();
  await routes.get('GET /api/admin/crm/lead-notifications')(req, list);
  assert.equal(list.statusCode, 200);
  const read = response();
  await routes.get('POST /api/admin/crm/lead-notifications/:id/read')({ ...req, params: { id: 'notice-id' } }, read);
  assert.equal(read.statusCode, 200);
  const all = response();
  await routes.get('POST /api/admin/crm/lead-notifications/read-all')(req, all);
  assert.equal(all.statusCode, 200);
  assert.deepEqual(calls, [['list', 'server-user'], ['markRead', 'server-user', 'notice-id'], ['markAllRead', 'server-user']]);
});

test('missing session remains 401 and list DB failure is 503, not an empty successful inbox', async () => {
  const { routes } = fixture({
    list: async () => { throw Object.assign(new Error('db down'), { status: 503 }); },
  });
  const missing = response();
  await routes.get('GET /api/admin/crm/lead-notifications')({}, missing);
  assert.equal(missing.statusCode, 401);
  const failed = response();
  await routes.get('GET /api/admin/crm/lead-notifications')({ user: { id: 'server-user' } }, failed);
  assert.equal(failed.statusCode, 503);
  assert.equal(failed.body.error, 'No se pudieron leer las notificaciones.');
});

test('mark routes preserve service errors and set no-store', async () => {
  const { routes } = fixture({
    markRead: async () => { throw Object.assign(new Error('Notificación no encontrada.'), { status: 404 }); },
    markAllRead: async () => { throw Object.assign(new Error('No se pudieron verificar las notificaciones.'), { status: 503 }); },
  });
  const req = { user: { id: 'server-user' }, params: { id: 'missing' } };
  const read = response();
  await routes.get('POST /api/admin/crm/lead-notifications/:id/read')(req, read);
  assert.equal(read.statusCode, 404);
  assert.equal(read.headers['Cache-Control'], 'no-store');
  const all = response();
  await routes.get('POST /api/admin/crm/lead-notifications/read-all')(req, all);
  assert.equal(all.statusCode, 503);
  assert.equal(all.headers['Cache-Control'], 'no-store');
});


test('unexpected/DB-like errors map to 503 product messages, never 400 or internal text', async () => {
  const { routes } = fixture({
    markRead: async () => { throw new Error('password=secret internal db detail'); },
    markAllRead: async () => { throw Object.assign(new Error('constraint detail'), { status: 400 }); },
  });
  const req = { user: { id: 'server-user' }, params: { id: 'notice-id' } };
  const read = response();
  await routes.get('POST /api/admin/crm/lead-notifications/:id/read')(req, read);
  assert.equal(read.statusCode, 503);
  assert.equal(read.body.error, 'No se pudo marcar la notificación.');
  assert.doesNotMatch(read.body.error, /password|internal|constraint/i);
  const all = response();
  await routes.get('POST /api/admin/crm/lead-notifications/read-all')(req, all);
  assert.equal(all.statusCode, 503);
  assert.equal(all.body.error, 'No se pudieron marcar las notificaciones.');
  assert.doesNotMatch(all.body.error, /constraint|detail/i);
});


test('403 from the service remains 403 and is not downgraded to 400', async () => {
  const { routes } = fixture({ markRead: async () => { throw Object.assign(new Error('FORBIDDEN'), { status: 403 }); } });
  const res = response();
  await routes.get('POST /api/admin/crm/lead-notifications/:id/read')({ user: { id: 'server-user' }, params: { id: 'notice-id' } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'No autorizado');
});

test('existing test route creates the fixture only for the authenticated user and ignores body identity', async () => {
  const calls = [];
  const { routes } = fixture({
    notifyTest: async (userId) => { calls.push(userId); return { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', created: 1, sent: 0 }; },
  });
  const res = response();
  await routes.get('POST /api/admin/crm/lead-notifications/test')({ user: { id: 'qa1' }, body: { user_id: 'other-human' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, ['qa1']);
  assert.equal(res.body.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(res.body.sent, 0);
});
