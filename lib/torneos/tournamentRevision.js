/** Optional optimistic revision for clients editing a previously read ficha.
 * The caller must retain its existing SQL updated_at CAS after this check. */
export function assertTournamentRevision(torneo, body = {}) {
  if (!Object.prototype.hasOwnProperty.call(body, 'expected_updated_at')) return;
  const expected = body.expected_updated_at;
  if (expected !== null && (typeof expected !== 'string' || !expected.trim())) {
    throw Object.assign(new Error('La revisión del torneo no es válida.'), { status: 400, code: 'INVALID_TOURNAMENT_REVISION' });
  }
  if ((torneo.updated_at ?? null) !== expected) {
    throw Object.assign(new Error('El torneo cambió. Actualiza antes de volver a guardar.'), { status: 409, code: 'TORNEO_CHANGED_RETRY' });
  }
}
