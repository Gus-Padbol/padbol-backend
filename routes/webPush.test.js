/**
 * Rutas reales de notificaciones web (PWA jugador + aliases CRM).
 * - Config siempre montada: sin servicio/clave responde enabled:false/publicKey:null
 *   (nunca 404) y no expone la clave cuando el servicio no esta disponible.
 * - subscribe/unsubscribe exigen bearer UUID y vinculan la operacion al sujeto
 *   autenticado (no al userId del body).
 * - Servicio no disponible => 503 controlado sin invocar escrituras.
 * - subscribe/unsubscribe reenvian al servicio; los alias /api/crm/push/* siguen igual.
 * - No existe endpoint de prueba/auto-envio para el jugador.
 * Fixtures locales, sin datos, cuentas, red externa ni secretos reales.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountWebPushRoutes } from './webPush.js';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SUB = { endpoint: 'https://push.example.invalid/abc', keys: { p256dh: 'pk', auth: 'au' } };

async function authUserFromBearer(req) {
  const auth = String(req.headers.authorization || '');
  if (auth === `Bearer ${USER}`) return { id: USER };
  if (auth === `Bearer ${OTHER}`) return { id: OTHER };
  if (auth === 'Bearer bad') return { id: 'not-a-uuid' };
  return null;
}

function makeSpy(overrides = {}) {
  const calls = { subscribe: [], unsubscribe: [], notify: [] };
  const webPush = {
    subscribe: async (args) => { calls.subscribe.push(args); return { id: 77 }; },
    unsubscribe: async (args) => { calls.unsubscribe.push(args); return { revoked: 2 }; },
    notify: async (args) => { calls.notify.push(args); return { sent: 1, total: 1 }; },
    ...overrides,
  };
  return { calls, webPush };
}

function build({ webPush = null, publicKey = null, enabled = true } = {}) {
  const app = express();
  app.use(express.json());
  mountWebPushRoutes(app, { authUserFromBearer, webPush, publicKey, enabled });
  return { app };
}

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

const getJson = (url) => fetch(url).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

function post(base, path, token, body) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}

test('config siempre montada: sin servicio/clave responde enabled:false/publicKey:null y nunca 404', async () => {
  const { app } = build();
  await withServer(app, async (base) => {
    const generic = await getJson(`${base}/api/push/web/config`);
    assert.equal(generic.status, 200);
    assert.deepEqual(generic.body, { enabled: false, publicKey: null });
    const crm = await getJson(`${base}/api/crm/push/config`);
    assert.equal(crm.status, 200);
    assert.deepEqual(crm.body, { enabled: false, publicKey: null });
  });
});

test('config no expone la clave cuando el servicio no esta disponible aunque exista publicKey', async () => {
  const { app } = build({ publicKey: 'vapid-public-fixture' });
  await withServer(app, async (base) => {
    const res = await getJson(`${base}/api/push/web/config`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { enabled: false, publicKey: null });
  });
});

test('config con servicio y clave entrega enabled:true y la clave publica', async () => {
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, publicKey: 'vapid-public-fixture' });
  await withServer(app, async (base) => {
    const res = await getJson(`${base}/api/push/web/config`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { enabled: true, publicKey: 'vapid-public-fixture' });
    assert.equal(calls.subscribe.length, 0);
  });
});

test('subscribe/unsubscribe exigen bearer UUID y rechazan sujeto no UUID', async () => {
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, publicKey: 'pk' });
  await withServer(app, async (base) => {
    for (const path of ['/api/push/web/subscribe', '/api/push/web/unsubscribe']) {
      const anon = await post(base, path, null, { subscription: SUB, endpoint: SUB.endpoint });
      assert.equal(anon.status, 401, `${path} anonimo`);
      const bad = await post(base, path, 'bad', { subscription: SUB, endpoint: SUB.endpoint });
      assert.equal(bad.status, 401, `${path} sujeto no UUID`);
    }
    assert.equal(calls.subscribe.length, 0);
    assert.equal(calls.unsubscribe.length, 0);
  });
});

test('subscribe vincula la suscripcion al sujeto autenticado, no al userId del body', async () => {
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, publicKey: 'pk' });
  await withServer(app, async (base) => {
    const res = await post(base, '/api/push/web/subscribe', USER, { userId: OTHER, subscription: SUB });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, id: 77 });
    assert.equal(calls.subscribe.length, 1);
    assert.equal(calls.subscribe[0].userId, USER);
    assert.notEqual(calls.subscribe[0].userId, OTHER);
    assert.deepEqual(calls.subscribe[0].subscription, SUB);
  });
});

test('unsubscribe revoca solo el endpoint del sujeto autenticado', async () => {
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, publicKey: 'pk' });
  await withServer(app, async (base) => {
    const res = await post(base, '/api/push/web/unsubscribe', USER, { userId: OTHER, endpoint: SUB.endpoint });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, revoked: 2 });
    assert.equal(calls.unsubscribe.length, 1);
    assert.equal(calls.unsubscribe[0].userId, USER);
    assert.equal(calls.unsubscribe[0].endpoint, SUB.endpoint);
  });
});

test('servicio no disponible: mutaciones devuelven 503 controlado sin invocar escrituras', async () => {
  // Servicio presente pero montaje deshabilitado: la ruta no debe tocar el servicio.
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, enabled: false });
  await withServer(app, async (base) => {
    const sub = await post(base, '/api/push/web/subscribe', USER, { subscription: SUB });
    assert.equal(sub.status, 503);
    assert.equal(sub.body.code, 'WEB_PUSH_UNAVAILABLE');
    const unsub = await post(base, '/api/push/web/unsubscribe', USER, { endpoint: SUB.endpoint });
    assert.equal(unsub.status, 503);
    assert.equal(unsub.body.code, 'WEB_PUSH_UNAVAILABLE');
    assert.equal(calls.subscribe.length, 0);
    assert.equal(calls.unsubscribe.length, 0);
  });
});

test('servicio null: subscribe/unsubscribe devuelven 503 controlado y no escriben', async () => {
  const { app } = build();
  await withServer(app, async (base) => {
    const sub = await post(base, '/api/push/web/subscribe', USER, { subscription: SUB });
    assert.equal(sub.status, 503);
    assert.equal(sub.body.code, 'WEB_PUSH_UNAVAILABLE');
    const unsub = await post(base, '/api/push/web/unsubscribe', USER, { endpoint: SUB.endpoint });
    assert.equal(unsub.status, 503);
    assert.equal(unsub.body.code, 'WEB_PUSH_UNAVAILABLE');
  });
});

test('subscribe reenvia subscription y user-agent; unsubscribe reenvia endpoint', async () => {
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, publicKey: 'pk' });
  await withServer(app, async (base) => {
    const sub = await post(base, '/api/push/web/subscribe', USER, { subscription: SUB });
    assert.equal(sub.status, 200);
    assert.deepEqual(sub.body, { ok: true, id: 77 });
    assert.equal(typeof calls.subscribe[0].userAgent, 'string');

    const unsub = await post(base, '/api/push/web/unsubscribe', USER, { endpoint: SUB.endpoint });
    assert.equal(unsub.status, 200);
    assert.deepEqual(unsub.body, { ok: true, revoked: 2 });
  });
});

test('subscribe propaga la validacion del servicio (400 con code) sin romper el alias', async () => {
  const { webPush } = makeSpy({
    subscribe: async () => { throw Object.assign(new Error('INVALID_ENDPOINT'), { status: 400 }); },
  });
  const { app } = build({ webPush, publicKey: 'pk' });
  await withServer(app, async (base) => {
    const res = await post(base, '/api/push/web/subscribe', USER, { subscription: { endpoint: 'http://inseguro' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_ENDPOINT');
  });
});

test('los alias /api/crm/push/* siguen funcionando igual que los genericos', async () => {
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, publicKey: 'pk' });
  await withServer(app, async (base) => {
    const cfg = await getJson(`${base}/api/crm/push/config`);
    assert.equal(cfg.status, 200);
    assert.deepEqual(cfg.body, { enabled: true, publicKey: 'pk' });

    const sub = await post(base, '/api/crm/push/subscribe', USER, { subscription: SUB });
    assert.equal(sub.status, 200);
    assert.deepEqual(sub.body, { ok: true, id: 77 });
    assert.equal(calls.subscribe[0].userId, USER);

    const unsub = await post(base, '/api/crm/push/unsubscribe', USER, { endpoint: SUB.endpoint });
    assert.equal(unsub.status, 200);
    assert.deepEqual(unsub.body, { ok: true, revoked: 2 });

    const testPush = await post(base, '/api/crm/push/test', USER, {});
    assert.equal(testPush.status, 200);
    assert.equal(testPush.body.ok, true);
    assert.equal(calls.notify.length, 1);
    assert.equal(calls.notify[0].userId, USER);
  });
});

test('no existe endpoint de prueba/auto-envio para el jugador', async () => {
  const { calls, webPush } = makeSpy();
  const { app } = build({ webPush, publicKey: 'pk' });
  await withServer(app, async (base) => {
    const res = await post(base, '/api/push/web/test', USER, {});
    assert.equal(res.status, 404);
    assert.equal(calls.notify.length, 0);
  });
});
