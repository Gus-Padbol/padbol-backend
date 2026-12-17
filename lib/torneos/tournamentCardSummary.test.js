import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {buildCardSummary, decorateTournamentCardSummaries} from './tournamentCardSummary.js';

test('card summary uses only validated public price/count/capacity fields and never private config', () => {
  const summary = buildCardSummary({
    teams_count: 3,
    matches_count: 5,
    cupos_maximos: '8',
    cantidad_equipos: 16,
    inscripcion_monto: '1200.50',
    costo_inscripcion: '999',
    inscripcion_moneda: 'usd',
    sede_moneda: 'ARS',
    es_prueba: true,
    jugadores: [{email: 'private@example.invalid'}],
    configuracion_qa: {secret: true},
  });
  assert.deepEqual(summary, {
    teams_count: 3,
    matches_count: 5,
    teams_capacity: 8,
    registration_amount: 1200.5,
    currency: 'USD',
  });
  assert.deepEqual(Object.keys(summary).sort(), ['currency', 'matches_count', 'registration_amount', 'teams_capacity', 'teams_count']);
  assert.equal(JSON.stringify(summary).includes('private'), false);
  assert.equal(JSON.stringify(summary).includes('secret'), false);
});

test('null/empty/undefined counts stay null; only real persisted 0 becomes 0; capacity comes only from cupos_maximos', () => {
  assert.deepEqual(buildCardSummary({teams_count: null, matches_count: '', cupos_maximos: null, cantidad_equipos: 16}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: null, currency: null,
  });
  assert.deepEqual(buildCardSummary({teams_count: undefined, matches_count: undefined, cupos_maximos: undefined}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: null, currency: null,
  });
  assert.deepEqual(buildCardSummary({teams_count: 0, matches_count: 0, cupos_maximos: 0}), {
    teams_count: 0, matches_count: 0, teams_capacity: null, registration_amount: null, currency: null,
  });
  assert.equal(buildCardSummary({cupos_maximos: -1}).teams_capacity, null);
  assert.equal(buildCardSummary({cupos_maximos: 'abc'}).teams_capacity, null);
});

test('card summary treats absent/legacy/invalid amounts and currencies as unknown, respecting authority', () => {
  assert.deepEqual(buildCardSummary({inscripcion_monto: 0, inscripcion_moneda: 'ARS'}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: 0, currency: 'ARS',
  });
  assert.deepEqual(buildCardSummary({inscripcion_monto: null, costo_inscripcion: '900', sede_moneda: 'EUR'}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: 900, currency: 'EUR',
  });
  // Configured-but-invalid modern price is unknown; never fall back to legacy.
  assert.deepEqual(buildCardSummary({inscripcion_monto: 'abc', costo_inscripcion: 500, sede_moneda: 'USD'}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: null, currency: null,
  });
  // A CONFIGURED modern currency that is malformed must not fall back to the
  // venue currency as if valid. An ABSENT modern currency may use the venue.
  assert.deepEqual(buildCardSummary({inscripcion_monto: 500, inscripcion_moneda: 'not-iso', sede_moneda: 'USD'}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: 500, currency: null,
  });
  assert.deepEqual(buildCardSummary({inscripcion_monto: 500, inscripcion_moneda: '', sede_moneda: 'USD'}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: 500, currency: 'USD',
  });
  assert.deepEqual(buildCardSummary({inscripcion_monto: 500, inscripcion_moneda: null, sede_moneda: 'EUR'}), {
    teams_count: null, matches_count: null, teams_capacity: null, registration_amount: 500, currency: 'EUR',
  });
});

