import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readRankingCompetitionDivision, rankingTournamentMatchesDivision } from './rankingCompetitionDivision.js';
import { rankingTournamentEligible } from './torneos/rankingTournamentEligibility.js';

test('competition categories use real division metadata and exclude unknown/conflicting rows', () => {
  assert.equal(readRankingCompetitionDivision(undefined), null);
  for (const division of ['masculino', 'femenino', 'mixto']) {
    assert.equal(readRankingCompetitionDivision(division), division);
    assert.equal(rankingTournamentMatchesDivision({ tipo_competencia: division }, division), true);
  }
  assert.equal(rankingTournamentMatchesDivision({ genero: 'femenina' }, 'femenino'), true);
  assert.equal(rankingTournamentMatchesDivision({ nivel: 'Principiante' }, 'masculino'), false);
  assert.equal(rankingTournamentMatchesDivision({ tipo_competencia: 'masculino', genero: 'femenino' }, 'masculino'), false);
  assert.throws(() => readRankingCompetitionDivision('Elite'), error => error.status === 400);
  assert.throws(() => readRankingCompetitionDivision(['masculino']), error => error.status === 400);
});

async function invoke(query) {
  const tournaments = [
    { id: 1, tipo_competencia: 'masculino' }, { id: 2, genero_competencia: 'femenino' },
    { id: 3, tipo_torneo_genero: 'mixto' }, { id: 4 },
    { id: 5, tipo_competencia: 'masculino', es_prueba: true },
    { id: 6, tipo_competencia: 'masculino', hidden: true },
  ];
  const points = tournaments.map(row => ({ torneo_id: row.id, equipo_id: row.id, puntos: row.id * 10 }));
  const teams = tournaments.map(row => ({ id: row.id, nombre: `Division fixture ${row.id}`, jugadores: [] }));
  const reads = [];
  const supabaseAdmin = { from(table) {
    let rows = table === 'torneos' ? tournaments : table === 'tabla_puntos' ? points : teams;
    const chain = {
      select(columns) { reads.push({ table, columns }); return this; },
      eq() { return this; },
      in(field, values) { if (field === 'torneo_id' || (table === 'equipos' && field === 'id')) rows = rows.filter(row => values.includes(row[field])); return this; },
      then(resolve) { return Promise.resolve({ data: rows, error: null }).then(resolve); },
    };
    return chain;
  } };
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf("app.get('/api/rankings',");
  const end = source.indexOf('// ===== FINALIZAR TORNEO =====', start);
  let handler;
  const deps = {
    supabaseAdmin, readRankingCompetitionDivision, rankingTournamentMatchesDivision, rankingTournamentEligible,
    fetchNationsApprovalMap: async () => new Map(), isNationsPublicRevealed: row => !row.hidden,
    projectVerifiedTournamentRankingTeams: async (_db, rows) => rows, rankingPlayersForTeam: row => row.jugadores,
    isNationalRoster: () => false, mapLegacyRankingPublicRow: row => row,
    sendHttpError: (res, error) => res.status(error.status || 500).json({ code: error.code }),
  };
  const names = Object.keys(deps);
  new Function('app', ...names, source.slice(start, end))({ get(_path, fn) { handler = fn; } }, ...names.map(key => deps[key]));
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ query }, res);
  return { ...res, reads };
}

test('actual ranking handler filters tournament points before aggregation and preserves visibility/QA guards', async () => {
  for (const [division, id] of [['masculino', 1], ['femenino', 2], ['mixto', 3]]) {
    const result = await invoke({ tipo_competencia: division, scope: 'local', sede_id: '4' });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body.map(row => row.equipo_nombre), [`Division fixture ${id}`]);
    assert.equal(result.body[0].puntos_total, id * 10);
    assert.match(result.reads.find(row => row.table === 'torneos').columns, /tipo_competencia/);
  }
  const unfiltered = await invoke({});
  assert.equal(unfiltered.body.length, 4);
  assert.equal(unfiltered.reads.find(row => row.table === 'torneos').columns.includes('tipo_competencia'), false);
  const invalid = await invoke({ tipo_competencia: 'Principiante' });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.reads.length, 0);
});
