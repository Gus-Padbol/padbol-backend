import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
import { resolvePlayerSedeProductionGate } from './playerSedeProductionGate.js';

const fail = (status, code) => Object.assign(new Error(code), { status, code });

/**
 * Operations venue authority for the production port.
 *
 * Historical production venues have no alta_estado/provisoria_hasta columns.
 * They are NOT granted by default: production requires current real licensing
 * and active state. A venue with an explicit non-null alta_estado uses the
 * existing lifecycle rule. QA behavior remains the original canAdministerSedeAlta.
 */
export function assertOperationalVenue(row, { env = process.env, now, code = 'VENUE_UNAVAILABLE' } = {}) {
  if (!row) throw fail(404, 'SEDE_NOT_FOUND');
  const production = resolvePlayerSedeProductionGate(env).enabled;
  if (!production) {
    if (!canAdministerSedeAlta(row, { now })) throw fail(409, code);
    return row;
  }
  if (row.alta_estado != null) {
    if (!canAdministerSedeAlta(row, { now })) throw fail(409, code);
    return row;
  }
  if (row.licencia_activa !== true) throw fail(409, code);
  if (String(row.estado ?? '').trim().toLowerCase() !== 'activo') throw fail(409, code);
  if (row.es_prueba === true) throw fail(409, code);
  return row;
}
