import {readQaManualPaymentChoice,withQaManualBooking} from './miSedeManualPayments.js';
import { assertReservaNotClassOccurrencePg } from './clases/classBookingGuard.js';
import {hasCheckoutQuote,checkoutQuoteParameters,assertOptionalCheckoutPriceQuote,checkoutQuoteRejection} from './checkoutPriceQuote.js';
import { assertOutboundDeliveryEnabled } from './backendRuntime.js';
import { classifyReservaWriteError } from '../routes/partidos.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { quoteReservaPrice, assertClientPrecioMatchesQuote } from './pricing/quoteReservaPrice.js';
import { applyMembresiaBenefitsToQuote } from './membresiasDomain.js';
import { normalizeStripeCurrency, toStripeMinorUnits } from './stripe/stripeAmount.js';
import { createReservaReleaseToken } from './reservaReleaseToken.js';
import { randomBytes } from 'node:crypto';
import { encryptPaymentSecret, connectionAad } from './paymentConnections.js';
import { resolvePaymentRouteForCheckout, assertStripeConnectWebhookSecret, stripeAccountRequestOptions } from './paymentCheckoutRouting.js';
import {
  ensureReservaPendienteParaMpPg,
  normalizeCrearPreferenciaReservaInput,
  persistMercadoPagoPreferencePg,
  persistStripeCheckoutSessionPg,
} from '../routes/reservaPendienteMp.js';

const owner = { id: 'server-authenticated-user', email: 'test@example.invalid' };
const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('function normalizePaymentExtras('), source.indexOf('function computePartidoDeadlineCancel('));

