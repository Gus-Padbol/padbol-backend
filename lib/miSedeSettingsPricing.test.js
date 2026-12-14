import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveReservaBasePrice as v1 } from '../src/pricing/resolveReservaBasePrice.js';
import { resolveReservaBasePrice as v2 } from '../src/pricing/resolveReservaBasePriceV2.js';
import { calculateSurgePrice as surgeV1 } from '../src/surge.js';
import { calculateSurgePrice as surgeV2 } from '../src/surgeV2.js';

const env = { MI_SEDE_SETTINGS_ENABLED: 'true', BACKEND_RUNTIME_MODE: 'staging', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g' };
const options = { sedeId: 4, sede: { id: 4, timezone: 'America/Argentina/Buenos_Aires' }, deporte: 'padbol', duracionMinutos: 30, slotInicio: '2026-12-15T18:00', env };
const settings = { revision: 3, settings: { pico: { activo: true, desde: '18:00', hasta: '22:00', precios: { padbol: { 30: 12345, 60: 0 } } } } };
function fixture({ config = settings, error = null, inactive = false } = {}) {
  const calls = [];
  return { calls, db: { from(table) {
    calls.push(table);
    const result = table === 'sedes' ? { data: options.sede, error: null } : table === 'sedes_mi_sede_settings' ? { data: config, error } :
      { data: table === 'sedes_duraciones' ? [{ id: 8, duracion_minutos: 30, precio: 4000, deporte: 'padbol', activo: !inactive }] : [], error: null };
    const q = { select: () => q, eq: () => q, or: () => q, maybeSingle: async () => result, then: (a, b) => Promise.resolve(result).then(a, b) };
    return q;
  } } };
}
for (const [name, resolve] of [['v1', v1], ['v2', v2]]) {
  test(`${name}: canonical price uses stored peak and records its revision`, async () => {
    const { db, calls } = fixture(); const price = await resolve(db, options);
    assert.equal(price.precio, 12345); assert.equal(price.source, 'mi_sede_peak'); assert.equal(price.settings_revision, 3);
    assert.equal(calls.includes('franjas_precio'), false);
  });
  test(`${name}: zero is a valid peak price, not an absent duration`, async () => {
    const price = await resolve(fixture().db, { ...options, duracionMinutos: 60 });
    assert.equal(price.precio, 0); assert.equal(price.source, 'mi_sede_peak');
  });
  test(`${name}: disabled/unconfigured/nonmatching peak preserves existing base`, async () => {
    for (const overrides of [{ env: {} }, { slotInicio: '2026-12-15T17:00' }, { skipFranjas: true }]) {
      const { db, calls } = fixture(); const price = await resolve(db, { ...options, ...overrides });
      assert.equal(price.precio, 4000); assert.equal(price.source, 'sedes_duraciones_deporte');
      if (overrides.env || overrides.skipFranjas) assert.equal(calls.includes('sedes_mi_sede_settings'), false);
    }
    assert.equal((await resolve(fixture({ config: null }).db, options)).precio, 4000);
  });
  test(`${name}: configuration lookup failure cannot silently misprice`, async () => {
    const { db, calls } = fixture({ error: new Error('SQL unavailable') });
    await assert.rejects(resolve(db, options), { status: 503, code: 'MI_SEDE_PRICE_UNAVAILABLE' });
    assert.equal(calls.includes('franjas_precio'), false);
  });
}
test('v2: peak cannot revive an explicitly inactive duration', async () => {
  const { db, calls } = fixture({ inactive: true });
  await assert.rejects(v2(db, options), { code: 'DURACION_NO_DISPONIBLE' });
  assert.equal(calls.includes('sedes_mi_sede_settings'), false);
});
test('both complete pricing paths retain fixed peak price without applying Surge again', async () => {
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    for (const calculate of [surgeV1, surgeV2]) {
      const { db, calls } = fixture();
      const result = await calculate(db, 4, 'padbol', 30, { slot_inicio: options.slotInicio });
      assert.equal(result.precio, 12345); assert.equal(result.surge_activo, false);
      assert.equal(result.precio_metadata.source, 'mi_sede_peak'); assert.equal(result.precio_metadata.settings_revision, 3);
      assert.equal(calls.includes('surge_config'), false);
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
