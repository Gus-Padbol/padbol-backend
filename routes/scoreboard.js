import {createHash} from 'node:crypto';
import {issueNationsControlToken,readNationsControlDelegation} from '../src/scoreboard/nationsControlDelegation.js';
import {runGamesMutation} from '../lib/torneos/nationsGamesMutationTransaction.js';
import {isScoreboardReadId} from '../lib/scoreboardReadId.js';
import { installScoreboardWatchRoutes } from '../src/scoreboard/scoreboardWatchRoutes.js';
import { validatePartialCorrection } from '../src/scoreboard/scoreboardPartialCorrection.js';
import { installScoreboardSuspensionRoutesCandidate } from '../src/scoreboard/scoreboardSuspensionRoutesCandidate.js';
import {assertNationsScoreboardAudience,safeNationsScoreboardProjection} from '../lib/torneos/nationsPublicAccess.js';
import {canManageNationsContingencyScoreboard,isIndependentContingencyScoreboard,isOwnedContingencyScoreboard} from '../lib/torneos/nationsScoreboardContingency.js';
import {
  registrarPunto,
  deshacerPunto,
  cambiarSaque,
  iniciarTiebreak,
  resetPartidoCompleto,
  enrichPartidoResponse,
  resolveJerseyNumber,
  pauseCronometro,
  startCronometro,
  buildHistorialPuntoSnapshot,
  applyHistorialPuntoSnapshot,
} from '../utils/scoreboardLogic.js';
import { sendHttpError } from '../lib/httpErrors.js';
import { isNapoliGroupsPolicy } from '../src/scoreboard/napoliScoringPolicy.js';
import { assertScoreboardScoringSupported } from '../src/scoreboard/scoreboardSportGuard.js';
import { scoreboardControlWriteRateLimit } from '../lib/rateLimit.js';
import { mapScoreboardJugadoresTempPublic } from '../lib/scoreboardPublic.js';
import {
  assertScoreboardMutable,
  assertScoreboardScoringActive,
  resolveScoreboardByControlToken,
} from '../src/scoreboard/scoreboardControlAuth.js';
import {
  buildControlPath,
  maskControlTokenForLog,
} from '../src/scoreboard/scoreboardControlToken.js';
import { persistControlTokenForScoreboard } from '../src/scoreboard/scoreboardControlTokenService.js';
import {
  resolveScoreboardForCancha,
  pickScoreboardForCancha,
  fetchPartidosMapByIds,
  SCOREBOARD_CANCHA_RESOLVER_SELECT,
} from '../src/scoreboard/scoreboardCanchaResolver.js';
import { syncScoreboardToTorneoPartido } from '../src/scoreboard/scoreboardTorneoSyncService.js';
import {selectCourtNext,preparedNextMatchDto} from '../lib/torneos/nationsScheduleRead.js';
import { completeTournamentFromFinalScoreboard } from '../lib/torneos/tournamentCompletionService.js';
import { onPartidoTorneoFinalizado } from '../lib/torneos/partidoTorneoFinalizadoEffectsService.js';
import { advanceWinnerIfNeeded } from '../lib/torneos/bracketAdvanceService.js';
import { ensureScoreboardForCompletedBracketPartido } from '../lib/torneos/bracketScoreboardService.js';
import { maybeProcessCasualPadcoinsAfterScoreboardTerminated } from '../src/matches/scoreboardMatchRewardsService.js';

async function resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }) {
  const email = String(user.email || '').trim().toLowerCase();
  const row = await fetchUserRoleRowForAuthUser(user);
  if (!row && legacySuperAdminEmails.includes(email)) {
    return { rol: 'super_admin', sede_id: null };
  }
  const sedeIdRaw = row?.sede_id;
  const sedeIdNum = sedeIdRaw != null && sedeIdRaw !== '' ? Number(sedeIdRaw) : null;
  return {
    rol: String(row?.role || '').trim().toLowerCase() || null,
    sede_id: Number.isFinite(sedeIdNum) ? sedeIdNum : null,
  };
}

export function assertCanControlScoreboard(role, sedeId) {
  if (role.rol === 'super_admin') return;
  if (role.rol === 'admin_club' && role.sede_id != null && Number(role.sede_id) === Number(sedeId)) {
    return;
  }
  if (role.rol === 'admin_sede' && role.sede_id != null && Number(role.sede_id) === Number(sedeId)) {
    return;
  }
  const err = new Error('No tenés permiso para controlar este scoreboard');
  err.status = 403;
  throw err;
}

function parseSedeId(raw) {
  const sid = parseInt(String(raw || '').trim(), 10);
  return Number.isFinite(sid) && sid > 0 ? sid : null;
}

export function parseOptionalScoreboardLinkId(raw, label) {
  if (raw == null || raw === '') return null;

  const parsed = parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw Object.assign(new Error(`${label} inválido`), { status: 400 });
  }

  return parsed;
}

export function pickScoreboardPartidoLinks(body = {}) {
  const out = {};

  if (Object.prototype.hasOwnProperty.call(body, 'partido_abierto_id')) {
    out.partido_abierto_id = parseOptionalScoreboardLinkId(
      body.partido_abierto_id,
      'partido_abierto_id',
    );
  }

  if (Object.prototype.hasOwnProperty.call(body, 'reserva_id')) {
    out.reserva_id = parseOptionalScoreboardLinkId(body.reserva_id, 'reserva_id');
  }

  return out;
}

const SCOREBOARD_PARTIDO_SELECT = [
  'id', 'sede_id', 'torneo_id', 'torneo_nombre', 'cancha',
  'partido_abierto_id', 'reserva_id', 'partido_torneo_id',
  'synced_to_torneo_at', 'sync_torneo_status',
  'equipo_a_nombre', 'equipo_b_nombre', 'equipo_a_jugadores', 'equipo_b_jugadores',
  'jersey_a1', 'jersey_a2', 'jersey_a3', 'jersey_a4',
  'jersey_b1', 'jersey_b2', 'jersey_b3', 'jersey_b4',
  'color_a', 'color_b',
  'color_uniforme_a1', 'color_uniforme_a2', 'color_uniforme_b1', 'color_uniforme_b2',
  'estado', 'saque_actual', 'score_a', 'score_b', 'games_a', 'games_b', 'sets_a', 'sets_b',
  'historial_sets', 'es_tiebreak', 'ultimo_punto', 'historial_puntos',
  'cronometro_inicio', 'cronometro_pausado', 'cronometro_segundos',
  'created_at', 'updated_at',
].join(', ');

const COLOR_UNIFORME_FIELDS = [
  'color_uniforme_a1',
  'color_uniforme_a2',
  'color_uniforme_b1',
  'color_uniforme_b2',
];

function parseColorUniforme(raw) {
  if (raw == null || raw === '') return null;
  return String(raw).trim().slice(0, 64);
}

function pickColorUniformes(body) {
  const out = {};
  for (const key of COLOR_UNIFORME_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body ?? {}, key)) {
      out[key] = parseColorUniforme(body[key]);
    }
  }
  return out;
}

const JUGADOR_TEMP_SELECT = [
  'id', 'partido_id', 'equipo', 'slot', 'nombre', 'numero', 'foto_url', 'user_id',
  'created_at', 'updated_at',
].join(', ');

function parseEquipoQr(raw) {
  const eq = String(raw ?? '').trim().toLowerCase();
  if (eq !== 'a' && eq !== 'b') {
    throw Object.assign(new Error('equipo debe ser a o b'), { status: 400 });
  }
  return eq;
}

function parseSlotQr(raw) {
  const slot = parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(slot) || slot < 1 || slot > 4) {
    throw Object.assign(new Error('slot debe ser un entero entre 1 y 4'), { status: 400 });
  }
  return slot;
}

