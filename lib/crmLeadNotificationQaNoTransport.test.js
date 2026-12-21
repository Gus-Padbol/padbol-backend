import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crmNotificationsWithoutTransport } from './crmLeadNotificationRuntime.js';
import { crmWebPushServiceForRuntime } from './crmLeadNotificationTransport.js';
import { createLeadNotificationService } from './crmLeadNotifications.js';

const QA_RUNTIME = { staging: true, mode: 'staging', outboundDeliveryEnabled: false, backgroundJobsEnabled: false, pushSendEnabled: false };
const PROD_RUNTIME = { staging: false, mode: 'production', outboundDeliveryEnabled: true, backgroundJobsEnabled: true, pushSendEnabled: true };
const A = '11111111-1111-4111-8111-111111111111';

const throwsQaUnavailable = (fn) => assert.throws(fn, (error) => error.code === 'QA_RUNTIME_UNAVAILABLE' && error.status === 503);

test('runtime detector is true for consistent QA, false for production/explicit legacy and throws on any inconsistent QA marker', () => {
  assert.equal(crmNotificationsWithoutTransport(QA_RUNTIME), true);
  assert.equal(crmNotificationsWithoutTransport(null), false);
  assert.equal(crmNotificationsWithoutTransport(undefined), false);
  assert.equal(crmNotificationsWithoutTransport({}), false);
  assert.equal(crmNotificationsWithoutTransport(PROD_RUNTIME), false);
  assert.equal(crmNotificationsWithoutTransport({ staging: false, mode: 'production' }), false);
  assert.equal(crmNotificationsWithoutTransport({ staging: false, mode: 'development' }), false);
  for (const key of ['outboundDeliveryEnabled', 'backgroundJobsEnabled', 'pushSendEnabled']) {
    throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, [key]: true }));
    throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, [key]: undefined }));
    const missing = { ...QA_RUNTIME };
    delete missing[key];
    throwsQaUnavailable(() => crmNotificationsWithoutTransport(missing));
  }
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, staging: false }));
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, staging: undefined }));
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, staging: 'true' }));
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, mode: 'production' }));
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, mode: undefined }));
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ ...QA_RUNTIME, mode: 'STAGING' }));
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ staging: true }));
  throwsQaUnavailable(() => crmNotificationsWithoutTransport({ mode: 'staging' }));
});

test('QA runtime never creates VAPID/web-push transport; production preserves construction', () => {
  let serviceCalls = 0;
  let senderCalls = 0;
  const pool = { query: async () => ({ rows: [] }) };
  const created = crmWebPushServiceForRuntime({
    runtime: QA_RUNTIME, vapidPublic: 'pub', vapidPrivate: 'priv', pgPool: pool,
    createService: () => { serviceCalls += 1; return { notify: async () => ({ sent: 1 }) }; },
    createSender: () => { senderCalls += 1; return async () => {}; },
  });
  assert.equal(created, null);
  assert.equal(serviceCalls, 0);
  assert.equal(senderCalls, 0);

  const badRuntimes = [
    { ...QA_RUNTIME, pushSendEnabled: true },
    { ...QA_RUNTIME, backgroundJobsEnabled: true },
    { ...QA_RUNTIME, outboundDeliveryEnabled: true },
    { ...QA_RUNTIME, pushSendEnabled: undefined },
    { ...QA_RUNTIME, staging: false },
    { ...QA_RUNTIME, mode: 'production' },
    { staging: true },
    { mode: 'staging' },
  ];
  for (const runtime of badRuntimes) {
    throwsQaUnavailable(() => crmWebPushServiceForRuntime({
      runtime, vapidPublic: 'pub', vapidPrivate: 'priv', pgPool: pool,
      createService: () => { serviceCalls += 1; return { notify: async () => ({ sent: 1 }) }; },
      createSender: () => { senderCalls += 1; return async () => {}; },
    }));
  }
  assert.equal(serviceCalls, 0);
  assert.equal(senderCalls, 0);

  let sentService = null;
  const production = crmWebPushServiceForRuntime({
    runtime: PROD_RUNTIME, vapidPublic: 'pub', vapidPrivate: 'priv', subject: 'mailto:qa@example.invalid', pgPool: pool,
    createService: (args) => { serviceCalls += 1; sentService = args; return { notify: async () => ({ sent: 1 }) }; },
    createSender: (args) => { senderCalls += 1; assert.deepEqual(args, { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:qa@example.invalid' }); return async () => {}; },
  });
  assert.equal(serviceCalls, 1);
  assert.equal(senderCalls, 1);
  assert.equal(sentService.pool, pool);
  assert.equal(typeof production.notify, 'function');
});

test('server wiring uses the runtime transport guard and passes runtime to the CRM service', () => {
  const server = readFileSync(fileURLToPath(new URL('../server.js', import.meta.url)), 'utf8');
  assert.match(server, /crmWebPushServiceForRuntime\(\{/);
  assert.match(server, /leadNotifications = createLeadNotificationService\(\{ db: supabaseAdmin, webPush: webPushService, runtime \}\);/);
  assert.doesNotMatch(server, /createWebPushService\(/);
  assert.doesNotMatch(server, /createVapidSender\(/);
});

function notifyDb() {
  let inserts = 0;
  const builder = (table) => {
    const api = {
      select() { return api; },
      eq() { return api; },
      in() { return api; },
      maybeSingle() {
        if (table === 'crm_contacts') return { data: { nombre: 'Fixture QA' } };
        if (table === 'crm_commercial_form_cases') return { data: { assigned_user_id: A } };
        if (table === 'crm_lead_notifications') return { data: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } };
        return { data: null };
      },
      then(resolve) { return Promise.resolve({ data: [] }).then(resolve); },
      upsert() { if (table === 'crm_lead_notifications') inserts += 1; return api; },
    };
    return api;
  };
  return { db: { from: builder }, get inserts() { return inserts; } };
}

test('QA lead notification generation persists internally but never calls a supplied provider', async () => {
  const fake = notifyDb();
  let calls = 0;
  const webPush = { notify: async () => { calls += 1; return { sent: 1 }; } };
  const service = createLeadNotificationService({ db: fake.db, webPush, runtime: QA_RUNTIME });
  const result = await service.notify({ conversation: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', contact_id: 1, qualification_data: {} } });
  assert.equal(result.created, 1);
  assert.equal(result.sent, 0);
  assert.equal(fake.inserts, 1);
  assert.equal(calls, 0);
});


test('createLeadNotificationService fails closed before DB/provider when QA markers are inconsistent', () => {
  let dbCalls = 0;
  let providerCalls = 0;
  const db = { from: () => { dbCalls += 1; throw new Error('DB must not be touched'); } };
  const webPush = { notify: async () => { providerCalls += 1; return { sent: 1 }; } };
  for (const runtime of [
    { ...QA_RUNTIME, pushSendEnabled: true },
    { ...QA_RUNTIME, backgroundJobsEnabled: undefined },
    { ...QA_RUNTIME, staging: false },
    { ...QA_RUNTIME, mode: 'production' },
    { staging: true },
    { mode: 'staging' },
  ]) {
    throwsQaUnavailable(() => createLeadNotificationService({ db, webPush, runtime }));
  }
  assert.equal(dbCalls, 0);
  assert.equal(providerCalls, 0);
});
