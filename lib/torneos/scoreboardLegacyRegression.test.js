import test from 'node:test';
import assert from 'node:assert/strict';
import * as ported from '../../utils/scoreboardLogic.js';
import * as prodLegacy from '../../test-references/scoreboardLogic.prodLegacy.js';
import { NAPOLI_GROUPS_POLICY } from '../../src/scoreboard/napoliScoringPolicy.js';
import { torneosPlayerEnvironment } from './torneosPlayerProductionPort.js';

const stripVolatile = (row) => {
  const copy = structuredClone(row);
  delete copy.updated_at;
  return copy;
};
const legacyRow = (extra = {}) => ({
  id: 1, torneo_id: 57, partido_torneo_id: 9, estado: 'en_curso', saque_actual: 'A',
  score_a: 0, score_b: 0, games_a: 0, games_b: 0, sets_a: 0, sets_b: 0,
  historial_sets: [], historial_puntos: [], es_tiebreak: false,
  equipo_a_jugadores: [{ nombre: 'A1' }], equipo_b_jugadores: [{ nombre: 'B1' }],
  jersey_a1: 7, jersey_a2: 8, jersey_a3: 9, jersey_a4: 10,
  jersey_b1: 11, jersey_b2: 12, jersey_b3: 13, jersey_b4: 14,
  ...extra,
});

test('Prod Nations/scoreboard legacy scoring is unchanged when casual gate/policy is absent', () => {
  const scenarios = [
    legacyRow({ estado: 'pendiente' }),
    legacyRow({ games_a: 5, games_b: 3, score_a: 40, score_b: 0 }),
    legacyRow({ es_tiebreak: true, games_a: 6, games_b: 6, score_a: 5, score_b: 4 }),
    legacyRow({ sets_a: 1, sets_b: 1, historial_sets: [{ set: 1, a: 6, b: 3 }, { set: 2, a: 3, b: 6 }], games_a: 0, games_b: 0 }),
  ];
  for (const initial of scenarios) {
    const a = structuredClone(initial), b = structuredClone(initial);
    ported.registrarPunto(a, 'A', NAPOLI_GROUPS_POLICY);
    prodLegacy.registrarPunto(b, 'A', NAPOLI_GROUPS_POLICY);
    assert.deepEqual(stripVolatile(a), stripVolatile(b));
  }
});

test('Prod Nations super tie-break/walkover and enrichPartidoResponse keep lineup/privacy behavior', () => {
  const superState = legacyRow({
    sets_a: 1, sets_b: 1,
    historial_sets: [{ set: 1, a: 6, b: 3 }, { set: 2, a: 3, b: 6 }],
    games_a: 0, games_b: 0,
  });
  const a = structuredClone(superState), b = structuredClone(superState);
  ported.registrarPunto(a, 'B', NAPOLI_GROUPS_POLICY);
  prodLegacy.registrarPunto(b, 'B', NAPOLI_GROUPS_POLICY);
  assert.deepEqual(stripVolatile(a), stripVolatile(b));
  for (const status of ['unavailable', 'current', 'unknown']) {
    const row = legacyRow({ nations_lineup_status: status });
    const pa = ported.enrichPartidoResponse(row, { sedeNombre: 'Sede' }, NAPOLI_GROUPS_POLICY);
    const pb = prodLegacy.enrichPartidoResponse(row, { sedeNombre: 'Sede' }, NAPOLI_GROUPS_POLICY);
    assert.deepEqual(pa, pb);
  }
  // Gate OFF must never activate the new casual scoring path for legacy tournament rows.
  assert.equal(torneosPlayerEnvironment({mode: 'production', staging: false}, {}), 'legacy');
});
