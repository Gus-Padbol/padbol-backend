import {assertReservaScoreboardDue} from '../lib/reservaScoreboardTime.js';
import {sedeOperationAuditEnabled,boundedPublicName} from '../lib/sedeOperationAudit.js';
import {mountScoreboardScreenConfig} from './scoreboardScreenConfig.js';
import {mountScoreboardFreeMatches} from './scoreboardFreeMatches.js';
import {pickScoreboardPresentationPatch} from '../src/scoreboard/scoreboardPresentationPatch.js';
import { validateCasualPartialCorrection } from '../src/scoreboard/casualPartialCorrection.js';
import { installCasualPolicyAdapter, hydrateCasualPolicy, commitScoreboardMutation, stripCasualVirtuals, commitCasualPartialCorrection } from '../src/scoreboard/casualPolicyHydration.js';
import {createHash} from 'node:crypto';
import {issueNationsControlToken,readNationsControlDelegation} from '../src/scoreboard/nationsControlDelegation.js';
import {runGamesMutation} from '../lib/torneos/nationsGamesMutationTransaction.js';
import {isScoreboardReadId} from '../lib/scoreboardReadId.js';
import { installScoreboardWatchRoutes } from '../src/scoreboard/scoreboardWatchRoutes.js';
import { validatePartialCorrection } from '../src/scoreboard/scoreboardPartialCorrection.js';
import { canCorrectFinalScore, validateFinalCorrection } from '../src/scoreboard/scoreboardFinalCorrection.js';
import { installScoreboardSuspensionRoutesCandidate } from '../src/scoreboard/scoreboardSuspensionRoutesCandidate.js';
import {assertNationsScoreboardAudience,safeNationsScoreboardProjection} from '../lib/torneos/nationsPublicAccess.js';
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
import { assertScoreboardScoringSupported } from '../src/scoreboard/scoreboardSportGuard.js';
import { scoreboardControlWriteRateLimit } from '../lib/rateLimit.js';
import { mapScoreboardJugadoresTempPublic } from '../lib/scoreboardPublic.js';
import {
  assertScoreboardMutable,
  assertScoreboardScoringActive,
  assertScoreboardUndoAllowed,
  isScoreboardTerminated,
  resolveScoreboardByControlToken,
} from '../src/scoreboard/scoreboardControlAuth.js';
import {
  buildControlPath,
  maskControlTokenForLog,
} from '../src/scoreboard/scoreboardControlToken.js';
import { persistControlTokenForScoreboard } from '../src/scoreboard/scoreboardControlTokenService.js';
import {
  resolveScoreboardForCancha,
  SCOREBOARD_CANCHA_RESOLVER_SELECT,
} from '../src/scoreboard/scoreboardCanchaResolver.js';
import { syncScoreboardToTorneoPartido } from '../src/scoreboard/scoreboardTorneoSyncService.js';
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

