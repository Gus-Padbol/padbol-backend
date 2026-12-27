import assert from 'node:assert/strict';

import test from 'node:test';

import {
  EXPO_PUSH_SEND_URL,
  buildPushDataForInboxNotification,
  createMobilePushService,
  isExpoPushToken,
  registerMobilePushRoutes,
  resolveBrowserPushUrl,
  sanitizePushData,
  sendExpoPushNotifications,
} from './mobilePushNotifications.js';

const VALID_TOKEN = 'ExponentPushToken[AbCdEf1234567890]';

test('reconoce sólo tokens Expo y no acepta valores arbitrarios', () => {
  assert.equal(isExpoPushToken(VALID_TOKEN), true);
  assert.equal(isExpoPushToken('token-apns-crudo'), false);
  assert.equal(isExpoPushToken(''), false);
});

test('el payload sólo conserva rutas y parámetros permitidos', () => {
  assert.deepEqual(
    sanitizePushData({
      type: 'partido_solicitud',
      route: 'PartidoDetalle',
      params: { partidoId: 42, arbitraryScreen: 'AdminDashboard' },
      eventId: 'event-42',
      secret: 'no debe viajar',
    }),
    {
      type: 'partido_solicitud',
      route: 'PartidoDetalle',
      params: { partidoId: 42 },
      eventId: 'event-42',
    },
  );
  assert.throws(
    () => sanitizePushData({ type: 'partido_solicitud', route: 'AdminDashboard' }),
    (error) => error.code === 'PUSH_ROUTE_INVALID',
  );
  assert.throws(
    () => sanitizePushData({ type: 'partido_solicitud', route: 'PartidoDetalle', params: {} }),
    (error) => error.code === 'PUSH_ROUTE_PARAMS_INVALID',
  );
});

test('convierte links internos conocidos en destinos semánticos', () => {
  assert.deepEqual(
    buildPushDataForInboxNotification({
      tipo: 'resultado_partido',
      link: '/torneo/88/equipos',
      notificationId: 901,
    }),
    {
      type: 'resultado_partido',
      route: 'TorneoDetalle',
      params: { torneoId: 88 },
      notificationId: 901,
    },
  );
});

test('envío Expo reintenta 429 y conserva el payload seguro', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) {
      return { ok: false, status: 429, json: async () => ({ message: 'rate limited' }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: [{ status: 'ok', id: 'ticket-1' }] }),
    };
  };
  const result = await sendExpoPushNotifications({
    title: 'Reserva confirmada',
    body: 'Tu turno está confirmado.',
    tokens: [{ id: 7, userId: 'user-1', token: VALID_TOKEN }],
    data: { type: 'reserva_confirmada', route: 'Reservas', params: {} },
    fetchImpl,
    sleepImpl: async () => {},
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, EXPO_PUSH_SEND_URL);
  assert.deepEqual(JSON.parse(calls[1].options.body)[0].data, {
    type: 'reserva_confirmada',
    route: 'Reservas',
    params: {},
  });
  assert.equal(result.accepted, 1);
});

test('envío Expo no reintenta respuestas 4xx no transitorias', async () => {
  let calls = 0;
  await assert.rejects(
    sendExpoPushNotifications({
      title: 'Título',
      body: 'Mensaje',
      tokens: [VALID_TOKEN],
      data: { type: 'general', route: 'Notificaciones', params: {} },
      fetchImpl: async () => {
        calls += 1;
        return { ok: false, status: 400, json: async () => ({ message: 'bad request' }) };
      },
      sleepImpl: async () => {},
    }),
    (error) => error.code === 'EXPO_HTTP_ERROR',
  );
  assert.equal(calls, 1);
});

test('el servicio falla cerrado si falta service role', async () => {
  const service = createMobilePushService({
    supabaseAdmin: {},
    serviceRoleConfigured: false,
    fetchImpl: async () => {
      throw new Error('no debe llamar red');
    },
  });
  await assert.rejects(
    service.registerToken({
      userId: 'd119a3f1-75af-4ee6-8668-a39706857b79',
      token: VALID_TOKEN,
      platform: 'ios',
      deviceId: 'ee5ecbcb-06c3-4238-bf0b-5792ddf3fb10',
    }),
    (error) => error.status === 503 && error.code === 'PUSH_SERVICE_ROLE_REQUIRED',
  );
});