function database({ benefits = null, basePrice = 100 } = {}) {
  const reads = [];
  const tables = {
    sedes: [{ id: 7, nombre: 'Fixture court', moneda: 'USD', precio_90min: basePrice }],
    sede_extras: [{ id: 9, sede_id: 7, nombre: 'Fixture extra', precio: 10, precio_moneda: 'USD', activo: true, aprobado_super: true }],
    franjas_precio: [], sedes_duraciones: [], surge_config: [],
    membresias_sede: benefits ? [{ id: 4, sede_id: 7, user_id: owner.id, estado: 'activa', inicio: '2026-01-01', vencimiento: '2099-01-01', plan_id: 3 }] : [],
    membresia_planes: benefits ? [{ id: 3, sede_id: 7, beneficios: benefits }] : [],
    membresia_usos_reserva: [],
  };
  return {
    reads,tables,
    from(table) {
      assert.ok(table in tables, `unexpected table: ${table}`);
      let rows = tables[table];
      const result = () => ({ data: rows, error: null, count: rows.length });
      const query = {
        select() { return query; }, order() { return query; }, limit() { return query; }, or() { return query; },
        eq(field, value) { reads.push({ table, field, value }); rows = rows.filter(row => row[field] === value); return query; },
        in(field, values) { rows = rows.filter(row => values.includes(row[field])); return query; },
        maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
        then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return query;
    },
  };
}

async function quote(options = {}, db = database()) {
  return quoteReservaPrice(db, { sedeId: 7, deporte: 'padbol', duracionMinutos: 90, userId: owner.id, ...options });
}

test('server quote charges 100 for a court priced 100 and preserves pricing/snapshot contracts', async () => {
  const result = await quote({ fee: 3, precio: 103, pricing: { base: 1, fee: 999, total: 1 } });
  assert.deepEqual(result.pricing, { base: 100, fee: 0, extrasSubtotal: 0, total: 100 });
  assert.equal(result.pricing_snapshot.fee, 0);
  assert.equal(result.pricing_snapshot.total, 100);
  assert.equal(result.moneda, 'USD');
});

test('extras use stored prices and quantities, without charging the old 3%', async () => {
  const result = await quote({ extras: [{ id: 9, cantidad: 2, precio: 0.01, nombre: 'forged name' }] });
  assert.deepEqual(result.pricing, { base: 100, fee: 0, extrasSubtotal: 20, total: 120 });
  assert.equal(result.extras[0].precio, 10);
  assert.equal(result.extras[0].nombre, 'Fixture extra');
});

test('membership discount keeps its benefit and also pays zero player fee', async () => {
  const result = await quote({ extras: [{ id: 9, cantidad: 2 }] }, database({ benefits: { descuento_porcentual: 10 } }));
  assert.deepEqual(result.pricing, { base: 90, fee: 0, extrasSubtotal: 20, total: 110 });
  assert.equal(result.membresia.descuento_monto, 10);
});

test('included membership reservation charges only optional extras', async () => {
  const result = await quote({ extras: [{ id: 9, cantidad: 2 }] }, database({ benefits: { reservas_incluidas_por_periodo: 1 } }));
  assert.deepEqual(result.pricing, { base: 0, fee: 0, extrasSubtotal: 20, total: 20 });
  assert.equal(result.membresia.reserva_incluida, true);
});

test('membership domain default cannot reintroduce a 3% fee', () => {
  const result = applyMembresiaBenefitsToQuote({ base: 100, extrasSubtotal: 20, beneficios: {} });
  assert.equal(result.fee, 0);
  assert.equal(result.total, 120);
});

function checkoutFixture({ provider, authenticated = true, confirmed = false, wrongOwner = false, basePrice = 100, outboundDeliveryEnabled = true, releaseTokenSecret = 'fixture-release-secret', paymentMode='stripe', pendingImpl=null,providerError=null,manualPolicy=null, paymentConnections=[], env={}, runtime: runtimeOption=null, stripeClient: platformStripeClient, stripeConnectTestClient=null, refreshPaymentConnection: refreshImpl=async()=>({refreshed:false}) } = {}) {
  const db = database({ basePrice });
  const providerRequests = [];
  const providerOptions = [];
  const mpClients = [];
  const runtime = runtimeOption || { outboundDeliveryEnabled };
  let sedeTokenReads = 0;
  const saved = [];
  const freeConfirmCalls = [];
  let handler;
  const pgPool = {
    async query(sql, params) {
      if (/FROM public\.payment_connections/.test(sql)) return { rows: paymentConnections };
      if (/SELECT metodo_pago/.test(sql)) return { rows: [{ metodo_pago: paymentMode, moneda: 'USD',pago_manual_instrucciones:'El pago se realiza en la sede.' }] };
      // This ordinary-checkout fixture has no additive class-occurrence schema.
      if (/SELECT to_regclass\('public.clases_ocurrencias'\)/.test(sql)) return { rows: [{ relation: null }] };
      if (/SELECT id, estado, pago_estado, user_id, email FROM reservas/.test(sql)) {
        return { rows: [{ id: 42, estado: confirmed ? 'confirmada' : 'pendiente', pago_estado: confirmed ? 'pagado' : 'pendiente', user_id: wrongOwner ? 'other-user' : owner.id, email: wrongOwner ? 'other@example.invalid' : owner.email }] };
      }
      if (/SELECT id, sede, fecha::text AS fecha, hora::text AS hora, cancha::text AS cancha, estado/.test(sql)) {
        return { rows: [{ id: 42, sede: 'Fixture court', fecha: '2026-10-06', hora: '12:00', cancha: '1', estado: 'pendiente' }] };
      }
      if (/UPDATE reservas/.test(sql)) { saved.push({ sql, params }); return { rows: [] }; }
      throw new Error(`unexpected fixture SQL: ${sql}`);
    },
  };
  const auth = async () => authenticated ? { user: owner } : { user: null, status: 401, error: 'Unauthorized' };
  const context = { readQaManualPaymentChoice:manualPolicy?async()=>manualPolicy:readQaManualPaymentChoice,withQaManualBooking:manualPolicy?async(pool,args,create)=>create(pool,manualPolicy):withQaManualBooking,
    app: { post(_path, _limiter, callback) { handler = callback; } }, paymentsRateLimit() {},
    assertReservaNotClassOccurrencePg,
    supabaseAdmin: db, SUPABASE_SERVICE_ROLE_KEY: 'fixture-only-present', pgPool,
    quoteReservaPrice, assertClientPrecioMatchesQuote, normalizeCrearPreferenciaReservaInput,hasCheckoutQuote,checkoutQuoteParameters,assertOptionalCheckoutPriceQuote,checkoutQuoteRejection,
    classifyReservaWriteError, assertOutboundDeliveryEnabled, runtime,
    confirmReservaGratuita: async (args) => { freeConfirmCalls.push(args); return { free_booking: true, reserva_id: 123 }; },
    ensureReservaPendienteParaMpPg: pendingImpl||ensureReservaPendienteParaMpPg, persistMercadoPagoPreferencePg, persistStripeCheckoutSessionPg,
    normalizeStripeCurrency, toStripeMinorUnits,
    createReservaReleaseToken, RESERVA_RELEASE_TOKEN_SECRET: releaseTokenSecret,
    RESERVA_RELEASE_TOKEN_TTL_SECONDS: 900,
    getAuthenticatedUser: auth,
    requireAuthenticatedUser: async (_req, res) => { const result = await auth(); if (!result.user) res.status(401).json({ error: 'Unauthorized' }); return result.user; },
    parsePositiveInt: value => Number.parseInt(value, 10) || null,
    registerMembresiaUsoIncluidaIfNeeded: async () => {},
    mpClient: {}, MercadoPagoConfig: class {},
    fetchSedeMpCredentialsPg: async () => { sedeTokenReads += 1; return { mp_access_token: 'fixture-only-present' }; },
    resolvePaymentRouteForCheckout, assertStripeConnectWebhookSecret, stripeAccountRequestOptions, refreshPaymentConnection: refreshImpl,
    MercadoPagoConfig: class { constructor(options){ this.accessToken=options?.accessToken||''; this.options=options||{}; mpClients.push(this); } },
    Preference: class { constructor(client){ this.client=client; } async create(request) { providerRequests.push(request);if(providerError)throw providerError;return { id: 'fixture-mp-id', init_point: 'https://fixture.invalid/checkout' }; } },
    stripeConnectTestClient, stripeClient: platformStripeClient === undefined ? { checkout: { sessions: { async create(request, options) { providerRequests.push(request); providerOptions.push(options);if(providerError)throw providerError;return { id: 'fixture-stripe-id', url: 'https://fixture.invalid/checkout' }; } } } } : platformStripeClient,
    FRONTEND_URL: 'https://fixture.invalid', process: { env },
    console: { log() {}, warn() {}, error() {} },
    logCrearPreferenciaError() {}, summarizeError: error => ({ message: error.message }), serializeRawErrorForLog: error => ({ message: error.message }),
    crearPreferenciaSupabaseLogActive: false, crearPreferenciaSupabaseLogSeq: 0,
  };
  const path = provider === 'mp' ? '/api/crear-preferencia' : '/api/crear-pago-stripe';
  const start = source.indexOf(`app.post('${path}',`);
  assert.ok(start >= 0);
  const end = source.indexOf('\n});', start) + '\n});'.length;
  vm.runInNewContext(helpers + '\n' + source.slice(start, end), context);
  return { handler, providerRequests, providerOptions, mpClients, getSedeTokenReads:()=>sedeTokenReads, saved, db, freeConfirmCalls,pgPool,setPaymentMode:value=>{paymentMode=value;} };
}

function response() {
  return { statusCode: 200, headersSent: false, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; this.headersSent = true; return this; } };
}

