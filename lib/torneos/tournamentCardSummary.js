/**
 * Optional, read-only card summary for tournament lists.
 *
 * The caller MUST pass only rows already authorized/visible for the current
 * audience. This helper batches the existing public aggregate fields by those
 * IDs (one query, independent of row count) and never reads roster/contact or
 * private QA configuration. It is deliberately best-effort: a summary failure
 * must not make the list fail.
 *
 * Count semantics: public.equipos rows for the ID, with the same no-estado
 * filter as gestionar_participantes_torneo('listar')'s manage branch; the
 * summary keeps pending/retirado rows, but drops teams with a current
 * qa697 cancellation marker (cancelado_at) from active team counts. public.partidos is
 * counted the same way as the author's match list. teams_capacity comes ONLY
 * from the real cupos_maximos column (positive integer); cantidad_equipos is
 * never used as capacity.
 */

function configured(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function amountOrNull(value) {
  if (!configured(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function countOrNull(value) {
  // null/undefined/empty are unknown, not zero. Only a real persisted 0 is 0.
  if (!configured(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function capacityOrNull(value) {
  if (!configured(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const SUPPORTED_CURRENCIES = new Set(['ARS', 'USD', 'EUR']);

function currencyOrNull(value) {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim().toUpperCase();
  // Only currencies the existing enrollment/payment UI is authorized to
  // present; unknown values stay null instead of being displayed as money.
  return SUPPORTED_CURRENCIES.has(normalized) ? normalized : null;
}

/** Pure projection: no database/network access, no raw config/roster fields. */
export function buildCardSummary(row = {}) {
  // Match the existing enrollment authority order: modern amount is
  // authoritative (including 0); only an absent modern field falls back to the
  // legacy amount. An invalid configured value is unknown, never a free price.
  const modernConfigured = configured(row.inscripcion_monto);
  const amount = modernConfigured
    ? amountOrNull(row.inscripcion_monto)
    : amountOrNull(row.costo_inscripcion);
  // A configured modern currency is authoritative: if it is malformed it is
  // unknown and must not silently fall back to the venue currency. Only an
  // ABSENT modern currency may use the venue currency; legacy amounts always
  // use the venue currency.
  let currency = null;
  if (amount != null) {
    if (modernConfigured) {
      currency = configured(row.inscripcion_moneda)
        ? currencyOrNull(row.inscripcion_moneda)
        : currencyOrNull(row.sede_moneda);
    } else {
      currency = currencyOrNull(row.sede_moneda);
    }
  }
  return {
    teams_count: countOrNull(row.teams_count),
    matches_count: countOrNull(row.matches_count),
    teams_capacity: capacityOrNull(row.cupos_maximos),
    registration_amount: amount,
    currency,
  };
}

function emptySummary() {
  return { teams_count: null, matches_count: null, teams_capacity: null, registration_amount: null, currency: null };
}

/**
 * Attach card_summary to rows already filtered for the audience. Only the IDs
 * present in those rows are queried. Returns the original rows unchanged when
 * no pool is available or the optional summary query fails.
 */
export async function decorateTournamentCardSummaries(rows, { pool } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const ids = [...new Set(rows.map((row) => Number(row.id)).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length || !pool || typeof pool.query !== 'function') return rows;

  let summaryRows;
  try {
    const result = await pool.query(
      `SELECT t.id,
              (SELECT count(*)::int FROM public.equipos e WHERE e.torneo_id = t.id AND e.cancelado_at IS NULL) AS teams_count,
              (SELECT count(*)::int FROM public.partidos p WHERE p.torneo_id = t.id) AS matches_count,
              t.inscripcion_monto::text AS inscripcion_monto,
              t.costo_inscripcion::text AS costo_inscripcion,
              t.inscripcion_moneda,
              t.cupos_maximos,
              s.moneda AS sede_moneda
         FROM public.torneos t
         LEFT JOIN public.sedes s ON s.id = t.sede_id
        WHERE t.id = ANY($1::bigint[])`,
      [ids],
    );
    summaryRows = result?.rows;
    if (!Array.isArray(summaryRows)) return rows;
  } catch {
    // Best-effort optional projection: the authorized list remains available.
    return rows;
  }

  const byId = new Map(summaryRows.map((row) => [Number(row.id), buildCardSummary(row)]));
  return rows.map((row) => ({
    ...row,
    card_summary: byId.get(Number(row.id)) || emptySummary(),
  }));
}