test('POST de registro toma el usuario del Bearer y no del body', async () => {
  const handlers = new Map();
  const app = {
    post(path, handler) { handlers.set(`POST ${path}`, handler); },
    delete(path, handler) { handlers.set(`DELETE ${path}`, handler); },
    get(path, handler) { handlers.set(`GET ${path}`, handler); },
    patch(path, handler) { handlers.set(`PATCH ${path}`, handler); },
  };
  let received = null;
  registerMobilePushRoutes(app, {
    authUserFromBearer: async () => ({ id: 'authenticated-user' }),
    pushService: {
      registerToken: async (payload) => {
        received = payload;
        return { ok: true, deviceId: payload.deviceId };
      },
    },
    logger: { error() {} },
  });
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await handlers.get('POST /api/push-tokens')({
    body: {
      userId: 'attacker-controlled-user',
      token: VALID_TOKEN,
      platform: 'android',
      deviceId: 'ee5ecbcb-06c3-4238-bf0b-5792ddf3fb10',
    },
  }, response);
  assert.equal(response.statusCode, 201);
  assert.equal(received.userId, 'authenticated-user');
  assert.equal(Object.hasOwn(response.body, 'token'), false);
});

test('tener token o permiso del sistema no habilita marketing sin opt-in explícito', async () => {
  const tokenRows = [
    { id: 1, user_id: 'user-default', expo_push_token: VALID_TOKEN, enabled: true },
    { id: 2, user_id: 'user-opt-in', expo_push_token: 'ExpoPushToken[OptIn1234567890]', enabled: true },
    { id: 3, user_id: 'user-opt-out', expo_push_token: 'ExpoPushToken[OptOut1234567890]', enabled: true },
  ];
  const preferenceRows = [
    { user_id: 'user-opt-in', transactional_enabled: false, marketing_enabled: true },
    { user_id: 'user-opt-out', transactional_enabled: true, marketing_enabled: false },
  ];
  const queryFor = (rows) => {
    const filters = [];
    const query = {
      select() { return query; },
      in(column, values) { filters.push((row) => values.includes(row[column])); return query; },
      eq(column, value) { filters.push((row) => row[column] === value); return query; },
      is(column, value) { filters.push((row) => row[column] === value || row[column] == null); return query; },
      range(from, to) { return Promise.resolve({ data: rows.filter((row) => filters.every((fn) => fn(row))).slice(from, to + 1), error: null }); },
      then(resolve, reject) {
        return Promise.resolve({ data: rows.filter((row) => filters.every((fn) => fn(row))), error: null })
          .then(resolve, reject);
      },
    };
    return query;
  };
  const service = createMobilePushService({
    serviceRoleConfigured: true,
    supabaseAdmin: {
      from(table) {
        if (table === 'push_tokens') return queryFor(tokenRows);
        if (table === 'push_notification_preferences') return queryFor(preferenceRows);
        throw new Error(`tabla inesperada: ${table}`);
      },
    },
  });

  const users = ['user-default', 'user-opt-in', 'user-opt-out'];
  assert.deepEqual(
    (await service.fetchEligibleTokens(users, 'marketing')).map((row) => row.userId),
    ['user-opt-in'],
  );
  assert.deepEqual(
    (await service.fetchEligibleTokens(users, 'transactional')).map((row) => row.userId),
    ['user-default', 'user-opt-out'],
  );
});

test('un event idempotente ya reclamado no vuelve a contactar Expo', async () => {
  let networkCalls = 0;
  const existingJob = {
    id: 'job-existing',
    status: 'sent',
    recipient_count: 1,
    token_count: 1,
    accepted_count: 1,
    failed_count: 0,
  };
  const supabaseAdmin = {
    from(table) {
      assert.equal(table, 'push_delivery_jobs');
      return {
        insert() {
          return {
            select() {
              return {
                single: async () => ({ data: null, error: { code: '23505', message: 'duplicate' } }),
              };
            },
          };
        },
        select() {
          return {
            eq() {
              return { maybeSingle: async () => ({ data: existingJob, error: null }) };
            },
          };
        },
      };
    },
  };
  const service = createMobilePushService({
    serviceRoleConfigured: true,
    supabaseAdmin,
    fetchImpl: async () => {
      networkCalls += 1;
      throw new Error('no debe contactar Expo');
    },
  });
  const result = await service.dispatch({
    idempotencyKey: 'reserva_confirmada:reservation-42',
    userIds: ['user-1'],
    title: 'Reserva confirmada',
    body: 'Tu reserva fue confirmada.',
    data: { type: 'reserva_confirmada', route: 'Reservas', params: {}, eventId: 'reservation-42' },
  });
  assert.equal(result.duplicate, true);
  assert.equal(result.jobId, existingJob.id);
  assert.equal(networkCalls, 0);
});