for (const provider of ['mp', 'stripe']) {
  test(`${provider} installed client can send old total 10300 while provider receives 10000`, async () => {
    const fixture = checkoutFixture({ provider, basePrice: 10000 });
    const res = response();
    await fixture.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 10300, reservaData: { reserva_id: 42, platform_fee: 300 } } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.precio_esperado, 10000);
    assert.equal(res.body.pricing.fee, 0);
    const items = provider === 'mp' ? fixture.providerRequests[0].body.items : fixture.providerRequests[0].line_items;
    assert.equal(items.length, 1);
    assert.equal(provider === 'mp' ? items[0].unit_price : items[0].price_data.unit_amount / 100, 10000);
  });

  for (const extras of [[], [{ id: 9, cantidad: 2, precio: 0.01 }]]) {
    test(`${provider} route uses server quote for provider and pending reservation, extras=${extras.length}`, async () => {
      const fixture = checkoutFixture({ provider });
      const total = extras.length ? 120 : 100;
      const res = response();
      await fixture.handler({ body: {
        titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 1, extras,
        pricing: { base: 1, fee: 999, total: 1 }, user_id: 'forged-user',
        reservaData: { reserva_id: 42, user_id: 'forged-user', precio: 1, precio_base: 1, platform_fee: 999 },
      } }, res);
      // With extras, 1 exceeds the existing mismatch tolerance: retry using the old-client amount.
      if (extras.length) {
        assert.equal(res.statusCode, 400);
        assert.equal(fixture.providerRequests.length, 0);
        const retry = response();
        await fixture.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 124, extras, pricing: { base: 1, fee: 999, total: 1 }, reservaData: { reserva_id: 42, user_id: 'forged-user', platform_fee: 999 } } }, retry);
        Object.assign(res, retry);
      }
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.precio_esperado, total);
      assert.equal(res.body.pricing.fee, 0);
      assert.equal(fixture.providerRequests.length, 1);
      const items = provider === 'mp' ? fixture.providerRequests[0].body.items : fixture.providerRequests[0].line_items;
      assert.equal(items.length, 1 + extras.length);
      const providerTotal = items.reduce((sum, item) => sum + item.quantity * (provider === 'mp' ? item.unit_price : item.price_data.unit_amount / 100), 0);
      assert.equal(providerTotal, total);
      assert.doesNotMatch(JSON.stringify(items), /3%|comisi[oó]n/i);
      const pricingWrite = fixture.saved.find(call => /pricing_snapshot/.test(call.sql));
      assert.ok(pricingWrite);
      assert.equal(pricingWrite.params[1], total);
      assert.equal(pricingWrite.params[2], total);
      assert.equal(JSON.parse(pricingWrite.params[4]).fee, 0);
      assert.equal(pricingWrite.params[5], owner.id);
    });
  }

  test(`${provider} unauthenticated request creates no preference or reservation write`, async () => {
    const fixture = checkoutFixture({ provider, authenticated: false });
    const res = response();
    await fixture.handler({ body: { titulo: 'Fixture booking', sedeId: 7 } }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(fixture.providerRequests.length, 0);
    assert.equal(fixture.saved.length, 0);
  });

  for (const [option, expected] of [['confirmed', 409], ['wrongOwner', 403]]) {
    test(`${provider} preserves ${option} reservation protection`, async () => {
      const fixture = checkoutFixture({ provider, [option]: true });
      const res = response();
      await fixture.handler({ body: { titulo: 'Fixture booking', sedeId: 7, precio: 103, reservaData: { reserva_id: 42 } } }, res);
      assert.equal(res.statusCode, expected);
      assert.equal(fixture.providerRequests.length, 0);
      assert.equal(fixture.saved.length, 0);
    });
  }
}

