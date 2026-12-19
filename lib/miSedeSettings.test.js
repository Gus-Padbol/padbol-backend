import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMiSedeSettingsPatch as normalize, resolveMiSedePeakPrice as peak, miSedeCancellationAllowed as cancel, pickPublicManualVenueLocation } from './miSedeSettings.js';

const pico = { activo: true, desde: '18:00', hasta: '22:00', precios: { padbol: { 30: 0, 60: 12500 } } };
const slot = { timezone: 'America/Argentina/Buenos_Aires', deporte: 'padbol', duracion: 60 };
test('normalization retains explicit zero and does not mutate the draft', () => {
  const raw = { expected_revision: 3, pico, cancelacion: { activo: true, horas: 2 } };
  const copy = structuredClone(raw);
  const normalized = normalize(raw);
  assert.deepEqual(normalized, copy);
  normalized.pico.precios.padbol[30] = 10;
  assert.deepEqual(raw, copy);
});
test('rejects stale-shaped revisions, unknown groups and coerced cancellation values', () => {
  for (const value of [null, [], {}, { expected_revision: '1', cancelacion: { activo: true, horas: 2 } },
    { expected_revision: -1, cancelacion: { activo: true, horas: 2 } },
    { expected_revision: 0, instructors: [] },
    { expected_revision: 0, cancelacion: { activo: 'true', horas: 2 } },
    { expected_revision: 0, cancelacion: { activo: true, horas: 169 } },
    { expected_revision: 0, cancelacion: { activo: true, horas: 2, bypass: true } }]) {
    assert.throws(() => normalize(value), { code: 'MI_SEDE_SETTINGS_INVALID' });
  }
});
test('rejects invalid peak clocks, inverted ranges, unknown sports and invalid prices', () => {
  for (const changes of [{ desde: '24:00' }, { hasta: '18:00' }, { desde: '23:00' },
    { precios: {} }, { precios: { unknown: { 60: 10 } } }, { precios: { padbol: { '030': 10 } } },
    { precios: { padbol: { 14: 10 } } }, { precios: { padbol: { 241: 10 } } },
    { precios: { padbol: { 60: '10' } } }, { precios: { padbol: { 60: -1 } } },
    { precios: { padbol: { 60: 0.5 } } }]) {
    assert.throws(() => normalize({ expected_revision: 0, pico: { ...pico, ...changes } }));
  }
});
test('peak uses local venue time and excludes its end boundary', () => {
  assert.equal(peak(pico, { ...slot, slotInicio: '2026-12-15T20:59:00Z' }), null);
  assert.equal(peak(pico, { ...slot, slotInicio: '2026-12-15T21:00:00Z' }), 12500);
  assert.equal(peak(pico, { ...slot, slotInicio: '2026-12-15T22:00:00-03:00' }), null);
  assert.equal(peak(pico, { ...slot, slotInicio: '2026-12-15T18:00' }), 12500);
});
test('zero differs from an absent price; disabled and unrelated durations preserve baseline', () => {
  const request = { ...slot, slotInicio: '2026-12-15T18:00', duracion: 30 };
  assert.equal(peak(pico, request), 0);
  assert.equal(peak(pico, { ...request, duracion: 90 }), null);
  assert.equal(peak(pico, { ...request, deporte: 'tenis' }), null);
  assert.equal(peak({ ...pico, activo: false }, request), null);
  assert.equal(peak(null, request), null);
});
test('peak cannot reinterpret ambiguous or nonexistent venue-local times', () => {
  const allDay = { ...pico, desde: '00:00', hasta: '23:59' };
  for (const slotInicio of ['2026-03-08T02:30', '2026-11-01T01:30']) {
    assert.throws(() => peak(allDay, { ...slot, timezone: 'America/New_York', slotInicio }), { code: 'SLOT_LOCAL_INVALID' });
  }
});
test('player cancellation boundary is inclusive and closed policies deny future cancellation', () => {
  assert.equal(cancel({ activo: true, horas: 2 }, 2), true);
  assert.equal(cancel({ activo: true, horas: 2 }, 1.999), false);
  assert.equal(cancel({ activo: false, horas: 2 }, 100), false);
  assert.equal(cancel({ activo: true, horas: 0 }, 0), false);
  assert.equal(cancel({ activo: true, horas: 0 }, Infinity), false);
  assert.equal(cancel(null, 100), true);
});

test('QA741 manual pin normalizes exact public metadata and allows explicit clearing only',()=>{
 const point={latitud:-34.92,longitud:-57.95,indicaciones:'  Entrada por calle QA  '};
 const raw={expected_revision:4,ubicacion_manual:point};
 assert.deepEqual(normalize(raw),{expected_revision:4,ubicacion_manual:{...point,indicaciones:'Entrada por calle QA'}});
 assert.equal(point.indicaciones,'  Entrada por calle QA  ');
 assert.deepEqual(normalize({expected_revision:4,ubicacion_manual:null}),{expected_revision:4,ubicacion_manual:null});
 for(const value of [undefined,{},[],{...point,latitud:'-34.92'},{...point,latitud:91},{...point,longitud:-181},{...point,latitud:NaN},{...point,indicaciones:'x'.repeat(241)},{...point,indicaciones:'QA\nsecond line'},{...point,actor:'secret'}])assert.throws(()=>normalize({expected_revision:4,ubicacion_manual:value}),{code:'MI_SEDE_SETTINGS_INVALID'});
});
test('QA741 public directions require the current exact venue pin and never expose extra settings',()=>{
 const point={latitud:-34.92,longitud:-57.95,indicaciones:'Entrada QA'};
 assert.deepEqual(pickPublicManualVenueLocation(point,{latitud:'-34.92',longitud:'-57.95'}),point);
 for(const venue of [{latitud:0,longitud:0},{latitud:null,longitud:null},{latitud:-34.92,longitud:null},{}])assert.equal(pickPublicManualVenueLocation(point,venue),null);
 assert.equal(pickPublicManualVenueLocation({...point,updated_by:'secret'},point),null);
 assert.equal(pickPublicManualVenueLocation(null,point),null);
});