test('excluye token con dueño ambiguo incluso si el otro dueño está fuera del segmento', async () => {
  const rows = [{id:1,user_id:'selected',expo_push_token:VALID_TOKEN,enabled:true},{id:2,user_id:'outside',expo_push_token:VALID_TOKEN,enabled:true}];
  const service=createMobilePushService({serviceRoleConfigured:true,supabaseAdmin:{from(table){
    let filtered=table==='push_tokens'?rows:[{user_id:'selected',marketing_enabled:true}];
    const q={select(){return q;},in(key,values){filtered=filtered.filter(row=>values.includes(row[key]));return q;},eq(){return q;},is(){return q;},range(){return Promise.resolve({data:filtered,error:null});},then(resolve,reject){return Promise.resolve({data:filtered,error:null}).then(resolve,reject);}};return q;
  }}});
  assert.deepEqual(await service.fetchEligibleTokens(['selected'],'marketing'),[]);
});

function dispatchSupabase({ tokenRows = [], prefRows = [] } = {}) {
  const attempts = [];
  const jobUpdates = [];
  const chain = (rows) => {
    const filters = [];
    const query = {
      select() { return query; },
      in(col, vals) { filters.push((r) => vals.includes(r[col])); return query; },
      eq(col, val) { filters.push((r) => r[col] === val); return query; },
      is(col, val) { filters.push((r) => (r[col] ?? null) === val); return query; },
      range(from, to) { return Promise.resolve({ data: rows.filter((r) => filters.every((f) => f(r))).slice(from, to + 1), error: null }); },
      order() { return query; },
      limit() { return query; },
      update() { return { in() { return Promise.resolve({ error: null }); } }; },
      then(resolve, reject) { return Promise.resolve({ data: rows.filter((r) => filters.every((f) => f(r))), error: null }).then(resolve, reject); },
    };
    return query;
  };
  return {
    attempts,
    jobUpdates,
    supabaseAdmin: {
      from(table) {
        if (table === 'push_tokens') return chain(tokenRows);
        if (table === 'push_notification_preferences') return chain(prefRows);
        if (table === 'push_delivery_attempts') {
          return { insert(rows) { attempts.push(...rows); return Promise.resolve({ error: null }); } };
        }
        if (table === 'push_delivery_jobs') {
          return {
            insert(row) {
              return { select() { return { single: async () => ({ data: { id: 'job-1', ...row }, error: null }) }; } };
            },
            select() { return { eq() { return { maybeSingle: async () => ({ data: null, error: null }) }; } }; },
            update(patch) { jobUpdates.push(patch); return { eq() { return Promise.resolve({ error: null }); } }; },
          };
        }
        throw new Error(`tabla inesperada: ${table}`);
      },
    },
  };
}

const WEB_ROW = { id: 'ws-1', userId: 'user-1', endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: 'p', auth: 'a' };
const ADMIN_DISPATCH = (extra = {}) => ({
  idempotencyKey: 'admin:1:key',
  userIds: ['user-1'],
  title: 'Title',
  body: 'Message',
  category: 'marketing',
  data: { type: 'admin_message', route: 'Notificaciones', params: {} },
  source: 'admin_panel',
  ...extra,
});

test('resolveBrowserPushUrl prefiere webDeepLink y descarta esquemas de app', () => {
  assert.equal(resolveBrowserPushUrl({ webDeepLink: 'https://dev.padbol.com/ng/x', deepLink: 'padbolmatch://next-generation/x' }), 'https://dev.padbol.com/ng/x');
  assert.equal(resolveBrowserPushUrl({ deepLink: '/torneo/42' }), '/torneo/42');
  assert.equal(resolveBrowserPushUrl({ deepLink: 'padbolmatch://next-generation/x' }), '/notificaciones');
  assert.equal(resolveBrowserPushUrl({}), '/notificaciones');
});

