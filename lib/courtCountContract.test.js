import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deriveCourtCount, syncLegacyCourtCount } from './courtCountContract.js';

test('derived total matches per-sport quantities and ignores inactive/zero', () => {
  const rows = [
    { deporte: 'padbol', cantidad: 1, activo: true },
    { deporte: 'padel', cantidad: 2, activo: true },
    { deporte: 'tenis', cantidad: 2, activo: true },
    { deporte: 'squash', cantidad: 9, activo: false },
    { deporte: 'pickleball', cantidad: 0, activo: true },
  ];
  assert.equal(deriveCourtCount(rows), 5);
  assert.equal(deriveCourtCount(null), 0);
});

test('legacy sedes.cantidad_canchas is updated from the authoritative rows', async () => {
  const calls = [];
  const supabase = {
    from(table) {
      return {
        update(payload) { calls.push({ table, op: 'update', payload }); return { eq(col, val) { calls.push({ col, val }); return Promise.resolve({ error: null }); } }; },
      };
    },
  };
  const n = await syncLegacyCourtCount(supabase, 77, [{ cantidad: 2 }, { cantidad: 3 }]);
  assert.equal(n, 5);
  assert.deepEqual(calls[0], { table: 'sedes', op: 'update', payload: { cantidad_canchas: 5 } });
  assert.deepEqual(calls[1], { col: 'id', val: 77 });
});

test('owner route calls the same derived sync used by the fixture', async () => {
  const src = await readFile(new URL('../routes/commercialRelease.js', import.meta.url), 'utf8');
  assert.match(src, /syncLegacyCourtCount\(supabase, sedeId, ins \|\| rows\)/);
  assert.match(src, /res\.status\(201\)\.json\(\{ deportes: ins \|\| \[\], cantidad_canchas \}\)/);
});
