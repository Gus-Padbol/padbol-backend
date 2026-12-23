// Legacy-compatible venue write guard for lightning places.
//
// Production main has no sedeAltaLifecycle/canAdministerSedeAlta and legacy
// venues have no alta_estado/provisoria_hasta. Do not add/backfill those.
const fail = (status, code) => Object.assign(new Error(code), { status, code });
const INACTIVE = new Set(['suspendida', 'suspendido', 'revocada', 'revocado', 'cancelada', 'cancelado', 'inactiva', 'inactivo']);

export function canUseLegacyVenue(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const state = String(row.estado ?? '').trim().toLowerCase();
  return !INACTIVE.has(state) && row.licencia_activa !== false;
}

export async function assertLightningVenueWrite(client, sedeId) {
  if (!/^[1-9]\d*$/.test(String(sedeId)) || !Number.isSafeInteger(Number(sedeId))) throw fail(400, 'SEDE_ID_INVALID');
  const result = await client.query(
    'SELECT id, estado, licencia_activa, tipo_sede FROM public.sedes WHERE id=$1 FOR NO KEY UPDATE',
    [sedeId],
  );
  const venue = result?.rows?.[0];
  if (!venue) throw fail(404, 'SEDE_NOT_FOUND');
  if (!canUseLegacyVenue(venue)) throw fail(409, 'VENUE_UNAVAILABLE');
  return venue;
}

// Historical name kept only for callers migrating from the QA prototype.
export const assertQaLightningVenueWrite = assertLightningVenueWrite;