test('dispatch admin con solo web no devuelve no_tokens y no inserta attempts nativos', async () => {
  let webPayload = null;
  const web = {
    fetchEligible: async ({ userIds, category }) => {
      assert.deepEqual(userIds, ['user-1']);
      assert.equal(category, 'marketing');
      return [WEB_ROW];
    },
    sendEligible: async ({ rows, payload }) => { webPayload = payload; return { sent: 1, accepted: 1, failed: 0 }; },
  };
  const { supabaseAdmin, attempts, jobUpdates } = dispatchSupabase({ tokenRows: [], prefRows: [] });
  const service = createMobilePushService({
    serviceRoleConfigured: true,
    supabaseAdmin,
    webPushService: web,
    fetchImpl: async () => { throw new Error('no debe enviar Expo'); },
  });
  const result = await service.dispatch(ADMIN_DISPATCH());
  assert.equal(result.duplicate, false);
  assert.equal(result.status, 'sent');
  assert.equal(result.sent, 1);
  assert.equal(result.accepted, 1);
  assert.equal(result.failed, 0);
  assert.equal(webPayload.title, 'Title');
  assert.equal(webPayload.url, '/notificaciones');
  assert.equal(attempts.length, 0);
  const final = jobUpdates.at(-1);
  assert.equal(final.status, 'sent');
  assert.equal(final.token_count, 1);
  assert.equal(final.accepted_count, 1);
});

test('dispatch admin suma mobile + web con totales veraces', async () => {
  const tokenRows = [{ id: 1, user_id: 'user-1', expo_push_token: VALID_TOKEN, enabled: true, revoked_at: null, invalidated_at: null, language: 'es' }];
  const prefRows = [{ user_id: 'user-1', transactional_enabled: true, marketing_enabled: true }];
  const web = {
    fetchEligible: async () => [WEB_ROW],
    sendEligible: async () => ({ sent: 1, accepted: 1, failed: 0 }),
  };
  const { supabaseAdmin, attempts, jobUpdates } = dispatchSupabase({ tokenRows, prefRows });
  const service = createMobilePushService({
    serviceRoleConfigured: true,
    supabaseAdmin,
    webPushService: web,
    sleepImpl: async () => {},
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 'ticket-1' }] }) }),
  });
  const result = await service.dispatch(ADMIN_DISPATCH());
  assert.equal(result.status, 'sent');
  assert.equal(result.sent, 2);
  assert.equal(result.accepted, 2);
  assert.equal(result.failed, 0);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].push_token_id, 1);
  const final = jobUpdates.at(-1);
  assert.equal(final.token_count, 2);
  assert.equal(final.accepted_count, 2);
});

test('sin opt-in web y con mobile elegible, el canal web no se invoca', async () => {
  const tokenRows = [{ id: 1, user_id: 'user-1', expo_push_token: VALID_TOKEN, enabled: true, revoked_at: null, invalidated_at: null, language: 'es' }];
  const prefRows = [{ user_id: 'user-1', transactional_enabled: true, marketing_enabled: true }];
  let webSend = 0;
  const web = {
    fetchEligible: async () => [],
    sendEligible: async () => { webSend += 1; return { sent: 0, accepted: 0, failed: 0 }; },
  };
  const { supabaseAdmin, jobUpdates } = dispatchSupabase({ tokenRows, prefRows });
  const service = createMobilePushService({
    serviceRoleConfigured: true, supabaseAdmin, webPushService: web, sleepImpl: async () => {},
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 'ticket-1' }] }) }),
  });
  const result = await service.dispatch(ADMIN_DISPATCH());
  assert.equal(result.accepted, 1);
  assert.equal(webSend, 0);
  assert.equal(jobUpdates.at(-1).token_count, 1);
});

test('job duplicado no reenvía ni mobile ni web', async () => {
  let webFetch = 0;
  let webSend = 0;
  let networkCalls = 0;
  const web = {
    fetchEligible: async () => { webFetch += 1; return []; },
    sendEligible: async () => { webSend += 1; return { sent: 0, accepted: 0, failed: 0 }; },
  };
  const existingJob = { id: 'job-existing', status: 'sent', recipient_count: 1, token_count: 1, accepted_count: 1, failed_count: 0 };
  const supabaseAdmin = {
    from(table) {
      assert.equal(table, 'push_delivery_jobs');
      return {
        insert() { return { select() { return { single: async () => ({ data: null, error: { code: '23505', message: 'duplicate' } }) }; } }; },
        select() { return { eq() { return { maybeSingle: async () => ({ data: existingJob, error: null }) }; } }; },
      };
    },
  };
  const service = createMobilePushService({
    serviceRoleConfigured: true, supabaseAdmin, webPushService: web,
    fetchImpl: async () => { networkCalls += 1; throw new Error('no debe contactar Expo'); },
  });
  const result = await service.dispatch(ADMIN_DISPATCH());
  assert.equal(result.duplicate, true);
  assert.equal(webFetch, 0);
  assert.equal(webSend, 0);
  assert.equal(networkCalls, 0);
});

