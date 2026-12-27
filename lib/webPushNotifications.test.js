import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {PGlite} from '/Users/padbol2022/PADBOL-LAB-DEEPSEEK/padbol-backend-canonical/node_modules/@electric-sql/pglite/dist/index.js';
import {createWebPushService, buildLeadNotification, isBrowserPushEndpoint} from './webPushNotifications.js';

const migration = await fs.readFile(new URL('../sql/candidates/20261102200000_web_push_subscriptions.sql', import.meta.url), 'utf8');
const USER = '11111111-1111-4111-8111-111111111111';
const SUB = { endpoint: 'https://push.example.invalid/abc', keys: { p256dh: 'pk', auth: 'au' } };

async function db() {
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role;');
  await pg.exec(migration);
  return { pg, pool: { query: (...a) => pg.query(...a) } };
}

async function dbWithPrefs() {
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role;');
  await pg.exec(migration);
  await pg.exec(`
    create table if not exists public.push_notification_preferences (
      user_id uuid primary key,
      transactional_enabled boolean not null default true,
      marketing_enabled boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
  `);
  return { pg, pool: { query: (...a) => pg.query(...a) } };
}

test('registra, actualiza y revoca una suscripcion', async () => {
  const { pg, pool } = await db();
  const svc = createWebPushService({ pool });
  const a = await svc.subscribe({ userId: USER, subscription: SUB, userAgent: 'iPhone' });
  assert.ok(a.id);
  await svc.subscribe({ userId: USER, subscription: SUB });
  assert.equal((await pg.query('select count(*)::int n from public.push_web_subscriptions')).rows[0].n, 1);
  await svc.unsubscribe({ userId: USER, endpoint: SUB.endpoint });
  assert.equal((await pg.query('select count(*)::int n from public.push_web_subscriptions where revoked_at is not null')).rows[0].n, 1);
});

test('rechaza suscripciones invalidas', async () => {
  const { pool } = await db();
  const svc = createWebPushService({ pool });
  await assert.rejects(svc.subscribe({ userId: USER, subscription: { endpoint: 'http://inseguro', keys: { p256dh: 'a', auth: 'b' } } }), (e) => e.status === 400);
  await assert.rejects(svc.subscribe({ userId: USER, subscription: { endpoint: 'https://ok', keys: {} } }), (e) => e.status === 400);
});

test('envia a todos los dispositivos del usuario y revoca los caidos', async () => {
  const { pg, pool } = await db();
  const sent = [];
  let fail = false;
  const svc = createWebPushService({
    pool,
    send: async ({ payload }) => { if (fail) throw Object.assign(new Error('gone'), { statusCode: 410 }); sent.push(payload); },
  });
  await svc.subscribe({ userId: USER, subscription: SUB });
  await svc.subscribe({ userId: USER, subscription: { endpoint: 'https://push.example.invalid/def', keys: { p256dh: 'p2', auth: 'a2' } } });
  const ok = await svc.notify({ userId: USER, payload: { title: 'x' } });
  assert.equal(ok.sent, 2);
  fail = true;
  const gone = await svc.notify({ userId: USER, payload: { title: 'y' } });
  assert.equal(gone.sent, 0);
  assert.equal((await pg.query('select count(*)::int n from public.push_web_subscriptions where revoked_at is not null')).rows[0].n, 2);
});

test('los textos incluyen nombre, pais, origen y enlace', () => {
  const n = buildLeadNotification({ name: 'Juan Pérez', country: 'Italia', origin: 'formulario web', caseUrl: '/admin/crm/caso/9' });
  assert.match(n.title, /NUEVO LEAD/);
  assert.match(n.body, /Juan Pérez/);
  assert.match(n.body, /Italia/);
  assert.match(n.body, /formulario web/);
  assert.equal(n.url, '/admin/crm/caso/9');
  const r = buildLeadNotification({ name: 'Ana', country: 'Chile', kind: 'reminder', caseUrl: '/c/1' });
  assert.match(r.title, /RECORDATORIO/);
  const c = buildLeadNotification({ name: 'Ana', kind: 'critical', caseUrl: '/c/1' });
  assert.match(c.title, /CRÍTICA/);
});

