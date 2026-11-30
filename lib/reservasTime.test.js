import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeHoraInicioReserva,
  computeHoraFinDesdeDuracion,
  resolveHoraInicioYFinReserva,
  reservaLegacyHoraText,
} from '../utils/reservasTime.js';

// Table-driven cases: [input, expected]
const startCases = [
  ['18:00', '18:00'],
  ['  18:00 - 19:30  ', '18:00'],
  ['23:59 - 01:00', '23:59'],
  ['', ''],
  [null, ''],
  [undefined, ''],
  ['   ', ''],
];

test('normalizeHoraInicioReserva: start, range and empty handling', () => {
  for (const [raw, expected] of startCases) {
    assert.equal(normalizeHoraInicioReserva(raw), expected, `raw=${JSON.stringify(raw)}`);
  }
  // extra assertions: truncation to HH:MM and first-segment trim
  assert.equal(normalizeHoraInicioReserva('18:00:00'), '18:00');
  assert.equal(normalizeHoraInicioReserva('18:00 -  19:30'), '18:00');
});

const endCases = [
  ['18:00', undefined, '19:30'], // default 90 min
  ['18:00', 60, '19:00'],        // custom 60 min
  ['23:30', 90, '01:00'],        // midnight rollover
  ['23:45', 60, '00:45'],        // midnight rollover with minutes
  ['', 90, null],                // no start -> null
  [null, 90, null],              // null start -> null
];

test('computeHoraFinDesdeDuracion: default 90, custom 60, midnight, no-start', () => {
  for (const [inicio, dur, expected] of endCases) {
    assert.equal(computeHoraFinDesdeDuracion(inicio, dur), expected, `inicio=${JSON.stringify(inicio)} dur=${JSON.stringify(dur)}`);
  }
});

test('resolveHoraInicioYFinReserva: explicit end preferred, else calculated', () => {
  const explicit = resolveHoraInicioYFinReserva({
    hora: '18:00 - 19:00', hora_fin: '20:15', duracion_minutos: 60,
  });
  assert.deepEqual(explicit, { hora_inicio: '18:00', hora_fin: '20:15', duracion_minutos: 60 });

  const calculated = resolveHoraInicioYFinReserva({ hora: '23:30', duracion_minutos: 90 });
  assert.deepEqual(calculated, { hora_inicio: '23:30', hora_fin: '01:00', duracion_minutos: 90 });

  const defaults = resolveHoraInicioYFinReserva({ hora: '18:00' });
  assert.deepEqual(defaults, { hora_inicio: '18:00', hora_fin: '19:30', duracion_minutos: 90 });

  const empty = resolveHoraInicioYFinReserva({});
  assert.deepEqual(empty, { hora_inicio: null, hora_fin: null, duracion_minutos: 90 });

  // explicit hora_inicio wins over hora
  const preferredStart = resolveHoraInicioYFinReserva({
    hora: '17:00', hora_inicio: '20:00', duracion_minutos: 60,
  });
  assert.deepEqual(preferredStart, { hora_inicio: '20:00', hora_fin: '21:00', duracion_minutos: 60 });
});

const legacyCases = [
  ['18:00', '19:30', '18:00 - 19:30'],
  ['18:00', null, '18:00'],
  ['18:00', '', '18:00'],
  [null, '19:30', null],
  [null, null, null],
];

test('reservaLegacyHoraText: both, start-only and no-start', () => {
  for (const [hi, hf, expected] of legacyCases) {
    assert.equal(reservaLegacyHoraText(hi, hf), expected, `hi=${JSON.stringify(hi)} hf=${JSON.stringify(hf)}`);
  }
});