test('provider builders never add a player commission even with stale fee input', () => {
  const result = vm.runInNewContext(helpers + `\n({mp:buildMercadoPagoItems({titulo:'Fixture',moneda:'USD',pricing:{base:100,fee:3}}),stripe:buildStripeLineItems({titulo:'Fixture',moneda:'USD',pricing:{base:100,fee:3}})})`, { normalizeStripeCurrency, toStripeMinorUnits });
  assert.equal(result.mp.length, 1);
  assert.equal(result.mp[0].unit_price, 100);
  assert.equal(result.stripe.length, 1);
  assert.equal(result.stripe[0].price_data.unit_amount, 10000);
});

test('legacy compatibility does not accept an unrelated or substantially underpriced total', () => {
  assert.doesNotThrow(() => assertClientPrecioMatchesQuote(10300, 10000));
  assert.doesNotThrow(() => assertClientPrecioMatchesQuote(10000, 10000));
  assert.throws(() => assertClientPrecioMatchesQuote(10700, 10000), error => error.status === 400);
  assert.throws(() => assertClientPrecioMatchesQuote(1, 10000), error => error.status === 400);
});

test('actual MP route handles server-price0 in QA without outbound/payment secrets or any provider',async()=>{
  const f=checkoutFixture({provider:'mp',basePrice:0,outboundDeliveryEnabled:false,releaseTokenSecret:null});
  const res=response();
  await f.handler({body:{titulo:'QA free',sedeId:7,precio:0,reservaData:{fecha:'2099-11-20',hora:'18:00',cancha:1,duracion:90,user_id:'forged'}}},res);
  assert.equal(res.statusCode,201);assert.equal(res.body.free_booking,true);
  assert.equal(f.providerRequests.length,0);assert.equal(f.saved.length,0);
  assert.equal(f.freeConfirmCalls.length,1);assert.equal(f.freeConfirmCalls[0].user.id,owner.id);
  assert.equal(f.freeConfirmCalls[0].quote.total,0);
});
test('actual MP route keeps paid QA checkout disabled before persistence or provider calls',async()=>{
  const f=checkoutFixture({provider:'mp',basePrice:100,outboundDeliveryEnabled:false});
  const res=response();await f.handler({body:{titulo:'QA paid blocked',sedeId:7,precio:100,reservaData:{reserva_id:42}}},res);
  assert.equal(res.statusCode,503);assert.equal(f.providerRequests.length,0);assert.equal(f.saved.length,0);assert.equal(f.freeConfirmCalls.length,0);
});