function isPartidoActivo(estado) {
  return String(estado ?? '').toLowerCase() !== 'terminado';
}

function isScoreboardEstadoTerminado(estado) {
  const normalized = String(estado ?? '').trim().toLowerCase();
  return normalized === 'terminado' || normalized === 'finalizado';
}

export function logBracketAdvanceResult(scoreboardId, partidoTorneoId, result) {
  const summary = `scoreboard ${scoreboardId} partido ${partidoTorneoId} → ${result?.status}/${result?.reason}`;
  switch (result?.status) {
    case 'advanced':
      console.log(`✅ Bracket advance: ${summary}`);
      break;
    case 'conflict':
      console.warn(`⚠️ Bracket advance conflict: ${summary}`);
      break;
    case 'failed':
      console.warn(`⚠️ Bracket advance failed: ${summary}`);
      break;
    case 'skipped':
      console.debug(`Bracket advance skipped: ${summary}`);
      break;
    default:
      console.warn(`⚠️ Bracket advance: ${summary}`);
      break;
  }
}

export function logBracketScoreboardResult(destinoPartidoId, result) {
  const summary = `partido destino ${destinoPartidoId} → ${result?.status}/${result?.reason}`;
  switch (result?.status) {
    case 'created':
      console.log(`✅ Bracket scoreboard: ${summary} (scoreboard ${result?.scoreboard_id})`);
      break;
    case 'failed':
      console.warn(`⚠️ Bracket scoreboard failed: ${summary}`);
      break;
    default:
      console.debug(`Bracket scoreboard: ${summary}`);
      break;
  }
}

export async function maybeSyncTorneoAfterScoreboardTerminated(
  supabaseAdmin,
  saved,
  estadoAntes,
  deps = {},
) {
  if (!saved?.partido_torneo_id) return;
  if (isScoreboardEstadoTerminado(estadoAntes)) return;
  if (!isScoreboardEstadoTerminado(saved.estado)) return;

  const syncFn = deps.syncScoreboardToTorneoPartido ?? syncScoreboardToTorneoPartido;
  const advanceFn = deps.advanceWinnerIfNeeded ?? advanceWinnerIfNeeded;
  const ensureScoreboardFn = deps.ensureScoreboardForCompletedBracketPartido
    ?? ensureScoreboardForCompletedBracketPartido;
  const effectsFn = deps.onPartidoTorneoFinalizado ?? onPartidoTorneoFinalizado;

  try {
    const syncResult = await syncFn(supabaseAdmin, saved.id);
    if (syncResult.status === 'failed') {
      console.warn(
        `⚠️ Sync scoreboard→torneo ${saved.id}: ${syncResult.reason ?? 'failed'}`,
      );
    } else if (syncResult.status === 'synced') {
      console.log(
        `✅ Sync scoreboard→torneo ${saved.id} partido ${saved.partido_torneo_id}`,
      );

      if (saved.partido_torneo_id) {
        try {
          const effectsResult = await effectsFn(
            supabaseAdmin,
            {
              partidoId: saved.partido_torneo_id,
              fuente: 'scoreboard',
              resultado: syncResult.resultado ?? null,
            },
            {
              advanceWinnerIfNeeded: advanceFn,
              ensureScoreboardForCompletedBracketPartido: ensureScoreboardFn,
            },
          );

          if (effectsResult?.advance?.reason === 'no_destino') {
            const complete = deps.completeTournamentFromFinalScoreboard ?? completeTournamentFromFinalScoreboard;
            const closure = await complete(supabaseAdmin, { scoreboardId: saved.id, partidoId: saved.partido_torneo_id });
            if (closure.status === 'completed') console.info('[torneo-cierre]', { torneo_id: closure.torneo_id, final_partido_id: closure.final_partido_id, status: closure.status });
            if (closure.status === 'conflict') console.warn('[torneo-cierre]', closure.reason);
          }

          if (effectsResult?.advance) {
            logBracketAdvanceResult(saved.id, saved.partido_torneo_id, effectsResult.advance);
          }

          if (effectsResult?.scoreboard && effectsResult.advance?.destino_partido_id != null) {
            logBracketScoreboardResult(
              effectsResult.advance.destino_partido_id,
              effectsResult.scoreboard,
            );
          }
        } catch (effectsErr) {
          console.warn(
            `⚠️ Partido torneo effects scoreboard→torneo ${saved.id}:`,
            effectsErr.message,
          );
        }
      }
    }
  } catch (err) {
    console.error(`❌ Sync scoreboard→torneo ${saved.id}:`, err.message);
  }
}

async function fetchJugadoresTempByPartido(supabaseAdmin, partidoId) {
  const { data, error } = await supabaseAdmin
    .from('scoreboard_jugadores_temp')
    .select(JUGADOR_TEMP_SELECT)
    .eq('partido_id', partidoId)
    .order('equipo', { ascending: true })
    .order('slot', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

/** Escrituras en scoreboard_jugadores_temp solo vía service role (supabaseAdmin). */
async function upsertJugadorTemp(supabaseAdmin, row) {
  const { data, error } = await supabaseAdmin
    .from('scoreboard_jugadores_temp')
    .upsert(row, { onConflict: 'partido_id,equipo,slot' })
    .select(JUGADOR_TEMP_SELECT)
    .limit(1);

  if (error) throw error;
  return Array.isArray(data) ? data[0] ?? null : data ?? null;
}

const HISTORIAL_PUNTO_SELECT = [
  'id', 'partido_id', 'equipo',
  'score_a_antes', 'score_b_antes', 'set_numero',
  'games_a_antes', 'games_b_antes',
  'sets_a_antes', 'sets_b_antes', 'es_tiebreak_antes',
  'estado_antes', 'historial_sets_antes', 'saque_actual_antes',
  'timestamp',
].join(', ');

async function fetchUltimoHistorialPunto(supabaseAdmin, partidoId) {
  const { data, error } = await supabaseAdmin
    .from('scoreboard_historial_puntos')
    .select(HISTORIAL_PUNTO_SELECT)
    .eq('partido_id', partidoId)
    .order('timestamp', { ascending: false })
    .limit(1);

  if (error) throw error;
  return data?.[0] ?? null;
}

function assertLatestHistoryMatchesSnapshot(partido, entry) {
  const snapshots = partido.historial_puntos;
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    throw Object.assign(new Error('No hay puntos para deshacer'), { status: 400 });
  }
  const expected = buildHistorialPuntoSnapshot(snapshots[snapshots.length - 1], entry.equipo);
  const keys = ['score_a_antes','score_b_antes','set_numero','games_a_antes','games_b_antes',
    'sets_a_antes','sets_b_antes','es_tiebreak_antes','estado_antes','saque_actual_antes'];
  const equal = keys.every(key => String(expected[key]) === String(entry[key]))
    && JSON.stringify(expected.historial_sets_antes) === JSON.stringify(entry.historial_sets_antes ?? []);
  if (!equal) throw Object.assign(new Error('El historial no coincide con el marcador. Actualizá y solicitá revisión.'), { status: 409 });
}

async function fetchHistorialPuntos(supabaseAdmin, partidoId) {
  const { data, error } = await supabaseAdmin
    .from('scoreboard_historial_puntos')
    .select(HISTORIAL_PUNTO_SELECT)
    .eq('partido_id', partidoId)
    .order('timestamp', { ascending: false });

  if (error) throw error;
  return data ?? [];
}

const sedeNombreCache = new Map();
const canchasBySedeCache = new Map();

async function loadVenueContext(supabaseAdmin, sedeId) {
  const sid = Number(sedeId);
  if (!Number.isFinite(sid) || sid <= 0 || !supabaseAdmin) {
    return { sedeNombre: null, canchas: [] };
  }

  if (!sedeNombreCache.has(sid)) {
    try {
      const { data, error } = await supabaseAdmin
        .from('sedes')
        .select('nombre')
        .eq('id', sid)
        .maybeSingle();
      if (error) throw error;
      const nombre = data?.nombre != null ? String(data.nombre).trim() : null;
      sedeNombreCache.set(sid, nombre || null);
    } catch {
      sedeNombreCache.set(sid, null);
    }
  }

  if (!canchasBySedeCache.has(sid)) {
    try {
      const { data, error } = await supabaseAdmin
        .from('canchas')
        .select('id, nombre, orden')
        .eq('sede_id', sid)
        .order('id', { ascending: true });
      if (error) throw error;
      canchasBySedeCache.set(sid, data || []);
    } catch {
      canchasBySedeCache.set(sid, []);
    }
  }

  return {
    sedeNombre: sedeNombreCache.get(sid) ?? null,
    canchas: canchasBySedeCache.get(sid) || [],
  };
}


function nationsCountryByTeam(plan) {
  const raw = plan?.config?.country_by_team ?? plan?.country_by_team ?? {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).map(([id, iso]) => [String(id), String(iso || '').trim().toUpperCase()]).filter(([, iso]) => /^[A-Z]{2}$/.test(iso)));
}
async function nationsTeamCountries(supabaseAdmin, partido) {
  if (!partido?.partido_torneo_id) return {};
  try {
    const { data: match, error: matchError } = await supabaseAdmin.from('partidos').select('torneo_id,equipo_a_id,equipo_b_id').eq('id', partido.partido_torneo_id).maybeSingle();
    if (matchError || !match?.torneo_id) return {};
    const { data: event, error: eventError } = await supabaseAdmin.from('torneo_nations_planes').select('plan').eq('torneo_id', match.torneo_id).maybeSingle();
    if (eventError || !event) return {};
    let plan = event.plan;
    if (typeof plan === 'string') plan = JSON.parse(plan);
    const countries = nationsCountryByTeam(plan);
    return {
      equipo_a_pais_iso: countries[String(match.equipo_a_id)] || null,
      equipo_b_pais_iso: countries[String(match.equipo_b_id)] || null,
    };
  } catch { return {}; }
}
export async function enrichPartidoWithVenue(supabaseAdmin, partido, pool = null) {
  const ctx = await loadVenueContext(supabaseAdmin, partido?.sede_id);
  const countries = await nationsTeamCountries(supabaseAdmin, partido);
  return enrichPartidoResponse({...await safeNationsScoreboardProjection(supabaseAdmin,partido,{pool}), ...countries}, ctx, await assertScoreboardScoringSupported(supabaseAdmin, partido, { readOnly: true }));
}