test('envío deshabilitado no consulta ni envía web', async () => {
  let webFetch = 0;
  const web = { fetchEligible: async () => { webFetch += 1; return []; }, sendEligible: async () => ({}) };
  const service = createMobilePushService({ serviceRoleConfigured: true, supabaseAdmin: {}, sendEnabled: false, webPushService: web, fetchImpl: async () => { throw new Error('no'); } });
  await assert.rejects(service.dispatch(ADMIN_DISPATCH()), (error) => error.code === 'PUSH_SEND_DISABLED');
  assert.equal(webFetch, 0);
});

test('fuentes tipadas (no admin_panel) nunca incluyen dispositivos web', async () => {
  const tokenRows = [{ id: 1, user_id: 'user-1', expo_push_token: VALID_TOKEN, enabled: true, revoked_at: null, invalidated_at: null, language: 'es' }];
  const prefRows = [{ user_id: 'user-1', transactional_enabled: true, marketing_enabled: true }];
  let webFetch = 0;
  const web = { fetchEligible: async () => { webFetch += 1; throw new Error('no debe leer web'); }, sendEligible: async () => { throw new Error('no debe enviar web'); } };
  const { supabaseAdmin } = dispatchSupabase({ tokenRows, prefRows });
  const service = createMobilePushService({
    serviceRoleConfigured: true, supabaseAdmin, webPushService: web, sleepImpl: async () => {},
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 'ticket-1' }] }) }),
  });
  const result = await service.dispatch(ADMIN_DISPATCH({ source: 'legacy_system', category: 'transactional' }));
  assert.equal(result.accepted, 1);
  assert.equal(webFetch, 0);
});

test('entrega web fallida (suscripción expirada) suma failed y no inventa receipt nativo', async () => {
  const web = {
    fetchEligible: async () => [WEB_ROW],
    sendEligible: async () => ({ sent: 1, accepted: 0, failed: 1 }),
  };
  const { supabaseAdmin, attempts, jobUpdates } = dispatchSupabase({ tokenRows: [], prefRows: [] });
  const service = createMobilePushService({
    serviceRoleConfigured: true, supabaseAdmin, webPushService: web,
    fetchImpl: async () => { throw new Error('no debe enviar Expo'); },
  });
  const result = await service.dispatch(ADMIN_DISPATCH());
  assert.equal(result.status, 'failed');
  assert.equal(result.accepted, 0);
  assert.equal(result.failed, 1);
  assert.equal(attempts.length, 0);
  assert.equal(jobUpdates.at(-1).status, 'failed');
  assert.equal(jobUpdates.at(-1).failed_count, 1);
});

test('sin mobile ni web elegibles el estado es no_tokens', async () => {
  const web = { fetchEligible: async () => [], sendEligible: async () => { throw new Error('no debe enviar'); } };
  const { supabaseAdmin } = dispatchSupabase({ tokenRows: [], prefRows: [] });
  const service = createMobilePushService({ serviceRoleConfigured: true, supabaseAdmin, webPushService: web, fetchImpl: async () => { throw new Error('no'); } });
  const result = await service.dispatch(ADMIN_DISPATCH());
  assert.equal(result.status, 'no_tokens');
  assert.equal(result.sent, 0);
});

test('countEligibleWebDevices es 0 sin transporte y devuelve el conteo con él', async () => {
  const none = createMobilePushService({ serviceRoleConfigured: true, supabaseAdmin: {} });
  assert.equal(await none.countEligibleWebDevices(['user-1'], 'marketing'), 0);
  const withWeb = createMobilePushService({ serviceRoleConfigured: true, supabaseAdmin: {}, webPushService: { fetchEligible: async () => [{ id: 1 }, { id: 2 }] } });
  assert.equal(await withWeb.countEligibleWebDevices(['user-1'], 'marketing'), 2);
});
