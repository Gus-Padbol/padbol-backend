const DIVISIONS = new Set(['masculino', 'femenino', 'mixto']);
const aliases = { masculina: 'masculino', femenina: 'femenino', mixta: 'mixto', male: 'masculino', female: 'femenino', mixed: 'mixto' };
const normalized = raw => {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return DIVISIONS.has(value) ? value : aliases[value] || null;
};

/** Public category is a competition division, never a player's skill level. */
export function readRankingCompetitionDivision(raw) {
  if (raw == null || raw === '') return null;
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (DIVISIONS.has(value)) return value;
  throw Object.assign(new Error('Categoría de competencia inválida.'), { status: 400, code: 'RANKING_DIVISION_INVALID' });
}

export function rankingTournamentMatchesDivision(torneo, division) {
  if (!division) return true;
  const values = new Set(['tipo_competencia', 'tipo_torneo_genero', 'genero_competencia', 'genero']
    .map(key => normalized(torneo?.[key])).filter(Boolean));
  // Unknown or conflicting legacy metadata must not silently count in a category.
  return values.size === 1 && values.has(division);
}
