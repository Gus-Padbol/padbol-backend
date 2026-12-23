import { isDecidingSuperTiebreak, isNapoliGroupsPolicy } from '../src/scoreboard/napoliScoringPolicy.js';
import { casualRules, applyCasualPoint, casualMode } from '../src/scoreboard/casualScoringPolicy.js';
import { applyScoreboardVenueLabels } from '../lib/scoreboardVenueLabels.js';

const SCORE_ADVANTAGE = 45;

function normalizePointScore(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function snapshotPartido(partido) {
  return {
    estado: partido.estado,
    saque_actual: partido.saque_actual,
    score_a: partido.score_a,
    score_b: partido.score_b,
    games_a: partido.games_a,
    games_b: partido.games_b,
    sets_a: partido.sets_a,
    sets_b: partido.sets_b,
    historial_sets: JSON.parse(JSON.stringify(partido.historial_sets || [])),
    es_tiebreak: partido.es_tiebreak,
    ultimo_punto: partido.ultimo_punto,
  };
}

function toggleSaque(saque) {
  return saque === 'A' ? 'B' : 'A';
}

function isDeuce(scoreA, scoreB) {
  return normalizePointScore(scoreA) === 40 && normalizePointScore(scoreB) === 40;
}

function hasAdvantage(scoreA, scoreB) {
  const a = normalizePointScore(scoreA);
  const b = normalizePointScore(scoreB);
  if (a === SCORE_ADVANTAGE && b === 40) return 'A';
  if (b === SCORE_ADVANTAGE && a === 40) return 'B';
  return null;
}

function incrementScore(current) {
  const s = normalizePointScore(current);
  if (s === 0) return 15;
  if (s === 15) return 30;
  if (s === 30) return 40;
  return s;
}

function resetGame(partido) {
  partido.score_a = 0;
  partido.score_b = 0;
  partido.es_tiebreak = false;
}

function maybeStartTiebreak(partido) {
  if (partido.games_a === 6 && partido.games_b === 6 && !partido.es_tiebreak) {
    partido.es_tiebreak = true;
    partido.score_a = 0;
    partido.score_b = 0;
  }
}

function winGame(partido, equipo) {
  if (equipo === 'A') partido.games_a += 1;
  else partido.games_b += 1;

  resetGame(partido);
  partido.saque_actual = toggleSaque(partido.saque_actual);
  maybeStartTiebreak(partido);
  checkSetWin(partido);
}

function checkSetWin(partido) {
  const { games_a: ga, games_b: gb, es_tiebreak } = partido;

  if (es_tiebreak) return;

  let winner = null;
  if (ga >= 6 && ga - gb >= 2) winner = 'A';
  else if (gb >= 6 && gb - ga >= 2) winner = 'B';

  if (!winner) return;

  finishSet(partido, winner, ga, gb);
}

function finishSet(partido, winner, gamesA, gamesB) {
  const setNumber = (partido.historial_sets?.length || 0) + 1;
  const historial = Array.isArray(partido.historial_sets) ? [...partido.historial_sets] : [];
  historial.push({ set: setNumber, a: gamesA, b: gamesB });
  partido.historial_sets = historial;

  if (winner === 'A') partido.sets_a += 1;
  else partido.sets_b += 1;

  partido.games_a = 0;
  partido.games_b = 0;
  partido.score_a = 0;
  partido.score_b = 0;
  partido.es_tiebreak = false;

  if (partido.sets_a >= 2 || partido.sets_b >= 2) {
    partido.estado = 'terminado';
  }
}

function winTiebreakPoint(partido, equipo) {
  if (equipo === 'A') partido.score_a += 1;
  else partido.score_b += 1;

  const totalPoints = partido.score_a + partido.score_b;
  if (totalPoints > 0 && totalPoints % 2 === 1) {
    partido.saque_actual = toggleSaque(partido.saque_actual);
  }

  const { score_a: sa, score_b: sb } = partido;
  const leader = sa > sb ? 'A' : sb > sa ? 'B' : null;
  const leaderScore = Math.max(sa, sb);
  const trailerScore = Math.min(sa, sb);

  if (leader && leaderScore >= 7 && leaderScore - trailerScore >= 2) {
    const gamesA = leader === 'A' ? 7 : 6;
    const gamesB = leader === 'B' ? 7 : 6;
    partido.games_a = gamesA;
    partido.games_b = gamesB;
    partido.es_tiebreak = false;
    // The receiving team in the first tie-break point serves the next set.
    const toggles = Math.floor((totalPoints + 1) / 2);
    const firstServer = toggles % 2 ? toggleSaque(partido.saque_actual) : partido.saque_actual;
    partido.saque_actual = toggleSaque(firstServer);
    finishSet(partido, leader, gamesA, gamesB);
  }
}

function winRegularPoint(partido, equipo) {
  let scoreA = normalizePointScore(partido.score_a);
  let scoreB = normalizePointScore(partido.score_b);

  const adv = hasAdvantage(scoreA, scoreB);
  if (adv) {
    if (adv === equipo) {
      partido.score_a = scoreA;
      partido.score_b = scoreB;
      winGame(partido, equipo);
      return;
    }
    scoreA = 40;
    scoreB = 40;
    partido.score_a = scoreA;
    partido.score_b = scoreB;
    return;
  }

  if (isDeuce(scoreA, scoreB)) {
    if (equipo === 'A') scoreA = SCORE_ADVANTAGE;
    else scoreB = SCORE_ADVANTAGE;
    partido.score_a = scoreA;
    partido.score_b = scoreB;
    return;
  }

  const myScore = equipo === 'A' ? scoreA : scoreB;
  const oppScore = equipo === 'A' ? scoreB : scoreA;

  if (myScore === 40 && oppScore < 40) {
    partido.score_a = scoreA;
    partido.score_b = scoreB;
    winGame(partido, equipo);
    return;
  }

  const newScore = incrementScore(myScore);
  if (equipo === 'A') scoreA = newScore;
  else scoreB = newScore;

  partido.score_a = scoreA;
  partido.score_b = scoreB;
}

export function getCurrentSetNumero(partido) {
  const historial = Array.isArray(partido?.historial_sets) ? partido.historial_sets : [];
  return historial.length + 1;
}

export function buildHistorialPuntoSnapshot(partido, equipo) {
  return {
    equipo,
    score_a_antes: normalizePointScore(partido.score_a),
    score_b_antes: normalizePointScore(partido.score_b),
    set_numero: getCurrentSetNumero(partido),
    games_a_antes: Number(partido.games_a) || 0,
    games_b_antes: Number(partido.games_b) || 0,
    sets_a_antes: Number(partido.sets_a) || 0,
    sets_b_antes: Number(partido.sets_b) || 0,
    es_tiebreak_antes: Boolean(partido.es_tiebreak),
    estado_antes: partido.estado ?? 'pendiente',
    historial_sets_antes: JSON.parse(JSON.stringify(partido.historial_sets || [])),
    saque_actual_antes: partido.saque_actual ?? 'A',
  };
}

export function applyHistorialPuntoSnapshot(partido, entry) {
  partido.score_a = entry.score_a_antes;
  partido.score_b = entry.score_b_antes;
  partido.games_a = entry.games_a_antes;
  partido.games_b = entry.games_b_antes;
  partido.sets_a = entry.sets_a_antes ?? 0;
  partido.sets_b = entry.sets_b_antes ?? 0;
  partido.es_tiebreak = Boolean(entry.es_tiebreak_antes);
  partido.estado = entry.estado_antes ?? partido.estado;
  partido.historial_sets = JSON.parse(JSON.stringify(entry.historial_sets_antes || []));
  partido.saque_actual = entry.saque_actual_antes ?? partido.saque_actual;
  partido.ultimo_punto = null;
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function registrarPunto(partido, equipo, scoringPolicy = null) {
  const casual = casualRules(partido);
  const decidingSuper = !casual && isDecidingSuperTiebreak(partido, scoringPolicy);
  if (decidingSuper && ![partido.score_a, partido.score_b].every(v => Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) < 10)) {
    throw Object.assign(new Error('Super tie-break state requires review'), { status: 409 });
  }
  if (!['A', 'B'].includes(equipo)) {
    throw Object.assign(new Error('Equipo inválido'), { status: 400 });
  }
  if (partido.estado === 'terminado') {
    throw Object.assign(new Error('El partido ya terminó'), { status: 400 });
  }

  const snapshot = snapshotPartido(partido);
  const historial = Array.isArray(partido.historial_puntos) ? [...partido.historial_puntos] : [];
  historial.push(snapshot);
  if (historial.length > 1) historial.shift();
  partido.historial_puntos = historial;

  if (partido.estado === 'pendiente') partido.estado = 'en_curso';

  console.log('[scoreboard] punto antes:', {
    score_a: partido.score_a,
    score_b: partido.score_b,
    score_a_norm: normalizePointScore(partido.score_a),
    score_b_norm: normalizePointScore(partido.score_b),
    equipo,
  });

  if (casual) {
    applyCasualPoint(partido, equipo, casual);
  } else if (decidingSuper) {
    partido.es_tiebreak = true;
    partido.score_a = normalizePointScore(partido.score_a);
    partido.score_b = normalizePointScore(partido.score_b);
    if (equipo === 'A') partido.score_a += 1; else partido.score_b += 1;
    const pointsA = partido.score_a, pointsB = partido.score_b;
    if ((pointsA + pointsB) % 2 === 1) partido.saque_actual = toggleSaque(partido.saque_actual);
    if (Math.max(pointsA, pointsB) >= 10) {
      const winner = pointsA > pointsB ? 'A' : 'B';
      finishSet(partido, winner, winner === 'A' ? 1 : 0, winner === 'B' ? 1 : 0);
      Object.assign(partido.historial_sets[2], { type: 'super_tiebreak', points_a: pointsA, points_b: pointsB, target: 10, win_by: 1 });
    }
  } else if (partido.es_tiebreak) {
    partido.score_a = normalizePointScore(partido.score_a);
    partido.score_b = normalizePointScore(partido.score_b);
    winTiebreakPoint(partido, equipo);
  } else {
    winRegularPoint(partido, equipo);
  }

  console.log('[scoreboard] punto después:', {
    score_a: partido.score_a,
    score_b: partido.score_b,
    equipo,
  });

  if (casual && partido.estado === 'terminado') {
    for (const key of ['cronometro_inicio', 'cronometro_pausado', 'cronometro_segundos']) {
      if (Object.hasOwn(partido, key)) snapshot[key] = partido[key];
    }
    pauseCronometro(partido);
  }

  partido.ultimo_punto = equipo;
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function deshacerPunto(partido) {
  const historial = Array.isArray(partido.historial_puntos) ? partido.historial_puntos : [];
  if (!historial.length) {
    throw Object.assign(new Error('No hay puntos para deshacer'), { status: 400 });
  }

  const prev = historial.pop();
  Object.assign(partido, prev);
  partido.historial_puntos = historial;
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function cambiarSaque(partido) {
  partido.saque_actual = toggleSaque(partido.saque_actual);
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function iniciarTiebreak(partido) {
  const rules = casualRules(partido);
  if (rules && (!rules.tb || partido.games_a !== 6 || partido.games_b !== 6 || casualMode(partido, rules) === 'stb')) {
    throw Object.assign(new Error('Las reglas no permiten iniciar tiebreak en este parcial'), { status: 400 });
  }
  if (partido.es_tiebreak) {
    throw Object.assign(new Error('Ya está en tie-break'), { status: 400 });
  }
  partido.es_tiebreak = true;
  partido.score_a = 0;
  partido.score_b = 0;
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function resetPartidoCompleto(partido) {
  partido.score_a = 0;
  partido.score_b = 0;
  partido.games_a = 0;
  partido.games_b = 0;
  partido.sets_a = 0;
  partido.sets_b = 0;
  partido.historial_sets = [];
  partido.historial_puntos = [];
  partido.es_tiebreak = false;
  partido.ultimo_punto = null;
  partido.estado = 'pendiente';
  partido.cronometro_inicio = null;
  partido.cronometro_pausado = false;
  partido.cronometro_segundos = 0;
  partido.saque_actual = 'A';
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function formatScoreDisplay(scoreA, scoreB, esTiebreak) {
  if (esTiebreak) {
    return { displayA: String(scoreA), displayB: String(scoreB), mode: 'tiebreak' };
  }

  const adv = hasAdvantage(scoreA, scoreB);
  if (adv === 'A') {
    return { displayA: 'VENT.', displayB: '—', mode: 'ventaja', ventaja: 'A' };
  }
  if (adv === 'B') {
    return { displayA: '—', displayB: 'VENT.', mode: 'ventaja', ventaja: 'B' };
  }
  if (isDeuce(scoreA, scoreB)) {
    return { displayA: 'DEUCE', displayB: 'DEUCE', mode: 'deuce' };
  }

  const map = (n) => (n === 0 ? '0' : String(n));
  return { displayA: map(scoreA), displayB: map(scoreB), mode: 'normal' };
}

function isCronometroPausado(partido) {
  const raw = partido?.cronometro_pausado;
  if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
  if (raw === false || raw === 'false' || raw === 0 || raw === '0') return false;
  return Boolean(raw);
}

export function isCronometroRunning(partido) {
  return !isCronometroPausado(partido) && Boolean(partido?.cronometro_inicio);
}

export function getCronometroSegundos(partido) {
  let total = Math.max(0, Math.floor(Number(partido.cronometro_segundos) || 0));
  if (isCronometroRunning(partido)) {
    const inicio = new Date(partido.cronometro_inicio).getTime();
    if (Number.isFinite(inicio)) {
      total += Math.max(0, Math.floor((Date.now() - inicio) / 1000));
    }
  }
  return total;
}

export function pauseCronometro(partido) {
  if (partido.cronometro_inicio && !isCronometroPausado(partido)) {
    partido.cronometro_segundos = getCronometroSegundos(partido);
  }
  partido.cronometro_pausado = true;
  partido.cronometro_inicio = null;
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function startCronometro(partido) {
  if (isCronometroRunning(partido)) {
    throw Object.assign(new Error('El cronómetro ya está en marcha'), { status: 400 });
  }
  partido.cronometro_pausado = false;
  partido.cronometro_inicio = new Date().toISOString();
  if (partido.estado === 'pendiente') partido.estado = 'en_curso';
  partido.updated_at = new Date().toISOString();
  return partido;
}

export function formatCronometro(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function resolveJerseyNumber(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = parseInt(value, 10);
  if (Number.isFinite(n) && n >= 1 && n <= 99) return n;
  return fallback;
}

function applyJerseysToJugadores(jugadores, jerseyValues) {
  const list = Array.isArray(jugadores) ? jugadores.slice(0, 4) : [];
  while (list.length < 4) list.push({ nombre: '—' });

  return list.map((jugador, idx) => {
    const fallback = idx + 1;
    const jersey = resolveJerseyNumber(jerseyValues[idx], fallback);
    return {
      ...jugador,
      numero: jersey,
      jersey,
    };
  });
}

export function enrichPartidoResponse(partido, venueContext = {}, scoringPolicy = null) {
  const score = formatScoreDisplay(partido.score_a, partido.score_b, partido.es_tiebreak);
  if (isDecidingSuperTiebreak(partido, scoringPolicy)) Object.assign(score, { displayA: String(partido.score_a), displayB: String(partido.score_b), mode: 'super_tiebreak' });
  const cronometroSegundos = getCronometroSegundos(partido);
  // A Nations public projection that cannot prove the durable lineup must
  // expose no players, not four placeholders that a spectator could mistake
  // for an on-court pair.
  const lineupUnavailable = partido.nations_lineup_status === 'unavailable';
  const lineupCurrent = partido.nations_lineup_status === 'current';
  const equipo_a_jugadores = lineupUnavailable ? [] : lineupCurrent ? (Array.isArray(partido.equipo_a_jugadores) ? partido.equipo_a_jugadores : []) : applyJerseysToJugadores(partido.equipo_a_jugadores, [
    partido.jersey_a1,
    partido.jersey_a2,
    partido.jersey_a3,
    partido.jersey_a4,
  ]);
  const equipo_b_jugadores = lineupUnavailable ? [] : lineupCurrent ? (Array.isArray(partido.equipo_b_jugadores) ? partido.equipo_b_jugadores : []) : applyJerseysToJugadores(partido.equipo_b_jugadores, [
    partido.jersey_b1,
    partido.jersey_b2,
    partido.jersey_b3,
    partido.jersey_b4,
  ]);

  const withVenue = applyScoreboardVenueLabels(
    {
      ...partido,
      equipo_a_jugadores,
      equipo_b_jugadores,
    },
    venueContext,
  );

  return {
    ...withVenue,
    ...(isNapoliGroupsPolicy(scoringPolicy) ? {scoring_policy: {...scoringPolicy}} : {}),
    display: {
      ...score,
      cronometro: formatCronometro(cronometroSegundos),
      cronometroSegundos,
      cronometroActivo: isCronometroRunning(partido),
    },
  };
}
