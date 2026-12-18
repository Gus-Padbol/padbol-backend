import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  createPaymentConnectionStore,
  encryptPaymentSecret,
  newOAuthState,
  newPkcePair,
  PaymentConnectionError,
  readPaymentConnectionConfig,
  stateAad,
} from './paymentConnections.js';

const keyHex = 'b'.repeat(64);
const actorA = '11111111-1111-4111-8111-111111111111';
const actorB = '22222222-2222-4222-8222-222222222222';
const env = {
  BACKEND_RUNTIME_MODE: 'staging',
  PAYMENT_CONNECTIONS_ENABLED: 'true',
  PAYMENT_CONNECTIONS_ENCRYPTION_KEY: keyHex,
  PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST: 'https://backend.test',
  MERCADOPAGO_CONNECT_CLIENT_ID: 'mp-client-id',
  MERCADOPAGO_CONNECT_CLIENT_SECRET: 'mp-client-secret',
  MERCADOPAGO_CONNECT_REDIRECT_URI: 'https://backend.test/api/payments/connections/mercadopago/callback',
  STRIPE_CONNECT_CLIENT_ID: 'ca_synthetic_client',
  STRIPE_CONNECT_TEST_SECRET_KEY: 'sk_test_synthetic_platform_secret',
  STRIPE_CONNECT_REDIRECT_URI: 'https://backend.test/api/payments/connections/stripe/callback',
};

function serializedPool(db) {
  let tail = Promise.resolve();
  return {
    query: (...args) => {
      const next = tail.then(() => db.query(...args));
      tail = next.catch(() => {});
      return next;
    },
    connect: async () => {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const prior = tail;
      tail = prior.then(() => gate);
      await prior;
      return {
        query: (...args) => db.query(...args),
        release: () => { release(); },
      };
    },
  };
}

async function fixture() {
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated; create role service_role; create table public.sedes(id bigint primary key); insert into public.sedes values (4), (5);');
  await db.exec(await readFile('sql/candidates/20261218_payment_connections_oauth.sql', 'utf8'));
  await db.exec(await readFile('sql/candidates/20261218_payment_connection_lifecycle.sql', 'utf8'));
  return { db, config: readPaymentConnectionConfig(env), pool: serializedPool(db), store: createPaymentConnectionStore({ pool: serializedPool(db) }) };
}

async function seed(store, config, { actor = actorA, sede = 4, provider = 'mercadopago', now = new Date(), verifier = 'verifier_synthetic' } = {}) {
  const { state, hash } = newOAuthState();
  const pkce = newPkcePair();
  await store.createState({
    stateHash: hash,
    actorId: actor,
    sedeId: sede,
    provider,
    environment: 'test',
    verifier: { enc: encryptPaymentSecret(verifier || pkce.verifier, { key: config.key, aad: stateAad(hash, 'pkce') }) },
    now,
  });
  return { state, hash, verifier: verifier || pkce.verifier };
}

async function callback(store, config, hash, code = 'code_synthetic') {
  const enc = encryptPaymentSecret(code, { key: config.key, aad: stateAad(hash, 'code') });
  return store.acceptCallback({ stateHash: hash, provider: 'mercadopago', codeEnc: enc, errorCode: null });
}

const exchange = async () => ({
  provider: 'mercadopago',
  providerAccountId: 'account_synthetic',
  environment: 'test',
  capabilities: { site_id: 'MLA', country_id: 'AR' },
  accessToken: 'APP_USR-synthetic-access-token',
  refreshToken: 'APP_USR-synthetic-refresh-token',
  scope: 'read_write',
});

test('OAuth state stores an encrypted pending code, then complete validates and encrypts tokens at rest', async () => {
  const f = await fixture();
  try {
    const { hash } = await seed(f.store, f.config);
    assert.equal(await callback(f.store, f.config, hash), true);
    const pending = (await f.db.query('SELECT status, code_enc, pkce_verifier_enc FROM public.payment_connection_oauth_states WHERE state_hash=$1', [hash])).rows[0];
    assert.equal(pending.status, 'code_pending');
    assert.ok(pending.code_enc.startsWith('v1:'));
    assert.equal(pending.code_enc.includes('code_synthetic'), false);
    assert.equal(pending.pkce_verifier_enc.includes('verifier_synthetic'), false);

    const result = await f.store.completeState({
      stateHash: hash, sedeId: 4, provider: 'mercadopago', actorId: actorA, environment: 'test', config: f.config, exchange,
    });
    assert.equal(result.status, 'connected');
    const row = (await f.db.query('SELECT provider_account_id, status, token_enc, refresh_token_enc, environment FROM public.payment_connections WHERE sede_id=4')).rows[0];
    assert.equal(row.provider_account_id, 'account_synthetic');
    assert.equal(row.status, 'connected');
    assert.ok(row.token_enc.startsWith('v1:'));
    assert.ok(row.refresh_token_enc.startsWith('v1:'));
    assert.equal(row.token_enc.includes('APP_USR-synthetic-access-token'), false);
    assert.equal(row.refresh_token_enc.includes('APP_USR-synthetic-refresh-token'), false);
    assert.equal((await f.db.query('SELECT status, code_enc, pkce_verifier_enc FROM public.payment_connection_oauth_states WHERE state_hash=$1', [hash])).rows[0].status, 'consumed');
  } finally { await f.db.close(); }
});