function assertCanControlScoreboard(role, sedeId) {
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
  'cronometro_inicio', 'cronometro_pausado', 'cronometro_segundos', 'tv_pause_started_at',
  'created_at', 'updated_at', 'tv_plate_off', 'tv_pause_reason',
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
  return !isScoreboardEstadoTerminado(estado);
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

async function enrichPartidoWithVenue(supabaseAdmin, partido, pool=null) {
  const ctx = await loadVenueContext(supabaseAdmin, partido?.sede_id);
  return enrichPartidoResponse(await safeNationsScoreboardProjection(supabaseAdmin,await hydrateCasualPolicy(supabaseAdmin,partido),{pool}), ctx);
}

async function emitScoreboardUpdate(io, partidoId, partido, supabaseAdmin = null, pool=null) {
  if (!io) return;
  const ctx = supabaseAdmin
    ? await loadVenueContext(supabaseAdmin, partido?.sede_id)
    : {
      sedeNombre: partido?.sede_nombre ?? null,
      canchas: [],
    };
  const payload = enrichPartidoResponse(supabaseAdmin?await safeNationsScoreboardProjection(supabaseAdmin,await hydrateCasualPolicy(supabaseAdmin,partido),{pool}):partido, ctx);
  io.to(`scoreboard:${partidoId}`).emit('scoreboard:update', payload);
}

// Post-commit notification must never turn a confirmed scoreboard mutation into
// a 500 that invites the client to apply the point again. Persistence, auth and
// scoring errors still propagate; only the external emit is best-effort.
async function emitScoreboardUpdateSafe(io, partidoId, partido, supabaseAdmin = null, pool = null) {
  try {
    await emitScoreboardUpdate(io, partidoId, partido, supabaseAdmin, pool);
    return true;
  } catch (error) {
    console.error('⚠️ Marcador persistido; notificación no emitida:', error?.message || error);
    return false;
  }
}

async function fetchPartido(supabaseAdmin, partidoId) {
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
  return hydrateCasualPolicy(supabaseAdmin, data);
}

async function savePartido(supabaseAdmin, partido, expectedUpdatedAt, { kind = 'update', history = null, historyId = null, auditContext = null } = {}) {
  const { data, error } = await commitScoreboardMutation(supabaseAdmin, partido, {
    p_id: partido.id, p_expected_updated_at: expectedUpdatedAt ?? null,
    p_next: partido, p_kind: kind, p_history: history, p_history_id: historyId,
    ...(auditContext ? { p_audit_context: auditContext } : {}),
  });
  if (error) throw error;
  if (!data) throw Object.assign(new Error('El marcador cambió o el partido no está en juego. Actualizá y volvé a intentar.'), { status: 409 });
  return Object.fromEntries(SCOREBOARD_PARTIDO_SELECT.split(', ').filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
}

export function createNationsPublicScoreboardPublisher({io,supabaseAdmin,pool}) {
 return async scoreboardId=>{if(!io||!pool)return;const row=await fetchPartido(supabaseAdmin,scoreboardId);await emitScoreboardUpdate(io,scoreboardId,row,supabaseAdmin,pool);};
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
  casualScoringPolicyEnabled = false,
  scoreboardSuspensionCandidateEnabled = false,
  scoreboardSuspensionRecoveryEnabled = false,
  env = process.env,
}) {
  const publicLineupPool=nationsGamesEnabled?nationsGamesPool:null;
  installCasualPolicyAdapter(supabaseAdmin, { enabled: casualScoringPolicyEnabled, pool: publicLineupPool });
  const assertNationsScoreboardRead=(req,row)=>assertNationsScoreboardAudience(req,row,{db:supabaseAdmin,getAuthenticatedUser,getRole:user=>resolveAuthRole(user,{fetchUserRoleRowForAuthUser,legacySuperAdminEmails})});
  if (scoreboardSuspensionCandidateEnabled === true || scoreboardSuspensionRecoveryEnabled === true) {
    installScoreboardSuspensionRoutesCandidate(app, {
      getAuthenticatedUser, fetchPartido, db: supabaseAdmin, allowTransitions: scoreboardSuspensionCandidateEnabled === true, allowResume: scoreboardSuspensionRecoveryEnabled === true || scoreboardSuspensionCandidateEnabled === true,
      resolveRole: user => resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }),
      assertCanControl: assertCanControlScoreboard,
      publishUpdate: row => emitScoreboardUpdate(io, row.id, row, supabaseAdmin, publicLineupPool),
      presentPartido: row => enrichPartidoWithVenue(supabaseAdmin, row, publicLineupPool),
    });
  }
  installScoreboardWatchRoutes(app, {
    db: supabaseAdmin, boardColumns: `${SCOREBOARD_PARTIDO_SELECT}, revision`, authenticate: getAuthenticatedUser,
    authorize: async (user, row) => assertCanControlScoreboard(await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }), row.sede_id),
    present: row => enrichPartidoWithVenue(supabaseAdmin, row, publicLineupPool),
    publish: row => emitScoreboardUpdateSafe(io, row.id, row, supabaseAdmin, publicLineupPool),
    fetchHistory: id => fetchUltimoHistorialPunto(supabaseAdmin, id),
    assertHistory: assertLatestHistoryMatchesSnapshot,
    afterMutation: async (row, before) => {
      await maybeSyncTorneoAfterScoreboardTerminated(supabaseAdmin, row, before);
      await maybeProcessCasualPadcoinsAfterScoreboardTerminated(supabaseAdmin, row, before);
    },
  });
  async function saveAndEmit(partido, expectedUpdatedAt, options) {
    const saved = await savePartido(supabaseAdmin, partido, expectedUpdatedAt, options);
    await emitScoreboardUpdateSafe(io, saved.id, saved, supabaseAdmin, publicLineupPool);
    return enrichPartidoWithVenue(supabaseAdmin, saved, publicLineupPool);
  }

  const commandContext=(req,user,role)=>({authorizeLocked:async(row,client)=>{if(user)return assertCanControlScoreboard(role,row.sede_id);const hash=createHash('sha256').update(req.params.token).digest('hex');if(row.control_token_revoked_at!=null||row.control_token_hash!==hash)throw Object.assign(new Error('Token de control revocado'),{status:401});return readNationsControlDelegation(client,row,{lock:true,actorId:'control-token:'+hash});},requestId:req.body?.requestId,epoch:req.body?.epoch,actorId:user?.id|| (req.params?.token ? 'control-token:'+createHash('sha256').update(req.params.token).digest('hex'):null)});
  // Server-auth actor only (user.id + bounded public name); body/query actor is ignored.
  const scoreboardAuditFor=(user,role,accion)=>['admin_club','super_admin'].includes(role?.rol)&&sedeOperationAuditEnabled(env)
    ?{actor_id:user.id,actor_name:boundedPublicName(user),accion}
    :null;
  async function tryGamesMutation(partido,kind,context,team,auditContext=null){
    if(!nationsGamesEnabled){if(context?.epoch!==undefined)throw Object.assign(new Error('GAME_STORE_UNAVAILABLE'),{code:'GAME_STORE_UNAVAILABLE',status:503});return null;}
    if(!nationsGamesPool)throw Object.assign(new Error('GAME_STORE_UNAVAILABLE'),{code:'GAME_STORE_UNAVAILABLE',status:503});
    const tracked=await nationsGamesPool.query('SELECT match_id FROM nations_marker_private.nations_marker_match WHERE match_id=$1',[partido.id]);
    if(!tracked.rows.length){if(context?.epoch!==undefined)throw Object.assign(new Error('GAME_TRACKING_MISSING'),{code:'GAME_TRACKING_MISSING',status:409});return null;}
    const out=await runGamesMutation({pool:nationsGamesPool,scoreboardId:partido.id,...context,kind,team,auditContext,prepare:async locked=>{
      locked = stripCasualVirtuals(locked); // Nations authority never consumes casual policy.
      if(['reset','tiebreak'].includes(kind))assertScoreboardMutable(locked);else assertScoreboardScoringActive(locked);
      await assertScoreboardScoringSupported(supabaseAdmin,locked);
      if(kind==='point'){const history=buildHistorialPuntoSnapshot(locked,team);registrarPunto(locked,team);return {next:locked,history};}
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
    await emitScoreboardUpdateSafe(io, saved.id, saved, supabaseAdmin, publicLineupPool);
    return {...await enrichPartidoWithVenue(supabaseAdmin, saved, publicLineupPool),gamesEpoch:out.gamesEpoch,trackingStatus:out.trackingStatus};
  }
  async function handleRegistrarPunto(partido, equipo, context, auditContext = null) {
    const tracked=await tryGamesMutation(partido,'point',context,equipo,auditContext);if(tracked)return tracked;
    assertScoreboardScoringActive(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    const expectedUpdatedAt = partido.updated_at;
    const estadoAntes = partido.estado;
    const history = buildHistorialPuntoSnapshot(partido, equipo);
    registrarPunto(partido, equipo);
    const saved = await savePartido(supabaseAdmin, partido, expectedUpdatedAt, { kind: 'point', history, ...(auditContext ? { auditContext } : {}) });
    await maybeSyncTorneoAfterScoreboardTerminated(supabaseAdmin, saved, estadoAntes);
    await maybeProcessCasualPadcoinsAfterScoreboardTerminated(supabaseAdmin, saved, estadoAntes);
    await emitScoreboardUpdateSafe(io, saved.id, saved, supabaseAdmin, publicLineupPool);
    return enrichPartidoWithVenue(supabaseAdmin, saved, publicLineupPool);
  }

  function finalUndoClock(partido) {
    if (!isScoreboardTerminated(partido?.estado)) return null;
    // Keep elapsed play time frozen at the final point. Restart from now, never
    // from a historical start timestamp (which would count the finished interval).
    return {
      cronometro_inicio: new Date().toISOString(),
      cronometro_pausado: false,
      cronometro_segundos: Math.max(0, Math.floor(Number(partido.cronometro_segundos) || 0)),
    };
  }

  async function handleUndo(partido, context, auditContext = null) {
    const tracked=await tryGamesMutation(partido,'undo',context,null,auditContext);if(tracked)return tracked;
    assertScoreboardUndoAllowed(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    if (!Array.isArray(partido.historial_puntos) || partido.historial_puntos.length === 0) {
      throw Object.assign(new Error('No hay puntos para deshacer'), { status: 400 });
    }
    const finalClock = finalUndoClock(partido);
    const expectedUpdatedAt = partido.updated_at;
    const entry = await fetchUltimoHistorialPunto(supabaseAdmin, partido.id);
    if (!entry) {
      const err = new Error('No hay puntos para deshacer');
      err.status = 400;
      throw err;
    }
    assertLatestHistoryMatchesSnapshot(partido, entry);
    applyHistorialPuntoSnapshot(partido, entry);
    if (finalClock) Object.assign(partido, finalClock);
    partido.historial_puntos = [];
    return saveAndEmit(partido, expectedUpdatedAt, { kind: 'undo', historyId: entry.id, ...(auditContext ? { auditContext } : {}) });
  }

  async function handleDeshacer(partido, context, auditContext = null) {
    const tracked=await tryGamesMutation(partido,'undo',context,null,auditContext);if(tracked)return tracked;
    assertScoreboardUndoAllowed(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    if (!Array.isArray(partido.historial_puntos) || partido.historial_puntos.length === 0) {
      throw Object.assign(new Error('No hay puntos para deshacer'), { status: 400 });
    }
    const finalClock = finalUndoClock(partido);
    const entry = await fetchUltimoHistorialPunto(supabaseAdmin, partido.id);
    if (entry) {
      const expectedUpdatedAt = partido.updated_at;
      assertLatestHistoryMatchesSnapshot(partido, entry);
      applyHistorialPuntoSnapshot(partido, entry);
      if (finalClock) Object.assign(partido, finalClock);
      partido.historial_puntos = [];
      return saveAndEmit(partido, expectedUpdatedAt, { kind: 'undo', historyId: entry.id, ...(auditContext ? { auditContext } : {}) });
    }
    // Older markers can have the embedded snapshot without an external row.
    const expectedUpdatedAt = partido.updated_at;
    deshacerPunto(partido);
    if (finalClock) Object.assign(partido, finalClock);
    return saveAndEmit(partido, expectedUpdatedAt, auditContext ? { auditContext } : undefined);
  }

  async function handleSaque(partido) {
    assertScoreboardMutable(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    const expectedUpdatedAt = partido.updated_at;
    cambiarSaque(partido);
    return saveAndEmit(partido, expectedUpdatedAt);
  }

  async function handleTiebreak(partido, context, auditContext = null) {
    const tracked=await tryGamesMutation(partido,'tiebreak',context,null,auditContext);if(tracked)return tracked;
    assertScoreboardMutable(partido);
    await assertScoreboardScoringSupported(supabaseAdmin, partido);
    const expectedUpdatedAt = partido.updated_at;
    iniciarTiebreak(partido);
    return saveAndEmit(partido, expectedUpdatedAt, auditContext ? { auditContext } : undefined);
  }

  async function handleCronometro(partido, accion, context, auditContext = null) {
    if(accion==='reset'){const tracked=await tryGamesMutation(partido,'reset',context,null,auditContext);if(tracked)return tracked;}
    assertScoreboardMutable(partido);
    const expectedUpdatedAt = partido.updated_at;
    if (accion === 'start') {
      await assertReservaScoreboardDue(supabaseAdmin,partido);
      startCronometro(partido);
    } else if (accion === 'pause') {
      pauseCronometro(partido);
    } else if (accion === 'reset') {
      await assertScoreboardScoringSupported(supabaseAdmin, partido);
      resetPartidoCompleto(partido);
    }
    return saveAndEmit(partido, expectedUpdatedAt, auditContext ? { auditContext } : undefined);
  }

  app.post('/api/scoreboard/partidos/:id/control-token', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) return res.status(status).json({ error: authError });

      const partido = await fetchPartido(supabaseAdmin, req.params.id);
      const role = await resolveAuthRole(user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails });
      assertCanControlScoreboard(role, partido.sede_id);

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
      assertCanControlScoreboard(role, partido.sede_id);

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
      return res.json(await enrichPartidoWithVenue(supabaseAdmin, partido, publicLineupPool));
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

  mountScoreboardScreenConfig({app,db:supabaseAdmin,enabled:casualScoringPolicyEnabled,authenticate:getAuthenticatedUser,
    resolveRole:user=>resolveAuthRole(user,{fetchUserRoleRowForAuthUser,legacySuperAdminEmails}),env});
  mountScoreboardFreeMatches({app,db:supabaseAdmin,enabled:casualScoringPolicyEnabled,authenticate:getAuthenticatedUser,
    resolveRole:user=>resolveAuthRole(user,{fetchUserRoleRowForAuthUser,legacySuperAdminEmails}),authorize:assertCanControlScoreboard,
    present:async id=>enrichPartidoWithVenue(supabaseAdmin,await fetchPartido(supabaseAdmin,id),publicLineupPool),
    publish:row=>emitScoreboardUpdateSafe(io,row.id,row,supabaseAdmin,publicLineupPool),env});

  app.post('/api/scoreboard/partidos/:id/revancha', async (req,res)=>{
    try {
      const {user,status,error:authError}=await getAuthenticatedUser(req);
      if(!user)return res.status(status).json({error:authError});
      if(!casualScoringPolicyEnabled)return res.status(503).json({error:'Revancha no disponible'});
      const source=await fetchPartido(supabaseAdmin,req.params.id);
      const role=await resolveAuthRole(user,{fetchUserRoleRowForAuthUser,legacySuperAdminEmails});
      assertCanControlScoreboard(role,source.sede_id);
      const {data,error}=await supabaseAdmin.rpc('scoreboard_rematch',{p_source:source.id,p_actor:user.id,p_expected:source.updated_at});
      if(error)throw error;
      if(data?.status==='forbidden')return res.status(403).json({error:'Sin permiso para esta cancha'});
      if(data?.status==='not_found')return res.status(404).json({error:'Partido no encontrado'});
      if(!['created','existing'].includes(data?.status))return res.status(409).json({error:data?.code||'No se pudo confirmar la revancha'});
      const row=await fetchPartido(supabaseAdmin,data.scoreboard_id);
      const enriched=await enrichPartidoWithVenue(supabaseAdmin,row,publicLineupPool);
      await emitScoreboardUpdateSafe(io,row.id,row,supabaseAdmin,publicLineupPool);
      return res.status(data.status==='existing'?200:201).json(enriched);
    } catch(err){return sendHttpError(res,err,{fallbackMessage:'No se pudo crear la revancha'});}
  });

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
      assertCanControlScoreboard(role, sid);
      const links = pickScoreboardPartidoLinks(req.body);

      // Una reserva vinculada SIEMPRE entra por el RPC transaccional: mismo lock
      // que PUT owner, copia de config/rules y freeze. No se crea directo.
      if (links.reserva_id != null && casualScoringPolicyEnabled) {
        const expectedRevision = req.body?.expected_revision == null ? 0 : Number(req.body.expected_revision);
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
          return res.status(400).json({ error: 'expected_revision inválido' });
        }
        await assertReservaScoreboardDue(supabaseAdmin,{reserva_id:links.reserva_id,sede_id:sid});
        const opened = await supabaseAdmin.rpc('reserva_scoreboard_open', {
          p_reserva_id: links.reserva_id,
          p_actor_user_id: user.id,
          p_expected_revision: expectedRevision,
        });
        if (opened.error) throw opened.error;
        const result = opened.data || {};
        if (result.status === 'forbidden') return res.status(403).json({ error: 'Sin permiso para esta cancha' });
        if (result.status === 'not_found') return res.status(404).json({ error: 'Reserva no encontrada' });
        if (result.status === 'conflict') return res.status(409).json({ error: result.code || 'Conflicto', scoreboard_id: result.scoreboard_id || null });
        if (result.status === 'blocked') return res.status(409).json({ error: result.code });
        if (result.status !== 'opened' && result.status !== 'already_opened' && result.status !== 'legacy_frozen') {
          return res.status(503).json({ error: 'No se pudo abrir el marcador' });
        }
        const linked = await fetchPartido(supabaseAdmin, result.scoreboard_id);
        const presented = await enrichPartidoWithVenue(supabaseAdmin, linked, publicLineupPool);
        return res.status(result.status === 'already_opened' || result.status === 'legacy_frozen' ? 200 : 201).json(presented);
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
        torneo_id: torneo_id || null,
        torneo_nombre: torneo_nombre ? String(torneo_nombre).trim() : null,
        cancha,
        ...links,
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
      if (!created) throw new Error('No se pudo crear el partido');

      const enriched = await enrichPartidoWithVenue(supabaseAdmin, created, publicLineupPool);
      await emitScoreboardUpdateSafe(io, created.id, created, supabaseAdmin, publicLineupPool);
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
        (data ?? []).map(async(row) => {await assertNationsScoreboardRead(req,row);return enrichPartidoWithVenue(supabaseAdmin, row, publicLineupPool);}),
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
      return res.json({ ...(await enrichPartidoWithVenue(supabaseAdmin, partido, publicLineupPool)), scoreboard_suspension_candidate_enabled: scoreboardSuspensionCandidateEnabled === true, scoreboard_suspension_resume_enabled: scoreboardSuspensionRecoveryEnabled === true || scoreboardSuspensionCandidateEnabled === true, scoreboard_partial_correction_enabled: true, scoreboard_final_correction_enabled: canCorrectFinalScore(partido) });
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
      assertCanControlScoreboard(await resolveAuthRole(auth.user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }), marker.sede_id);
      await assertScoreboardScoringSupported(supabaseAdmin, marker);
      const finish = req.body?.finish === true;
      const input = finish ? validateFinalCorrection(marker, req.body) : marker.casual_scoring_policy ? validateCasualPartialCorrection(marker, req.body) : validatePartialCorrection(req.body);
      const correctionArgs = { p_id: marker.id, p_expected: input.updatedAt, p_actor: auth.user.id, p_reason: input.reason, p_score: finish ? {...input.state,estado:'terminado'} : input.state };
      // The final branch locks and validates the current immutable config inside
      // this same RPC, together with clock, audit and undo-history persistence.
      const { data, error } = marker.casual_scoring_policy && !finish
        ? await commitCasualPartialCorrection(supabaseAdmin, marker, correctionArgs)
        : await supabaseAdmin.rpc('scoreboard_correct_partial', correctionArgs);
      if (error?.code === '55000') return res.status(409).json({error:'El partido no permite corregir el parcial en su estado actual.'});
      if (error?.code === '22023') return res.status(400).json({error:'Revisa los sets y las reglas del resultado.'});
      if (error) throw error;
      if (!data) return res.status(409).json({error:'El marcador cambió. Actualiza y revisa antes de confirmar.'});
      try { await emitScoreboardUpdate(io, data.id, data, supabaseAdmin, publicLineupPool); } catch { /* polling can recover */ }
      let presented = data;
      try { presented = await enrichPartidoWithVenue(supabaseAdmin, data, publicLineupPool); } catch { /* the correction has already committed */ }
      return res.json(presented);
    } catch (err) { return sendHttpError(res, err, { fallbackMessage: 'No se pudo corregir el parcial.' }); }
  });

  app.get('/api/scoreboard/partidos/:id/correcciones', async (req, res) => {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth.user) return res.status(auth.status || 401).json({error:'No autorizado'});
      const marker = await fetchPartido(supabaseAdmin, req.params.id);
      assertCanControlScoreboard(await resolveAuthRole(auth.user, { fetchUserRoleRowForAuthUser, legacySuperAdminEmails }), marker.sede_id);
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
      assertCanControlScoreboard(role, partido.sede_id);

      const body = req.body ?? {};
      // Close the already finished result using the existing terminal lifecycle.
      // This never edits scores, history, clock, links or tournament effects.
      const closing=Object.hasOwn(body,'close_result');
      if(closing){
        if(body.close_result!==true||Object.keys(body).some(key=>!['close_result','expected_updated_at'].includes(key))||!Object.hasOwn(body,'expected_updated_at'))return res.status(400).json({error:'Solicitud de cierre inválida'});
        if(partido.estado==='finalizado')return res.json(await enrichPartidoWithVenue(supabaseAdmin,partido,publicLineupPool));
        if(partido.estado!=='terminado')return res.status(409).json({error:'Sólo se puede cerrar un resultado terminado.'});
        if(body.expected_updated_at!==(partido.updated_at??null))return res.status(409).json({error:'El resultado cambió. Actualizá y revisalo antes de cerrar.'});
      }
      const patch = closing?{estado:'finalizado'}:{ ...pickColorUniformes(body), ...pickScoreboardPresentationPatch(body) };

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
      if(closing)update=update.eq('sede_id',partido.sede_id).eq('estado','terminado');
      update = partido.updated_at == null ? update.is('updated_at', null) : update.eq('updated_at', partido.updated_at);
      const { data, error } = await update
        .select(SCOREBOARD_PARTIDO_SELECT)
        .limit(1);

      if (error) throw error;
      const updated = Array.isArray(data) ? data[0] : data;
      if (!updated) return res.status(409).json({ error: 'El marcador cambió. Actualizá y volvé a intentar.' });

      const enriched = await enrichPartidoWithVenue(supabaseAdmin, updated, publicLineupPool);
      await emitScoreboardUpdateSafe(io, updated.id, updated, supabaseAdmin, publicLineupPool);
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
      const safeRow=await safeNationsScoreboardProjection(supabaseAdmin,partido,{pool:publicLineupPool});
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
      assertCanControlScoreboard(role, partido.sede_id);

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
      const projected=await safeNationsScoreboardProjection(supabaseAdmin,row,{pool:publicLineupPool});
      return res.json({ jugadores:projected===row?jugadores:jugadores.map(p=>Object.fromEntries(['nombre','apellido','jersey','numero','equipo'].filter(k=>p[k]!=null).map(k=>[k,p[k]]))) });
    } catch (err) {
      console.error('❌ GET /api/scoreboard/jugadores-temp/:partidoId:', err.message);
      return sendHttpError(res, err, { fallbackMessage: 'Error al obtener jugadores temporales' });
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
        partido: await enrichPartidoWithVenue(supabaseAdmin, partido, publicLineupPool),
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
      assertCanControlScoreboard(role, partido.sede_id);

      const enriched = await handleRegistrarPunto(partido, equipo, commandContext(req,user,role), scoreboardAuditFor(user, role, 'scoreboard:point'));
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
      assertCanControlScoreboard(role, partido.sede_id);

      const enriched = await handleUndo(partido, commandContext(req,user,role), scoreboardAuditFor(user, role, 'scoreboard:undo'));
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
      assertCanControlScoreboard(role, partido.sede_id);

      const enriched = await handleDeshacer(partido, commandContext(req,user,role), scoreboardAuditFor(user, role, 'scoreboard:undo'));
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
      assertCanControlScoreboard(role, partido.sede_id);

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
      assertCanControlScoreboard(role, partido.sede_id);

      const enriched = await handleTiebreak(partido, commandContext(req,user,role), scoreboardAuditFor(user, role, 'scoreboard:tiebreak'));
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
      assertCanControlScoreboard(role, partido.sede_id);

      // Preserve the existing admin_sede compatibility path; this QA audit
      // currently covers the persisted admin_club/super_admin contracts only.
      const auditContext = ['admin_club','super_admin'].includes(role.rol) && ['start','pause','reset'].includes(accion) && sedeOperationAuditEnabled(env)
        ? { actor_id: user.id, actor_name: boundedPublicName(user), accion: accion === 'reset' ? 'scoreboard:reset' : `scoreboard:clock:${accion}` }
        : null;
      const enriched = await handleCronometro(partido, accion, commandContext(req,user,role), auditContext);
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
      const screen=await supabaseAdmin.from('sedes').select('scoreboard_screen_config').eq('id',sid).maybeSingle();
      if(screen.error)throw screen.error;
      return res.json({ sponsors: data || [], config: screen.data?.scoreboard_screen_config || null });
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
      if(access){try{const row=await fetchPartido(access.supabaseAdmin,partidoId);const token=socket.handshake?.auth?.token;const req={headers:token?{authorization:`Bearer ${token}`}:{}};await assertNationsScoreboardAudience(req,row,{db:access.supabaseAdmin,getAuthenticatedUser:access.getAuthenticatedUser,getRole:access.getRole});}catch(error){socket.emit('scoreboard:access-denied',{code:error.code??'SCOREBOARD_NOT_AVAILABLE'});return;}}
      socket.join(`scoreboard:${partidoId}`);
    });

    socket.on('scoreboard:leave', ({ partidoId }) => {
      if (!partidoId) return;
      socket.leave(`scoreboard:${partidoId}`);
    });
  });
}
