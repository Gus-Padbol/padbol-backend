import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveReservaCourtIdentity } from './reservaCourtIdentity.js';

const sede = { id: 4, cantidad_canchas: 2 };
const db = rows => ({ from: () => ({ select() { return this; }, eq: async () => ({ data: rows, error: null }) }) });

test('legacy venue rejects a forged court ordinal beyond its published capacity', async () => {
  await assert.rejects(resolveReservaCourtIdentity(db([]), { sede, body: { cancha: '999' } }), { status: 400 });
  assert.equal((await resolveReservaCourtIdentity(db([]), { sede, body: { cancha: 'Cancha 2' } })).numero, 2);
});

test('booking cannot select courts that the marker considers unavailable', async () => {
  for (const estado of ['inactivo', 'cerrada', 'mantenimiento']) {
    const rows = [{ id: 7, sede_id: 4, orden: 1, nombre: 'Central', estado, deporte: 'padbol' }];
    await assert.rejects(resolveReservaCourtIdentity(db(rows), { sede, body: { cancha: '1', cancha_id: 7 } }), { status: 400 });
  }
});