test('confirmación estricta exige el importe exacto sin aceptar tolerancia ni tarifa anterior',()=>{
  assert.doesNotThrow(()=>assertClientPrecioMatchesQuote(10000,10000,undefined,{strict:true}));
  for(const amount of [null,10001,10300]) assert.throws(()=>assertClientPrecioMatchesQuote(amount,10000,undefined,{strict:true}),error=>error.status===400&&error.serverTotal===10000);
});

test('legacy price parsing remains unchanged while v2 compares numeric decimals exactly', () => {
 assert.doesNotThrow(()=>assertClientPrecioMatchesQuote(123.45,12345,0));
 assert.doesNotThrow(()=>assertClientPrecioMatchesQuote(123.45,123.45,0,{strict:true}));
 assert.throws(()=>assertClientPrecioMatchesQuote(123.45,12345,0,{strict:true}),{status:400});
});


const PROBE_KEY = randomBytes(32);
const connectionEnv = (extra = {}) => ({
  PAYMENT_CONNECTIONS_ENABLED: 'true', PAYMENT_CONNECTIONS_ENCRYPTION_KEY: PROBE_KEY.toString('hex'),
  PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST: 'https://padbol-match-dev-juanpi.vercel.app',
  MERCADOPAGO_CONNECT_CLIENT_ID: 'fixture-mp-client', MERCADOPAGO_CONNECT_CLIENT_SECRET: 'fixture-mp-secret',
  MERCADOPAGO_CONNECT_REDIRECT_URI: 'https://padbol-match-dev-juanpi.vercel.app/api/payments/connections/mercadopago/callback',
  STRIPE_CONNECT_CLIENT_ID: 'ca_fixture', STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_fixture',
  STRIPE_CONNECT_REDIRECT_URI: 'https://padbol-match-dev-juanpi.vercel.app/api/payments/connections/stripe/callback',
  MERCADOPAGO_WEBHOOK_SECRET: 'mp-webhook-secret', ...extra,
});
const mpConnection = (overrides = {}) => {
  const environment = overrides.environment || 'live';
  return {
    sede_id: 7, provider: 'mercadopago', environment, provider_account_id: 'seller-42', status: 'connected',
    capabilities: { site_id: 'MLA' }, token_enc: encryptPaymentSecret('oauth-seller-token', {
      key: PROBE_KEY, aad: connectionAad({ sedeId: 7, provider: 'mercadopago', environment, accountId: 'seller-42', purpose: 'access' }),
    }), token_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
};
const stripeConnection = (overrides = {}) => ({
  sede_id: 7, provider: 'stripe', environment: 'live', provider_account_id: 'acct_42', status: 'connected',
  capabilities: { charges_enabled: true, payouts_enabled: true, card_payments: 'active', transfers: 'active' }, token_enc: null,
  ...overrides,
});

test('R2 Stripe OAuth checkout is blocked outside the allowed QA runtime without legacy fallback', async () => {
  const f = checkoutFixture({ provider: 'stripe', paymentConnections: [stripeConnection({ environment: 'test' })], runtime: { staging: false, outboundDeliveryEnabled: true }, env: connectionEnv({ STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-secret' }) });
  const res = response();
  await f.handler({ body: {
    titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100,
    stripeAccount: 'acct_client', stripe_account_id: 'acct_client', reservaData: { reserva_id: 42 },
  } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(f.providerRequests.length, 0);
  assert.equal(f.saved.length, 0);
});

test('QA720 Stripe OAuth checkout refuses to create a reservation when the Connect webhook secret is missing', async () => {
  const f = checkoutFixture({ provider: 'stripe', paymentConnections: [stripeConnection({ environment: 'test' })], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv() });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(f.providerRequests.length, 0);
  assert.equal(f.saved.length, 0);
});

test('QA720 Stripe OAuth checkout fails closed for a revoked row without platform fallback', async () => {
  const f = checkoutFixture({ provider: 'stripe', paymentConnections: [{ ...stripeConnection({ environment: 'test' }), status: 'revoked' }], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv({ STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-secret' }) });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(f.providerRequests.length, 0);
  assert.equal(f.saved.length, 0);
});

test('QA720 MP OAuth checkout uses the decrypted seller token and does not read the legacy platform token', async () => {
  const f = checkoutFixture({ provider: 'mp', paymentConnections: [mpConnection({ environment: 'test' })], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv() });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(f.mpClients[0].accessToken, 'oauth-seller-token');
  assert.equal(f.getSedeTokenReads(), 0);
  assert.equal(f.providerRequests.length, 1);
});

test('QA720 MP OAuth checkout fails closed for a revoked row without using platform credentials', async () => {
  const f = checkoutFixture({ provider: 'mp', paymentConnections: [{ ...mpConnection({ environment: 'test' }), status: 'revoked' }], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv() });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(f.providerRequests.length, 0);
  assert.equal(f.saved.length, 0);
  assert.equal(f.getSedeTokenReads(), 0);
});


test('QA720 Stripe OAuth checkout uses the QA test secret client and skips the legacy manual method guard', async () => {
  const connectRequests = [];
  const connectClient = { checkout: { sessions: { async create(request, options) {
    connectRequests.push({ request, options });
    return { id: 'fixture-stripe-connect-id', url: 'https://fixture.invalid/connect-checkout' };
  } } } };
  const f = checkoutFixture({
    provider: 'stripe', paymentMode: 'manual', paymentConnections: [stripeConnection({ environment: 'test' })],
    env: connectionEnv({ STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-secret', STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_fixture' }),
    runtime: { staging: true, outboundDeliveryEnabled: true }, stripeClient: null, stripeConnectTestClient: connectClient,
  });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, stripeAccount: 'acct_client', stripe_account_id: 'acct_client', reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(connectRequests[0].options, { stripeAccount: 'acct_42' });
  assert.equal(connectRequests[0].request.metadata.stripe_account_id, 'acct_42');
  assert.notEqual(connectRequests[0].request.metadata.stripe_account_id, 'acct_client');
  assert.equal(f.providerRequests.length, 0);
});

test('QA720 MP OAuth checkout honors an explicit online provider choice despite the legacy manual method', async () => {
  const f = checkoutFixture({ provider: 'mp', paymentMode: 'manual', paymentConnections: [mpConnection({ environment: 'test' })], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv() });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, payment_provider: 'mercadopago', reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(f.mpClients[0].accessToken, 'oauth-seller-token');
  assert.equal(f.providerRequests.length, 1);
});

test('QA720 MP OAuth checkout without an explicit online choice keeps the venue manual flow and never charges the connected account', async () => {
  const f = checkoutFixture({ provider: 'mp', paymentMode: 'manual', paymentConnections: [mpConnection({ environment: 'test' })], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv() });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.manual_payment, true);
  assert.equal(f.providerRequests.length, 0);
  assert.equal(f.getSedeTokenReads(), 0);
});


test('R2 checkout with an OAuth row is blocked when the feature flag is OFF, without legacy fallback', async () => {
  const f = checkoutFixture({ provider: 'stripe', paymentConnections: [stripeConnection({ environment: 'test' })], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv({ PAYMENT_CONNECTIONS_ENABLED: 'false', STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-secret' }) });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(f.providerRequests.length, 0);
  assert.equal(f.saved.length, 0);
});

test('R2 MP OAuth checkout refuses to create a reservation or call the SDK without MERCADOPAGO_WEBHOOK_SECRET', async () => {
  const f = checkoutFixture({ provider: 'mp', paymentConnections: [mpConnection({ environment: 'test' })], runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv({ MERCADOPAGO_WEBHOOK_SECRET: '' }) });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, payment_provider: 'mercadopago', reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(f.providerRequests.length, 0);
  assert.equal(f.saved.length, 0);
  assert.equal(f.getSedeTokenReads(), 0);
});


test('R2 MP checkout renews an expired OAuth token with the exact venue sedeId before the provider call', async () => {
  const connections = [mpConnection({ environment: 'test', token_expires_at: new Date(Date.now() - 1000).toISOString() })];
  const refreshCalls = [];
  const refreshImpl = async (_pool, args) => {
    refreshCalls.push(args);
    connections[0].token_enc = encryptPaymentSecret('rotated-seller-token', {
      key: PROBE_KEY, aad: connectionAad({ sedeId: 7, provider: 'mercadopago', environment: 'test', accountId: 'seller-42', purpose: 'access' }),
    });
    connections[0].token_expires_at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    return { refreshed: true };
  };
  const f = checkoutFixture({
    provider: 'mp', paymentMode: 'mercadopago', paymentConnections: connections,
    runtime: { staging: true, outboundDeliveryEnabled: true }, env: connectionEnv(), refreshPaymentConnection: refreshImpl,
  });
  const res = response();
  await f.handler({ body: { titulo: 'Fixture booking', sedeId: 7, moneda: 'USD', precio: 100, payment_provider: 'mercadopago', reservaData: { reserva_id: 42 } } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(refreshCalls.length, 1);
  assert.equal(refreshCalls[0].sedeId, 7);
  assert.equal(refreshCalls[0].provider, 'mercadopago');
  assert.equal(refreshCalls[0].accountId, 'seller-42');
  assert.equal(refreshCalls[0].environment, 'test');
  assert.equal(f.mpClients[0].accessToken, 'rotated-seller-token');
  assert.equal(f.providerRequests.length, 1);
});

export {checkoutFixture,response};
