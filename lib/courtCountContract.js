/**
 * Owner-authorized court/count contract.
 * canchas_por_deporte is the authoritative per-sport declaration; sedes.cantidad_canchas
 * is the legacy operational limit read by plan/booking consumers. Keep the legacy total
 * derived from the authoritative rows instead of asking consumers to maintain a second truth.
 */
export function deriveCourtCount(rows) {
  if (!Array.isArray(rows)) return 0;
  let total = 0;
  for (const row of rows) {
    if (row?.activo === false) continue;
    const n = Number(row?.cantidad);
    if (!Number.isFinite(n) || n < 0) continue;
    total += Math.floor(n);
  }
  return total;
}

export async function syncLegacyCourtCount(supabase, sedeId, rows) {
  const cantidad_canchas = deriveCourtCount(rows);
  const { error } = await supabase
    .from('sedes')
    .update({ cantidad_canchas })
    .eq('id', sedeId);
  if (error) throw error;
  return cantidad_canchas;
}