test('isBrowserPushEndpoint solo admite servicios de push de navegador', () => {
  assert.equal(isBrowserPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'), true);
  assert.equal(isBrowserPushEndpoint('https://android.googleapis.com/gcm/send/abc'), true);
  assert.equal(isBrowserPushEndpoint('https://web.push.apple.com/QwErTy'), true);
  assert.equal(isBrowserPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'), true);
  assert.equal(isBrowserPushEndpoint('https://db5p.notify.windows.com/w/?token=abc'), true);
  assert.equal(isBrowserPushEndpoint('https://evil.example.invalid/push'), false);
  assert.equal(isBrowserPushEndpoint('https://127.0.0.1/push'), false);
  assert.equal(isBrowserPushEndpoint('http://fcm.googleapis.com/x'), false);
  assert.equal(isBrowserPushEndpoint(''), false);
});

test('fetchEligible exige opt-in de marketing y respeta el false transaccional', async () => {
  const { pg, pool } = await dbWithPrefs();
  const svc = createWebPushService({ pool });
  const UA = '11111111-1111-4111-8111-111111111111';
  const UB = '22222222-2222-4222-8222-222222222222';
  const UC = '33333333-3333-4333-8333-333333333333';
  const UD = '44444444-4444-4444-8444-444444444444';
  const sub = (userId, endpoint) => svc.subscribe({ userId, subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } } });
  await sub(UA, 'https://fcm.googleapis.com/fcm/send/aaa');
  await sub(UB, 'https://fcm.googleapis.com/fcm/send/bbb');
  await sub(UC, 'https://fcm.googleapis.com/fcm/send/ccc');
  await sub(UD, 'https://fcm.googleapis.com/fcm/send/ddd');
  await pg.exec(`insert into public.push_notification_preferences(user_id, transactional_enabled, marketing_enabled) values
    ('${UA}', true, true), ('${UB}', true, true), ('${UC}', true, false)`);
  const marketing = await svc.fetchEligible({ userIds: [UA, UB, UC, UD], category: 'marketing' });
  assert.deepEqual(marketing.map((row) => row.userId).sort(), [UA, UB].sort());
  const transactional = await svc.fetchEligible({ userIds: [UA, UB, UC, UD], category: 'transactional' });
  assert.equal(transactional.length, 4);
  await pg.exec(`update public.push_notification_preferences set transactional_enabled=false where user_id='${UC}'`);
  assert.equal((await svc.fetchEligible({ userIds: [UC], category: 'transactional' })).length, 0);
});

test('fetchEligible excluye endpoints que no son de push de navegador', async () => {
  const { pool } = await dbWithPrefs();
  const svc = createWebPushService({ pool });
  const UA = '11111111-1111-4111-8111-111111111111';
  await svc.subscribe({ userId: UA, subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/ok', keys: { p256dh: 'p', auth: 'a' } } });
  await svc.subscribe({ userId: UA, subscription: { endpoint: 'https://evil.example.invalid/push', keys: { p256dh: 'p', auth: 'a' } } });
  const rows = await svc.fetchEligible({ userIds: [UA], category: 'transactional' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].endpoint, 'https://fcm.googleapis.com/fcm/send/ok');
});

test('fetchEligible falla cerrado si la lectura de preferencias falla', async () => {
  const svc = createWebPushService({ pool: { query: async () => { throw new Error('offline'); } } });
  await assert.rejects(svc.fetchEligible({ userIds: [USER], category: 'marketing' }), /offline/);
});

test('sendEligible revoca 404/410 y no registra endpoint ni keys', async () => {
  const { pg, pool } = await dbWithPrefs();
  const warnings = [];
  const svc = createWebPushService({
    pool,
    logger: { warn: (msg, meta) => warnings.push([msg, meta]) },
    send: async ({ subscription }) => {
      if (subscription.endpoint.includes('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      throw Object.assign(new Error('transient'), { statusCode: 500 });
    },
  });
  const UA = '11111111-1111-4111-8111-111111111111';
  await svc.subscribe({ userId: UA, subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/gone', keys: { p256dh: 'PKMARKER', auth: 'AUTHMARKER' } } });
  await svc.subscribe({ userId: UA, subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/transient', keys: { p256dh: 'PKMARKER2', auth: 'AUTHMARKER2' } } });
  const rows = await svc.fetchEligible({ userIds: [UA], category: 'transactional' });
  const result = await svc.sendEligible({ rows, payload: { title: 'x' } });
  assert.equal(result.sent, 2);
  assert.equal(result.accepted, 0);
  assert.equal(result.failed, 2);
  assert.equal((await pg.query('select count(*)::int n from public.push_web_subscriptions where revoked_at is not null')).rows[0].n, 1);
  assert.equal((await pg.query('select count(*)::int n from public.push_web_subscriptions where failure_count > 0')).rows[0].n, 1);
  const logged = JSON.stringify(warnings);
  assert.equal(logged.includes('fcm.googleapis.com'), false);
  assert.equal(logged.includes('PKMARKER'), false);
  assert.equal(logged.includes('AUTHMARKER'), false);
});

test('browser push endpoint cannot use generic Google APIs, credentials or alternate ports',async()=>{
 const {isBrowserPushEndpoint}=await import('./webPushNotifications.js');
 for(const endpoint of ['https://storage.googleapis.com/arbitrary','https://user:pass@fcm.googleapis.com/push','https://fcm.googleapis.com:8443/push','https://127.0.0.1/push'])assert.equal(isBrowserPushEndpoint(endpoint),false);
 assert.equal(isBrowserPushEndpoint('https://fcm.googleapis.com/fcm/send/test'),true);
});