test('state expiry and callback replay fail closed without overwriting a pending or used state', async () => {
  const f = await fixture();
  try {
    const oldNow = new Date(Date.now() - 20 * 60 * 1000);
    const expired = await seed(f.store, f.config, { now: oldNow });
    assert.equal(await callback(f.store, f.config, expired.hash), false);
    await assert.rejects(
      f.store.completeState({ stateHash: expired.hash, sedeId: 4, provider: 'mercadopago', actorId: actorA, environment: 'test', config: f.config, exchange }),
      error => error.code === 'STATE_EXPIRED_OR_USED',
    );

    const { hash } = await seed(f.store, f.config);
    assert.equal(await callback(f.store, f.config, hash), true);
    assert.equal(await callback(f.store, f.config, hash, 'second_code'), false);
    assert.equal((await f.db.query('SELECT status FROM public.payment_connection_oauth_states WHERE state_hash=$1', [hash])).rows[0].status, 'code_pending');
  } finally { await f.db.close(); }
});

test('complete rejects cross actor, cross sede and cross provider without consuming the legitimate state', async () => {
  const f = await fixture();
  try {
    const { hash } = await seed(f.store, f.config);
    assert.equal(await callback(f.store, f.config, hash), true);
    for (const input of [
      { actorId: actorB, sedeId: 4, provider: 'mercadopago' },
      { actorId: actorA, sedeId: 5, provider: 'mercadopago' },
      { actorId: actorA, sedeId: 4, provider: 'stripe' },
    ]) {
      await assert.rejects(
        f.store.completeState({ stateHash: hash, environment: 'test', config: f.config, exchange, ...input }),
        error => error.code === 'STATE_SCOPE_MISMATCH' && error.status === 403,
      );
    }
    assert.equal((await f.db.query('SELECT status FROM public.payment_connection_oauth_states WHERE state_hash=$1', [hash])).rows[0].status, 'code_pending');
    const ok = await f.store.completeState({ stateHash: hash, sedeId: 4, provider: 'mercadopago', actorId: actorA, environment: 'test', config: f.config, exchange });
    assert.equal(ok.status, 'connected');
  } finally { await f.db.close(); }
});

test('provider failure rolls back the connection and marks the state failed without persisting raw provider errors', async () => {
  const f = await fixture();
  try {
    const { hash } = await seed(f.store, f.config);
    assert.equal(await callback(f.store, f.config, hash), true);
    await assert.rejects(
      f.store.completeState({
        stateHash: hash, sedeId: 4, provider: 'mercadopago', actorId: actorA, environment: 'test', config: f.config,
        exchange: async () => { throw new PaymentConnectionError('PROVIDER_CAPABILITIES_INVALID', 409); },
      }),
      error => error.code === 'PROVIDER_CAPABILITIES_INVALID',
    );
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM public.payment_connections')).rows[0].n, 0);
    const state = (await f.db.query('SELECT status, error_code FROM public.payment_connection_oauth_states WHERE state_hash=$1', [hash])).rows[0];
    assert.equal(state.status, 'failed');
    assert.equal(state.error_code, 'PROVIDER_CAPABILITIES_INVALID');
    await assert.rejects(
      f.store.completeState({ stateHash: hash, sedeId: 4, provider: 'mercadopago', actorId: actorA, environment: 'test', config: f.config, exchange }),
      error => error.code === 'STATE_EXPIRED_OR_USED',
    );
  } finally { await f.db.close(); }
});

test('concurrent complete requests consume the state once and exchange the provider code once', async () => {
  const f = await fixture();
  try {
    const { hash } = await seed(f.store, f.config);
    assert.equal(await callback(f.store, f.config, hash), true);
    let exchanges = 0;
    const exchangeOnce = async () => { exchanges += 1; return exchange(); };
    const args = { stateHash: hash, sedeId: 4, provider: 'mercadopago', actorId: actorA, environment: 'test', config: f.config, exchange: exchangeOnce };
    const results = await Promise.allSettled([f.store.completeState(args), f.store.completeState(args)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    assert.equal(exchanges, 1);
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM public.payment_connections')).rows[0].n, 1);
  } finally { await f.db.close(); }
});

test('expired OAuth states are pruned and raw state values are never stored', async () => {
  const f = await fixture();
  try {
    const old = await seed(f.store, f.config, { now: new Date(Date.now() - 20 * 60 * 1000) });
    const fresh = await seed(f.store, f.config);
    const rows = await f.db.query('SELECT state_hash FROM public.payment_connection_oauth_states');
    assert.ok(rows.rows.length >= 2);
    assert.equal(rows.rows.some(row => row.state_hash === old.state || row.state_hash === fresh.state), false);
    const removed = await f.store.pruneExpiredStates();
    assert.ok(removed >= 1);
    const left = await f.db.query('SELECT state_hash FROM public.payment_connection_oauth_states');
    assert.equal(left.rows.some(row => row.state_hash === old.hash), false);
  } finally { await f.db.close(); }
});

test('migration grants payment tables only to service_role, not anon/authenticated', async () => {
  const f = await fixture();
  try {
    await f.db.exec('set role authenticated');
    await assert.rejects(f.db.query('SELECT count(*) FROM public.payment_connections'));
    await assert.rejects(f.db.query('SELECT count(*) FROM public.payment_connection_oauth_states'));
    await f.db.exec('reset role');
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM public.payment_connections')).rows[0].n, 0);
  } finally { await f.db.close(); }
});