export async function emitScoreboardUpdate(io, partidoId, partido, supabaseAdmin = null, pool = null) {
  if (!io) return;
  const ctx = supabaseAdmin
    ? await loadVenueContext(supabaseAdmin, partido?.sede_id)
    : {
      sedeNombre: partido?.sede_nombre ?? null,
      canchas: [],
    };
  const payload = enrichPartidoResponse(supabaseAdmin?await safeNationsScoreboardProjection(supabaseAdmin,partido,{pool}):partido, ctx, supabaseAdmin ? await assertScoreboardScoringSupported(supabaseAdmin, partido, { readOnly: true }) : null);
  io.to(`scoreboard:${partidoId}`).emit('scoreboard:update', payload);
}

export async function fetchPartido(supabaseAdmin, partidoId) {
  const { data, error } = await supabaseAdmin
    .from('scoreboard_partidos')
    .select(SCOREBOARD_PARTIDO_SELECT)
    .eq('id', partidoId)
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    const err = new Error('Partido no encontrado');
    err.status = 404;
    throw err;
  }
  return data;
}

async function savePartido(supabaseAdmin, partido, expectedUpdatedAt, { kind = 'update', history = null, historyId = null } = {}) {
  const { data, error } = await supabaseAdmin.rpc('scoreboard_commit_mutation', {
    p_id: partido.id, p_expected_updated_at: expectedUpdatedAt ?? null,
    p_next: partido, p_kind: kind, p_history: history, p_history_id: historyId,
  });
  if (error) throw error;
  if (!data) throw Object.assign(new Error('El marcador cambió o el partido no está en juego. Actualizá y volvé a intentar.'), { status: 409 });
  return Object.fromEntries(SCOREBOARD_PARTIDO_SELECT.split(', ').filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
}

export function mountScoreboardRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails = [],
  io = null,
  nationsGamesPool = null,
  recoverNationsFinalization = null,
  nationsGamesEnabled = false,
  scoreboardSuspensionCandidateEnabled = false,
  scoreboardSuspensionRecoveryEnabled = false,
}) {
  const assertNationsScoreboardRead=(req,row)=>assertNationsScoreboardAudience(req,row,{db:supabaseAdmin,getAuthenticatedUser,getRole:user=>resolveAuthRole(user,{fetchUserRoleRowForAuthUser,legacySuperAdminEmails})});
  // Nations 57 operators may create/control contingency scoreboards only at the
  // tournament's own sede. The active grant is checked server-side; no admin_sede role.
  async function assertCanControlOrContingency(user, role, sedeId, partido = null) {
    try { assertCanControlScoreboard(role, sedeId); return 'role'; } catch (error) {
      // The contingency grant never authorizes an official tournament board,
      // another user's marker, or a marker that has been linked to a match.
      if (partido?.id != null && !await isOwnedContingencyScoreboard({pool:nationsGamesPool,partido,userId:user?.id})) throw error;
      const allowed = await canManageNationsContingencyScoreboard({ pool: nationsGamesPool, userId: user?.id, sedeId });
      if (!allowed) throw error;
      return 'contingency';
    }
  }
  if (scoreboardSuspensionCandidateEnabled === true || scoreboardSuspensionRecoveryEnabled === true) {
    installScoreboardSuspensionRoutesCandidate(app, {
      getAuthenticatedUser, fetchPartido, db: supabaseAdmin, allowTransitions: scoreboardSuspensionCandidateEnabled === true, allowResume: scoreboardSuspensionRecoveryEnabled === true || scoreboardSuspensionCandidateEnabled === true,
      resolveRole: user => resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }),
      assertCanControl: assertCanControlScoreboard,
      publishUpdate: row => emitScoreboardUpdate(io, row.id, row, supabaseAdmin, nationsGamesPool),
      presentPartido: row => enrichPartidoWithVenue(supabaseAdmin, row),
    });
  }
  installScoreboardWatchRoutes(app, {
    db: supabaseAdmin, boardColumns: `${SCOREBOARD_PARTIDO_SELECT}, revision`, authenticate: getAuthenticatedUser,
    authorize: async (user, row) => assertCanControlScoreboard(await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }), row.sede_id),
    present: row => enrichPartidoWithVenue(supabaseAdmin, row),
    publish: row => emitScoreboardUpdate(io, row.id, row, supabaseAdmin, nationsGamesPool),
    fetchHistory: id => fetchUltimoHistorialPunto(supabaseAdmin, id),
    assertHistory: assertLatestHistoryMatchesSnapshot,
    afterMutation: async (row, before) => {
      await maybeSyncTorneoAfterScoreboardTerminated(supabaseAdmin, row, before);
      await maybeProcessCasualPadcoinsAfterScoreboardTerminated(supabaseAdmin, row, before);
    },
  });
  async function saveAndEmit(partido, expectedUpdatedAt, options) {
    const saved = await savePartido(supabaseAdmin, partido, expectedUpdatedAt, options);
    await emitScoreboardUpdate(io, saved.id, saved, supabaseAdmin, nationsGamesPool);
    return enrichPartidoWithVenue(supabaseAdmin, saved);
  }

  const commandContext=(req,user,role)=>({authorizeLocked:async(row,client)=>{if(user)return assertCanControlScoreboard(role,row.sede_id);const hash=createHash('sha256').update(req.params.token).digest('hex');if(row.control_token_revoked_at!=null||row.control_token_hash!==hash)throw Object.assign(new Error('Token de control revocado'),{status:401});return readNationsControlDelegation(client,row,{lock:true,actorId:'control-token:'+hash});},requestId:req.body?.requestId,epoch:req.body?.epoch,actorId:user?.id|| (req.params?.token ? 'control-token:'+createHash('sha256').update(req.params.token).digest('hex'):null)});
  async function tryGamesMutation(partido,kind,context,team){
    if(!nationsGamesEnabled){if(context?.epoch!==undefined)throw Object.assign(new Error('GAME_STORE_UNAVAILABLE'),{code:'GAME_STORE_UNAVAILABLE',status:503});return null;}
    if(!nationsGamesPool)throw Object.assign(new Error('GAME_STORE_UNAVAILABLE'),{code:'GAME_STORE_UNAVAILABLE',status:503});
    const tracked=await nationsGamesPool.query('SELECT match_id FROM nations_marker_private.nations_marker_match WHERE match_id=$1',[partido.id]);
    if(!tracked.rows.length){if(context?.epoch!==undefined)throw Object.assign(new Error('GAME_TRACKING_MISSING'),{code:'GAME_TRACKING_MISSING',status:409});return null;}
    const out=await runGamesMutation({pool:nationsGamesPool,scoreboardId:partido.id,...context,kind,team,prepare:async locked=>{
      if(['reset','tiebreak'].includes(kind))assertScoreboardMutable(locked);else assertScoreboardScoringActive(locked);
      const scoringPolicy = await assertScoreboardScoringSupported(supabaseAdmin,locked);
      if(kind==='point'){const history=buildHistorialPuntoSnapshot(locked,team);registrarPunto(locked,team,scoringPolicy);return {next:locked,history};}
      if(kind==='reset'){resetPartidoCompleto(locked);return {next:locked};}
      if(kind==='tiebreak'){iniciarTiebreak(locked);return {next:locked};}
      const entry=await fetchUltimoHistorialPunto(supabaseAdmin,locked.id);
      if(!entry)throw Object.assign(new Error('No hay puntos para deshacer'),{status:400});
      assertLatestHistoryMatchesSnapshot(locked,entry);applyHistorialPuntoSnapshot(locked,entry);locked.historial_puntos=[];
      return {next:locked,historyId:entry.id};
    }});
    const saved=Object.fromEntries(SCOREBOARD_PARTIDO_SELECT.split(', ').filter(key=>Object.hasOwn(out.row,key)).map(key=>[key,out.row[key]]));
    // The final-point transaction owns a durable intent. Reconcile on both new
    // response and replay; periodic runtime recovery also covers no-client-retry.
    if(kind==='point'&&recoverNationsFinalization){try{await recoverNationsFinalization(saved.id);}catch{/* durable pending intent remains */}}
    await emitScoreboardUpdate(io,saved.id,saved,supabaseAdmin,nationsGamesPool);
    return {...await enrichPartidoWithVenue(supabaseAdmin,saved,nationsGamesPool),gamesEpoch:out.gamesEpoch,trackingStatus:out.trackingStatus};
  }
  async function handleRegistrarPunto(partido, equipo, context) {
    const tracked=await tryGamesMutation(partido,'point',context,equipo);if(tracked)return tracked;
    assertScoreboardScoringActive(partido);
    const scoringPolicy = await assertScoreboardScoringSupported(supabaseAdmin, partido);
    const expectedUpdatedAt = partido.updated_at;
    const estadoAntes = partido.estado;
    const history = buildHistorialPuntoSnapshot(partido, equipo);
    registrarPunto(partido, equipo, scoringPolicy);
    const saved = await savePartido(supabaseAdmin, partido, expectedUpdatedAt, { kind: 'point', history });
    await maybeSyncTorneoAfterScoreboardTerminated(supabaseAdmin, saved, estadoAntes);
    await maybeProcessCasualPadcoinsAfterScoreboardTerminated(supabaseAdmin, saved, estadoAntes);
    await emitScoreboardUpdate(io, saved.id, saved, supabaseAdmin, nationsGamesPool);
    return enrichPartidoWithVenue(supabaseAdmin, saved);
  }

  async function handleUndo(partido, context) {
    const tracked=await tryGamesMutation(partido,'undo',context);if(tracked)return tracked;
    assertScoreboardScoringActive(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    if (!Array.isArray(partido.historial_puntos) || partido.historial_puntos.length === 0) {
      throw Object.assign(new Error('No hay puntos para deshacer'), { status: 400 });
    }
    const expectedUpdatedAt = partido.updated_at;
    const entry = await fetchUltimoHistorialPunto(supabaseAdmin, partido.id);
    if (!entry) {
      const err = new Error('No hay puntos para deshacer');
      err.status = 400;
      throw err;
    }
    assertLatestHistoryMatchesSnapshot(partido, entry);
    applyHistorialPuntoSnapshot(partido, entry);
    partido.historial_puntos = [];
    return saveAndEmit(partido, expectedUpdatedAt, { kind: 'undo', historyId: entry.id });
  }

  async function handleDeshacer(partido, context) {
    const tracked=await tryGamesMutation(partido,'undo',context);if(tracked)return tracked;
    assertScoreboardScoringActive(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    if (!Array.isArray(partido.historial_puntos) || partido.historial_puntos.length === 0) {
      throw Object.assign(new Error('No hay puntos para deshacer'), { status: 400 });
    }
    const entry = await fetchUltimoHistorialPunto(supabaseAdmin, partido.id);
    if (entry) {
      const expectedUpdatedAt = partido.updated_at;
      assertLatestHistoryMatchesSnapshot(partido, entry);
      applyHistorialPuntoSnapshot(partido, entry);
      partido.historial_puntos = [];
      return saveAndEmit(partido, expectedUpdatedAt, { kind: 'undo', historyId: entry.id });
    }
    // Older markers can have the embedded snapshot without an external row.
    const expectedUpdatedAt = partido.updated_at;
    deshacerPunto(partido);
    return saveAndEmit(partido, expectedUpdatedAt);
  }

  async function handleSaque(partido) {
    assertScoreboardMutable(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    const expectedUpdatedAt = partido.updated_at;
    cambiarSaque(partido);
    return saveAndEmit(partido, expectedUpdatedAt);
  }

  async function handleTiebreak(partido, context) {
    const tracked=await tryGamesMutation(partido,'tiebreak',context);if(tracked)return tracked;
    assertScoreboardMutable(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    const expectedUpdatedAt = partido.updated_at;
    iniciarTiebreak(partido);
    return saveAndEmit(partido, expectedUpdatedAt);
  }

  async function handleCronometro(partido, accion, context) {
    if(accion==='reset'){const tracked=await tryGamesMutation(partido,'reset',context);if(tracked)return tracked;}
    assertScoreboardMutable(partido);
    const expectedUpdatedAt = partido.updated_at;
    if (accion === 'start') {
      startCronometro(partido);
    } else if (accion === 'pause') {
      pauseCronometro(partido);
    } else if (accion === 'reset') {
      await assertScoreboardScoringSupported(supabaseAdmin, partido);
      resetPartidoCompleto(partido);
    }
    return saveAndEmit(partido, expectedUpdatedAt);
  }

  app.post('/api/scoreboard/partidos/:id/control-token', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      const authMode = await assertCanControlOrContingency(user, role, partido.sede_id, partido);
      if (authMode === 'contingency') return res.status(403).json({error:'Usá el control autenticado del panel para este marcador de contingencia.'});

      const issued=nationsGamesEnabled&&nationsGamesPool?await issueNationsControlToken({pool:nationsGamesPool,scoreboardId:partido.id,issuerId:user.id}):null;
      const { controlToken, controlTokenCreatedAt } = issued||await persistControlTokenForScoreboard(supabaseAdmin,partido.id);

      return res.json({
        ok: true,
        scoreboard_id: partido.id,
        control_path: buildControlPath(controlToken),
        control_token: controlToken,
        control_token_created_at: controlTokenCreatedAt,
      });
    } catch (err) {
      console.error('❌ POST /api/scoreboard/partidos/:id/control-token:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al emitir token de control' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/revoke-control-token', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const revokedAt = new Date().toISOString();
      const { data, error } = await supabaseAdmin
        .from('scoreboard_partidos')
        .update({
          control_token_revoked_at: revokedAt,
          updated_at: revokedAt,
        })
        .eq('id', partido.id)
        .select('id')
        .limit(1);

      if (error) throw error;
      if (!data?.[0]) return res.status(404).json({ error: 'Partido no encontrado' });

      return res.json({ ok: true, scoreboard_id: partido.id, control_token_revoked_at: revokedAt });
    } catch (err) {
      console.error('❌ POST /api/scoreboard/partidos/:id/revoke-control-token:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al revocar token de control' });
    }
  });

  app.get('/api/scoreboard/control/:token', async (req, res) => {
    try {
      const partido = await resolveScoreboardByControlToken(supabaseAdmin, req.params.token);
      return res.json(await enrichPartidoWithVenue(supabaseAdmin, partido));
    } catch (err) {
      console.error(
        '❌ GET /api/scoreboard/control/:token:',
        err.message,
        maskControlTokenForLog(req.params.token),
      );
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener marcador por token' });
    }
  });

  app.post(
    '/api/scoreboard/control/:token/punto/:equipo',
    scoreboardControlWriteRateLimit,
    async (req, res) => {
      try {
        const equipo = String(req.params.equipo || '').toUpperCase();
        if (!['A', 'B'].includes(equipo)) {
          return res.status(400).json({ error: 'Equipo debe ser A o B' });
        }

        const partido = await resolveScoreboardByControlToken(supabaseAdmin, req.params.token);
        const enriched = await handleRegistrarPunto(partido, equipo, commandContext(req,null));
        return res.json(enriched);
      } catch (err) {
        console.error(
          '❌ POST /api/scoreboard/control/:token/punto/:equipo:',
          err.message,
          maskControlTokenForLog(req.params.token),
        );
        return sendHttpError(res, err, { fallbackMessage: 'Error al registrar punto' });
      }
    },
  );

  app.post(
    '/api/scoreboard/control/:token/undo',
    scoreboardControlWriteRateLimit,
    async (req, res) => {
      try {
        const partido = await resolveScoreboardByControlToken(supabaseAdmin, req.params.token);
        const enriched = await handleUndo(partido, commandContext(req,null));
        return res.json(enriched);
      } catch (err) {
        console.error(
          '❌ POST /api/scoreboard/control/:token/undo:',
          err.message,
          maskControlTokenForLog(req.params.token),
        );
        return sendHttpError(res, err, { fallbackMessage: 'Error al deshacer punto' });
      }
    },
  );

  app.post(
    '/api/scoreboard/control/:token/deshacer',
    scoreboardControlWriteRateLimit,
    async (req, res) => {
      try {
        const partido = await resolveScoreboardByControlToken(supabaseAdmin, req.params.token);
        const enriched = await handleDeshacer(partido, commandContext(req,null));
        return res.json(enriched);
      } catch (err) {
        console.error(
          '❌ POST /api/scoreboard/control/:token/deshacer:',
          err.message,
          maskControlTokenForLog(req.params.token),
        );
        return sendHttpError(res, err, { fallbackMessage: 'Error al deshacer punto' });
      }
    },
  );

  app.post(
    '/api/scoreboard/control/:token/saque',
    scoreboardControlWriteRateLimit,
    async (req, res) => {
      try {
        const partido = await resolveScoreboardByControlToken(supabaseAdmin, req.params.token);
        const enriched = await handleSaque(partido);
        return res.json(enriched);
      } catch (err) {
        console.error(
          '❌ POST /api/scoreboard/control/:token/saque:',
          err.message,
          maskControlTokenForLog(req.params.token),
        );
        return sendHttpError(res, err, { fallbackMessage: 'Error al cambiar saque' });
      }
    },
  );

  app.post(
    '/api/scoreboard/control/:token/tiebreak',
    scoreboardControlWriteRateLimit,
    async (req, res) => {
      try {
        const partido = await resolveScoreboardByControlToken(supabaseAdmin, req.params.token);
        const enriched = await handleTiebreak(partido, commandContext(req,null));
        return res.json(enriched);
      } catch (err) {
        console.error(
          '❌ POST /api/scoreboard/control/:token/tiebreak:',
          err.message,
          maskControlTokenForLog(req.params.token),
        );
        return sendHttpError(res, err, { fallbackMessage: 'Error al iniciar tie-break' });
      }
    },
  );

  app.post(
    '/api/scoreboard/control/:token/cronometro/:accion',
    scoreboardControlWriteRateLimit,
    async (req, res) => {
      try {
        const accion = String(req.params.accion || '').toLowerCase();
        if (!['start', 'pause', 'reset'].includes(accion)) {
          return res.status(400).json({ error: 'Acción inválida. Usar start, pause o reset' });
        }

        const partido = await resolveScoreboardByControlToken(supabaseAdmin, req.params.token);
        const enriched = await handleCronometro(partido, accion, commandContext(req,null));
        return res.json(enriched);
      } catch (err) {
        console.error(
          '❌ POST /api/scoreboard/control/:token/cronometro/:accion:',
          err.message,
          maskControlTokenForLog(req.params.token),
        );
        return sendHttpError(res, err, { fallbackMessage: 'Error en cronómetro' });
      }
    },
  );

  app.post('/api/scoreboard/partidos', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const {
        sede_id,
        torneo_id = null,
        torneo_nombre = null,
        cancha = null,
        equipo_a_nombre,
        equipo_b_nombre,
        equipo_a_jugadores = [],
        equipo_b_jugadores = [],
        saque_actual = 'A',
        color_a = '#1a3a6e',
        color_b = '#6e1a1a',
        jersey_a1,
        jersey_a2,
        jersey_a3,
        jersey_a4,
        jersey_b1,
        jersey_b2,
        jersey_b3,
        jersey_b4,
      } = req.body || {};

      const sid = parseSedeId(sede_id);
      if (!sid) return res.status(400).json({ error: 'sede_id inválido' });
      if (!equipo_a_nombre || !equipo_b_nombre) {
        return res.status(400).json({ error: 'equipo_a_nombre y equipo_b_nombre son requeridos' });
      }

      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      const authMode = await assertCanControlOrContingency(user, role, sid, {partido_torneo_id:null,torneo_id:null});
      if (authMode === 'contingency') {
        const forbiddenLinks = ['torneo_id','torneo_nombre','partido_abierto_id','reserva_id','partido_torneo_id'];
        if (forbiddenLinks.some(key => req.body?.[key] != null && req.body[key] !== '')) return res.status(403).json({error:'Un marcador de contingencia no puede vincularse a un torneo, reserva o partido.'});
      }

      const jugadoresA = Array.isArray(equipo_a_jugadores) ? equipo_a_jugadores : [];
      const jugadoresB = Array.isArray(equipo_b_jugadores) ? equipo_b_jugadores : [];
      const resolvedJerseysA = [1, 2, 3, 4].map((slot, idx) => resolveJerseyNumber(
        [jersey_a1, jersey_a2, jersey_a3, jersey_a4][idx] ?? jugadoresA[idx]?.jersey ?? jugadoresA[idx]?.numero,
        slot,
      ));
      const resolvedJerseysB = [1, 2, 3, 4].map((slot, idx) => resolveJerseyNumber(
        [jersey_b1, jersey_b2, jersey_b3, jersey_b4][idx] ?? jugadoresB[idx]?.jersey ?? jugadoresB[idx]?.numero,
        slot,
      ));

      const row = {
        sede_id: sid,
        torneo_id: authMode === 'contingency' ? null : (torneo_id || null),
        torneo_nombre: torneo_nombre ? String(torneo_nombre).trim() : null,
        cancha,
        ...pickScoreboardPartidoLinks(req.body),
        equipo_a_nombre: String(equipo_a_nombre).trim(),
        equipo_b_nombre: String(equipo_b_nombre).trim(),
        equipo_a_jugadores: jugadoresA.map((j, idx) => ({
          ...j,
          numero: resolvedJerseysA[idx],
          jersey: resolvedJerseysA[idx],
          nombre: String(j?.nombre ?? j?.name ?? `Jugador ${idx + 1}`).trim() || `Jugador ${idx + 1}`,
        })),
        equipo_b_jugadores: jugadoresB.map((j, idx) => ({
          ...j,
          numero: resolvedJerseysB[idx],
          jersey: resolvedJerseysB[idx],
          nombre: String(j?.nombre ?? j?.name ?? `Jugador ${idx + 1}`).trim() || `Jugador ${idx + 1}`,
        })),
        jersey_a1: resolvedJerseysA[0],
        jersey_a2: resolvedJerseysA[1],
        jersey_a3: resolvedJerseysA[2],
        jersey_a4: resolvedJerseysA[3],
        jersey_b1: resolvedJerseysB[0],
        jersey_b2: resolvedJerseysB[1],
        jersey_b3: resolvedJerseysB[2],
        jersey_b4: resolvedJerseysB[3],
        saque_actual: saque_actual === 'B' ? 'B' : 'A',
        color_a: String(color_a || '#1a3a6e').trim(),
        color_b: String(color_b || '#6e1a1a').trim(),
        ...pickColorUniformes(req.body),
        estado: 'pendiente',
      };

      const { data, error } = await supabaseAdmin
        .from('scoreboard_partidos')
        .insert(row)
        .select(SCOREBOARD_PARTIDO_SELECT)
        .limit(1);

      if (error) throw error;
      const created = Array.isArray(data) ? data[0] : data;
      if (authMode === 'contingency') {
        if (!nationsGamesPool) throw new Error('No se pudo registrar la propiedad del marcador.');
        await nationsGamesPool.query(
          'INSERT INTO public.scoreboard_contingency_owners(scoreboard_id,user_id) VALUES($1,$2)',
          [created.id, user.id],
        );
      }
      if (!created) throw new Error('No se pudo crear el partido');

      const enriched = await enrichPartidoWithVenue(supabaseAdmin, created);
      await emitScoreboardUpdate(io, created.id, created, supabaseAdmin, nationsGamesPool);
      return res.status(201).json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/partidos:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al crear partido' });
    }
  });

  app.get('/api/scoreboard/partidos', async (req, res) => {
    try {
      const sedeId = parseSedeId(req.query.sede_id);
      if (!sedeId) {
        return res.status(400).json({ error: 'sede_id query param es requerido' });
      }

      const { data, error } = await supabaseAdmin
        .from('scoreboard_partidos')
        .select(SCOREBOARD_PARTIDO_SELECT)
        .eq('sede_id', sedeId)
        .order('created_at', { ascending: false });

      if (error) throw error;

      const partidos = await Promise.all(
        (data ?? []).map(async(row) => {await assertNationsScoreboardRead(req,row);return enrichPartidoWithVenue(supabaseAdmin,row,nationsGamesPool);}),
      );
      return res.json({ partidos });
    } catch (err) {
      console.error('❌ GET /api/scoreboard/partidos:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al listar partidos' });
    }
  });

  app.get('/api/scoreboard/partidos/:id', async (req, res) => {
    try {
      if (!isScoreboardReadId(req.params.id)) {
        return res.status(400).json({ok:false,error:'Identificador de marcador inválido.'});
      }
      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      await assertNationsScoreboardRead(req,partido);
      let canControlContingency = false;
      try {
        const auth = await getAuthenticatedUser(req);
        if (auth?.user?.id && await isOwnedContingencyScoreboard({pool:nationsGamesPool,partido,userId:auth.user.id})) {
          canControlContingency = await canManageNationsContingencyScoreboard({pool:nationsGamesPool,userId:auth.user.id,sedeId:partido.sede_id});
        }
      } catch { /* public read remains available */ }
      return res.json({ ...(await enrichPartidoWithVenue(supabaseAdmin, partido, nationsGamesPool)), can_control: canControlContingency, scoreboard_suspension_candidate_enabled: scoreboardSuspensionCandidateEnabled === true, scoreboard_suspension_resume_enabled: scoreboardSuspensionRecoveryEnabled === true || scoreboardSuspensionCandidateEnabled === true, scoreboard_partial_correction_enabled: true });
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ GET /api/scoreboard/partidos/:id:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener partido' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/correccion-parcial', async (req, res) => {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth.user) return res.status(auth.status || 401).json({ error: 'No autorizado' });
      const marker = await fetchPartido(supabaseAdmin, req.params.id);
      await assertCanControlOrContingency(auth.user, await resolveAuthRole(auth.user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }), marker.sede_id, marker);
      const scoringPolicy = await assertScoreboardScoringSupported(supabaseAdmin, marker);
      if ((isNapoliGroupsPolicy(scoringPolicy) && Number(marker.sets_a) === 1 && Number(marker.sets_b) === 1) || marker.historial_sets?.some(set => set.type === 'super_tiebreak')) throw Object.assign(new Error('Super tie-break corrections require point undo.'), { status: 409, code: 'SUPER_TIEBREAK_POINT_UNDO_REQUIRED' });
      const input = validatePartialCorrection(req.body);
      if (isNapoliGroupsPolicy(scoringPolicy) && input.state.sets_a === 1 && input.state.sets_b === 1) throw Object.assign(new Error('Super tie-break corrections require point undo.'), { status: 409, code: 'SUPER_TIEBREAK_POINT_UNDO_REQUIRED' });
      const { data, error } = await supabaseAdmin.rpc('scoreboard_correct_partial', { p_id: marker.id, p_expected: input.updatedAt, p_actor: auth.user.id, p_reason: input.reason, p_score: input.state });
      if (error?.code === '55000') return res.status(409).json({error:'El partido no permite corregir el parcial en su estado actual.'});
      if (error) throw error;
      if (!data) return res.status(409).json({error:'El marcador cambió. Actualiza y revisa antes de confirmar.'});
      try { await emitScoreboardUpdate(io, data.id, data, supabaseAdmin, nationsGamesPool); } catch { /* polling can recover */ }
      let presented = data;
      try { presented = await enrichPartidoWithVenue(supabaseAdmin, data); } catch { /* the correction has already committed */ }
      return res.json(presented);
    } catch (err) { return sendHttpError(res, err, { fallbackMessage: 'No se pudo corregir el parcial.' }); }
  });

  app.get('/api/scoreboard/partidos/:id/correcciones', async (req, res) => {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth.user) return res.status(auth.status || 401).json({error:'No autorizado'});
      const marker = await fetchPartido(supabaseAdmin, req.params.id);
      await assertCanControlOrContingency(auth.user, await resolveAuthRole(auth.user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }), marker.sede_id, marker);
      const {data,error}=await supabaseAdmin.from('scoreboard_partial_correction_audit').select('id,scoreboard_id,actor_id,reason,previous_score,corrected_score,created_at').eq('scoreboard_id',marker.id).order('created_at',{ascending:false}).limit(100);
      if(error) throw error;
      return res.json({correcciones:data||[]});
    } catch(err) { return sendHttpError(res,err,{fallbackMessage:'No se pudo consultar el historial.'}); }
  });

  app.patch('/api/scoreboard/partidos/:id', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      const authMode = await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const body = req.body ?? {};
      if (authMode === 'contingency' && ['torneo_id','torneo_nombre','partido_abierto_id','reserva_id','partido_torneo_id'].some(key => Object.hasOwn(body,key))) return res.status(403).json({error:'Un marcador de contingencia no puede vincularse ni cambiar de dueño.'});
      const patch = { ...pickColorUniformes(body) };

      const passthrough = [
        'equipo_a_nombre', 'equipo_b_nombre', 'equipo_a_jugadores', 'equipo_b_jugadores',
        'cancha', 'torneo_nombre', 'torneo_id', 'saque_actual', 'color_a', 'color_b',
        'jersey_a1', 'jersey_a2', 'jersey_a3', 'jersey_a4',
        'jersey_b1', 'jersey_b2', 'jersey_b3', 'jersey_b4',
      ];
      for (const key of passthrough) {
        if (Object.prototype.hasOwnProperty.call(body, key)) patch[key] = body[key];
      }

      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ error: 'Ningún campo reconocido para actualizar' });
      }

      // Check both persisted and proposed links: neither detaching Pickleball nor
      // attaching it together with a serve change may bypass containment.
      if (Object.hasOwn(patch, 'saque_actual') || Object.hasOwn(patch, 'torneo_id')) {
        await assertScoreboardScoringSupported(supabaseAdmin, partido);
        if (Object.hasOwn(patch, 'torneo_id') && patch.torneo_id !== partido.torneo_id) {
          await assertScoreboardScoringSupported(supabaseAdmin, { ...partido, torneo_id: patch.torneo_id });
        }
      }

      const previousTime = Date.parse(partido.updated_at || '');
      const nextTime = new Date(Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0)).toISOString();
      let update = supabaseAdmin
        .from('scoreboard_partidos')
        .update({ ...patch, updated_at: nextTime })
        .eq('id', partido.id);
      update = partido.updated_at == null ? update.is('updated_at', null) : update.eq('updated_at', partido.updated_at);
      const { data, error } = await update
        .select(SCOREBOARD_PARTIDO_SELECT)
        .limit(1);

      if (error) throw error;
      const updated = Array.isArray(data) ? data[0] : data;
      if (!updated) return res.status(409).json({ error: 'El marcador cambió. Actualizá y volvé a intentar.' });

      const enriched = await enrichPartidoWithVenue(supabaseAdmin, updated);
      await emitScoreboardUpdate(io, updated.id, updated, supabaseAdmin, nationsGamesPool);
      return res.json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ PATCH /api/scoreboard/partidos/:id:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al actualizar partido' });
    }
  });

  app.get('/api/scoreboard/cancha-activa/:sedeId/:cancha', async (req, res) => {
    try {
      const sid = parseSedeId(req.params.sedeId);
      if (!sid) return res.status(400).json({ error: 'sede_id inválido' });

      const cancha = decodeURIComponent(String(req.params.cancha || '').trim());
      if (!cancha) return res.status(400).json({ error: 'cancha inválida' });

      const partido = await resolveScoreboardForCancha(supabaseAdmin, sid, cancha, {
        select: SCOREBOARD_CANCHA_RESOLVER_SELECT,
      });
      if (!partido || !isPartidoActivo(partido.estado)) {
        return res.json({ activo: false });
      }

      await assertNationsScoreboardRead(req,partido);
      const jugadores = mapScoreboardJugadoresTempPublic(
        await fetchJugadoresTempByPartido(supabaseAdmin, partido.id),
      );
      const safeRow=await safeNationsScoreboardProjection(supabaseAdmin,partido,{pool:nationsGamesPool});
      const publicPlayers=safeRow===partido?jugadores:jugadores.map(p=>Object.fromEntries(['nombre','apellido','jersey','numero','equipo'].filter(k=>p[k]!=null).map(k=>[k,p[k]])));

      return res.json({
        partido_id: partido.id,
        nombre_a: partido.equipo_a_nombre,
        nombre_b: partido.equipo_b_nombre,
        jugadores:publicPlayers,
      });
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ GET /api/scoreboard/cancha-activa/:sedeId/:cancha:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener cancha activa' });
    }
  });

  app.post('/api/scoreboard/jugador-temp', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status ?? 401).json({ error: authError ?? 'No autorizado' });

      const body = req.body ?? {};
      const partidoId = String(body.partido_id ?? '').trim();
      if (!partidoId) {
        return res.status(400).json({ error: 'partido_id es requerido' });
      }

      const equipo = parseEquipoQr(body.equipo);
      const slot = parseSlotQr(body.slot);
      const nombre = String(body.nombre ?? '').trim();
      if (!nombre) {
        return res.status(400).json({ error: 'nombre es requerido' });
      }

      const partido = await fetchPartido(supabaseAdmin, partidoId);
      if (!isPartidoActivo(partido.estado)) {
        return res.status(400).json({ error: 'El partido ya terminó' });
      }

      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const numero = body.numero != null && body.numero !== ''
        ? resolveJerseyNumber(body.numero, slot)
        : null;
      const fotoUrl = body.foto_url != null && String(body.foto_url).trim() !== ''
        ? String(body.foto_url).trim().slice(0, 2048)
        : null;
      const userId = body.user_id != null && String(body.user_id).trim() !== ''
        ? String(body.user_id).trim()
        : null;

      const row = {
        partido_id: partidoId,
        equipo,
        slot,
        nombre: nombre.slice(0, 120),
        numero,
        foto_url: fotoUrl,
        user_id: userId,
        updated_at: new Date().toISOString(),
      };

      const saved = await upsertJugadorTemp(supabaseAdmin, row);
      return res.status(201).json({ jugador: saved ?? row });
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/jugador-temp:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al guardar jugador temporal' });
    }
  });

  app.get('/api/scoreboard/jugadores-temp/:partidoId', async (req, res) => {
    try {
      const partidoId = String(req.params.partidoId ?? '').trim();
      if (!partidoId) {
        return res.status(400).json({ error: 'partidoId inválido' });
      }

      const row=await fetchPartido(supabaseAdmin,partidoId);
      await assertNationsScoreboardRead(req,row);
      const jugadores = mapScoreboardJugadoresTempPublic(
        await fetchJugadoresTempByPartido(supabaseAdmin, partidoId),
      );
      const projected=await safeNationsScoreboardProjection(supabaseAdmin,row,{pool:nationsGamesPool});
      return res.json({ jugadores:projected===row?jugadores:jugadores.map(p=>Object.fromEntries(['nombre','apellido','jersey','numero','equipo'].filter(k=>p[k]!=null).map(k=>[k,p[k]]))) });
    } catch (err) {
      console.error('❌ GET /api/scoreboard/jugadores-temp/:partidoId:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener jugadores temporales' });
    }
  });

  app.get('/api/scoreboard/event/:eventId/cancha/:cancha', async (req, res) => {
    try {
      const eventId = Number(req.params.eventId);
      if (!Number.isSafeInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'event_id inválido' });
      const cancha = decodeURIComponent(String(req.params.cancha || '').trim());
      if (!cancha) return res.status(400).json({ error: 'cancha inválida' });
      const { data: candidates, error } = await supabaseAdmin
        .from('scoreboard_partidos')
        .select(SCOREBOARD_CANCHA_RESOLVER_SELECT)
        .eq('torneo_id', eventId)
        .eq('cancha', cancha)
        .not('estado', 'in', '(terminado,finalizado)');
      if (error) throw error;
      const partidosById = await fetchPartidosMapByIds(supabaseAdmin, (candidates ?? []).map(row => row.partido_torneo_id).filter(Boolean));
      const selected = pickScoreboardForCancha(candidates ?? [], partidosById);
      const { data: slotRows, error: slotError } = await supabaseAdmin.from('torneo_nations_schedule_slots').select('slot_key,partido_id,orden,court_label,inicio').eq('torneo_id', eventId).eq('court_label', Number(cancha) || cancha);
      if (slotError) throw Object.assign(new Error('No se pudo leer la programación de la cancha.'), {status:503, code:'SCHEDULE_SLOTS_UNAVAILABLE'});
      const slotIds = slotRows.map(row => row.partido_id).filter(Boolean);
      const { data: matchRows } = slotIds.length ? await supabaseAdmin.from('partidos').select('id,equipo_a_id,equipo_b_id,estado,fecha_hora').in('id', slotIds) : {data:[]};
      const slotTeamIds = (matchRows ?? []).flatMap(row => [row.equipo_a_id,row.equipo_b_id]).filter(Boolean);
      const { data: teamRows } = slotTeamIds.length ? await supabaseAdmin.from('equipos').select('id,nombre').in('id', slotTeamIds) : {data:[]};
      const teamNames = new Map((teamRows ?? []).map(row => [String(row.id), String(row.nombre || '')]));
      const { data: eventRow } = await supabaseAdmin.from('torneo_nations_planes').select('plan').eq('torneo_id', eventId).maybeSingle();
      const countries = nationsCountryByTeam(eventRow?.plan);
      const matchesForSlots = (matchRows ?? []).map(row => ({...row, equipo_a_nombre:teamNames.get(String(row.equipo_a_id)) || null, equipo_b_nombre:teamNames.get(String(row.equipo_b_id)) || null, equipo_a_pais_iso:countries[String(row.equipo_a_id)] || null, equipo_b_pais_iso:countries[String(row.equipo_b_id)] || null}));
      const ordered = selectCourtNext({boards:candidates ?? [], slots:slotRows, matches:matchesForSlots, courtLabel:cancha});
      const selectedLive = selected && String(selected.estado || '').toLowerCase() === 'en_curso';
      let next = ordered.kind === 'next' ? preparedNextMatchDto(ordered.match, ordered.slot) : null;
      if (ordered.kind === 'next-board') next = await enrichPartidoWithVenue(supabaseAdmin, ordered.board, nationsGamesPool);
      const partido = selectedLive ? await enrichPartidoWithVenue(supabaseAdmin, selected, nationsGamesPool) : null;
      return res.json({ partido, next, generated_at: new Date().toISOString() });
    } catch (err) {
      console.error('❌ GET /api/scoreboard/event/:eventId/cancha/:cancha:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener el próximo partido por cancha' });
    }
  });

  app.get('/api/scoreboard/cancha/:sedeId/:cancha', async (req, res) => {
    try {
      const sid = parseSedeId(req.params.sedeId);
      if (!sid) return res.status(400).json({ error: 'sede_id inválido' });

      const cancha = decodeURIComponent(String(req.params.cancha || '').trim());
      if (!cancha) return res.status(400).json({ error: 'cancha inválida' });

      const partido = await resolveScoreboardForCancha(supabaseAdmin, sid, cancha, {
        select: SCOREBOARD_PARTIDO_SELECT,
      });
      if (!partido) {
        return res.json({ partido: null });
      }

      await assertNationsScoreboardRead(req,partido);
      return res.json({
        partido: await enrichPartidoWithVenue(supabaseAdmin, partido),
      });
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ GET /api/scoreboard/cancha/:sedeId/:cancha:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener partido por cancha' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/punto/:equipo', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const equipo = String(req.params.equipo || '').toUpperCase();
      if (!['A', 'B'].includes(equipo)) {
        return res.status(400).json({ error: 'Equipo debe ser A o B' });
      }

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const enriched = await handleRegistrarPunto(partido, equipo, commandContext(req,user,role));
      return res.json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/partidos/:id/punto/:equipo:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al registrar punto' });
    }
  });

  app.get('/api/scoreboard/partidos/:id/historial', async (req, res) => {
    try {
      const partidoId = String(req.params.id ?? '').trim();
      if (!partidoId) {
        return res.status(400).json({ error: 'partidoId inválido' });
      }

      await assertNationsScoreboardRead(req,await fetchPartido(supabaseAdmin,partidoId));
      const historial = await fetchHistorialPuntos(supabaseAdmin, partidoId);
      return res.json({ historial });
    } catch (err) {
      console.error('❌ GET /api/scoreboard/partidos/:id/historial:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener historial de puntos' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/undo', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const enriched = await handleUndo(partido, commandContext(req,user,role));
      return res.json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/partidos/:id/undo:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al deshacer punto' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/deshacer', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const enriched = await handleDeshacer(partido, commandContext(req,user,role));
      return res.json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/partidos/:id/deshacer:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al deshacer punto' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/saque', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const enriched = await handleSaque(partido);
      return res.json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/partidos/:id/saque:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al cambiar saque' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/tiebreak', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const enriched = await handleTiebreak(partido, commandContext(req,user,role));
      return res.json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/partidos/:id/tiebreak:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al iniciar tie-break' });
    }
  });

  app.post('/api/scoreboard/partidos/:id/cronometro/:accion', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const accion = String(req.params.accion || '').toLowerCase();
      if (!['start', 'pause', 'reset'].includes(accion)) {
        return res.status(400).json({ error: 'Acción inválida. Usar start, pause o reset' });
      }

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      await assertCanControlOrContingency(user, role, partido.sede_id, partido);

      const enriched = await handleCronometro(partido, accion, commandContext(req,user,role));
      return res.json(enriched);
    } catch (err) {
      const st = err.status || 500;
      console.error('❌ POST /api/scoreboard/partidos/:id/cronometro/:accion:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error en cronómetro' });
    }
  });

  app.get('/api/scoreboard/sponsors/:sedeId', async (req, res) => {
    try {
      const sid = parseSedeId(req.params.sedeId);
      if (!sid) return res.status(400).json({ error: 'sede_id inválido' });

      const { data, error } = await supabaseAdmin
        .from('scoreboard_sponsors')
        .select('id, nombre, categoria, logo_url, orden')
        .eq('sede_id', sid)
        .eq('activo', true)
        .order('orden', { ascending: true });

      if (error) throw error;
      return res.json({ sponsors: data || [] });
    } catch (err) {
      console.error('❌ GET /api/scoreboard/sponsors/:sedeId:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener sponsors' });
    }
  });
}

export function initScoreboardSocket(io,access=null) {
  io.on('connection', (socket) => {
    socket.on('scoreboard:join', async ({ partidoId }) => {
      if (!partidoId) return;
      if(access?.resolvePracticeBoard){try{if(await access.resolvePracticeBoard(partidoId)){socket.join(`scoreboard:${partidoId}`);return;}}catch{} }
      if(access){try{const row=await fetchPartido(access.supabaseAdmin,partidoId);const token=socket.handshake?.auth?.token;const req={headers:token?{authorization:`Bearer ${token}`}:{}};await assertNationsScoreboardAudience(req,row,{db:access.supabaseAdmin,getAuthenticatedUser:access.getAuthenticatedUser,getRole:access.getRole});}catch(error){socket.emit('scoreboard:access-denied',{code:error.code??'SCOREBOARD_NOT_AVAILABLE'});return;}}
      socket.join(`scoreboard:${partidoId}`);
    });

    socket.on('scoreboard:leave', ({ partidoId }) => {
      if (!partidoId) return;
      socket.leave(`scoreboard:${partidoId}`);
    });
  });
}
