/** Reservation prices are configured independently by duration. Zero is a valid
 * free reservation; null/blank/booleans/objects are not configured prices.
 * Decimal strings support PostgreSQL numeric results without broad coercion.
 */
export function hasConfiguredReservationPrice(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  return ['precio_por_reserva','precio_60min','precio_90min','precio_120min'].some(field => {
    const value = row[field];
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0;
    if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim())) return false;
    const number = Number(value.trim());
    return Number.isFinite(number) && number >= 0;
  });
}