test('summary batch is one query for three rows and returns no private fields or unknown IDs', async () => {
  const calls = [];
  const pool = {query: async (sql, params) => {
    calls.push({sql, params});
    return {rows: [
      {id: 1, teams_count: 2, matches_count: 3, cupos_maximos: 8, inscripcion_monto: '100', costo_inscripcion: '0', inscripcion_moneda: 'ARS', sede_moneda: 'ARS'},
      {id: 2, teams_count: 0, matches_count: 1, cupos_maximos: null, inscripcion_monto: null, costo_inscripcion: '0', inscripcion_moneda: null, sede_moneda: 'USD'},
      {id: 3, teams_count: 4, matches_count: 2, cupos_maximos: 16, inscripcion_monto: '50', costo_inscripcion: '0', inscripcion_moneda: 'EUR', sede_moneda: 'EUR'},
    ]};
  }};
  const rows = [{id: 1, sede_id: 7, nombre: 'A'}, {id: 2, sede_id: 7, nombre: 'B'}, {id: 3, sede_id: 8, nombre: 'C'}];
  const out = await decorateTournamentCardSummaries(rows, {pool});
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, [[1, 2, 3]]);
  assert.match(calls[0].sql, /WHERE t\.id = ANY\(\$1::bigint\[\]\)/);
  assert.match(calls[0].sql, /t\.cupos_maximos/);
  assert.equal(out.length, 3);
  assert.equal(out[0].card_summary.teams_count, 2);
  assert.equal(out[0].card_summary.teams_capacity, 8);
  assert.equal(out[1].card_summary.registration_amount, 0);
  assert.equal(out[1].card_summary.currency, 'USD');
  assert.equal(out[2].card_summary.registration_amount, 50);
  assert.equal(JSON.stringify(out).includes('jugadores'), false);
  assert.equal(JSON.stringify(out).includes('configuracion_qa'), false);
  assert.equal(out[0].es_prueba, undefined);
});

test('summary query runs against the real schema shape and only authorized IDs', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table sedes(id bigint primary key, moneda text);
      create table torneos(id bigint primary key, sede_id bigint, cupos_maximos integer, cantidad_equipos integer, inscripcion_monto numeric, costo_inscripcion numeric default 0, inscripcion_moneda text default 'ARS');
      create table equipos(id bigint primary key, torneo_id bigint, inscripcion_estado text, cancelado_at timestamptz);
      create table partidos(id bigint primary key, torneo_id bigint);
      insert into sedes values (7,'USD'),(8,'EUR');
      insert into torneos(id,sede_id,cupos_maximos,cantidad_equipos,inscripcion_monto,inscripcion_moneda) values (1,7,8,16,1200,'USD'),(2,7,null,12,null,null),(3,8,4,8,0,'ARS');
      insert into equipos values (10,1,'confirmado',null),(11,1,'pendiente',null),(12,2,'retirado',null),(13,3,'confirmado',null),(14,1,'confirmado','2026-12-17T00:00:00Z');
      insert into partidos values (20,1),(21,1),(22,2),(23,3),(24,3);
    `);
    const visible = [{id: 1, sede_id: 7}, {id: 2, sede_id: 7}];
    const out = await decorateTournamentCardSummaries(visible, {pool: db});
    assert.deepEqual(out[0].card_summary, {teams_count: 2, matches_count: 2, teams_capacity: 8, registration_amount: 1200, currency: 'USD'});
    // Legacy cost 0 with no configured modern amount: only venue currency is
    // used; the persisted counts remain 1; capacity absent is null even though
    // cantidad_equipos=12 is configured.
    assert.deepEqual(out[1].card_summary, {teams_count: 1, matches_count: 1, teams_capacity: null, registration_amount: 0, currency: 'USD'});
    // ID 3 was not in the authorized row set and never enters the query/result.
    // Tournament 1 has one confirmed, one pending and one cancelled team;
    // the active card count excludes only the new cancellation marker.
    assert.equal(out[0].card_summary.teams_count, 2);
    // Tournament 2's only persisted team is retirado: it is still a persisted
    // row and still counted, matching the participants API's manage branch.
    assert.equal(out[1].card_summary.teams_count, 1);
    assert.equal(out.some((row) => Number(row.id) === 3), false);
  } finally {
    await db.close();
  }
});

test('optional summary failure or absent pool never makes the authorized list fail', async () => {
  const rows = [{id: 4, sede_id: 7}];
  const failing = {query: async () => { throw new Error('summary unavailable'); }};
  assert.deepEqual(await decorateTournamentCardSummaries(rows, {pool: failing}), rows);
  assert.deepEqual(await decorateTournamentCardSummaries(rows, {pool: null}), rows);
});
