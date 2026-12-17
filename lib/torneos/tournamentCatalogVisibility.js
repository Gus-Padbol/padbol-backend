import { canReadQaCatalogRow } from '../qaCatalogVisibility.js';

function localIsoDate(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/**
 * Public catalogues are for tournaments a player can still join or follow.
 * Authorized QA fixtures use exactly the existing scoped detail visibility.
 * Anonymous and unrelated actors never gain fixture access from this list.
 * Completed events remain available through the dedicated history endpoints.
 */
export function canReadPublicTournamentCatalogRow(row, audience, now = new Date()) {
  if (row?.es_prueba === true) return Boolean(audience?.user?.id) && canReadQaCatalogRow(row, audience);
  if (audience) return true;
  const endDate = String(row?.fecha_fin ?? '').slice(0, 10);
  return !endDate || endDate >= localIsoDate(now);
}
