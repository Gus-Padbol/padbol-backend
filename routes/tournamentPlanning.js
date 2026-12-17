import {buildScoreboardInsertRow} from '../src/scoreboard/scoreboardTorneoService.js';
import {validateNationalLineup,lineupPlayerId,assertNationalLineupsReady} from '../lib/nationalTeamLineup.js';
import {persistTournamentPlan} from '../lib/torneos/tournamentPlanningService.js';
import {ensureScoreboardForCompletedBracketPartido} from '../lib/torneos/bracketScoreboardService.js';
import {assertTournamentTeamsSportReady} from '../lib/tournamentParticipantsReadiness.js';
import {sendHttpError} from '../lib/httpErrors.js';
import {isScoreboardTorneoPartidoActivo} from '../src/scoreboard/scoreboardTorneoPartidoResolver.js';
import {isNationsEvent} from '../lib/torneos/nationsPublicAccess.js';

const invalid=(message,status=409)=>Object.assign(new Error(message),{status});
async function read(query){const {data,error}=await query;if(error)throw error;return data;}
// The persisted fixture roster is compared as JSONB by iniciar_torneo_planificado.
// Normalize the id to a JSON number: a SQL transport may expose bigint ids as strings,
// while the RPC builds ids with jsonb_build_object('id', id) as numbers. Looking at the
// raw transport type made an unchanged roster fail as "Roster changed".

// A cancellation preserves scheduled match rows. Before starting, reject a
// stale fixture that still references a cancelled team instead of silently
// deleting matches: an explicit authorized regeneration is required first.
async function assertNoCancelledFixtureTeams(db,{torneo}) {
 if(!db || typeof db.from!=='function') return;
 const [teamsResult,partidosResult]=await Promise.all([
  db.from('equipos').select('id,cancelado_at').eq('torneo_id',Number(torneo.id)),
  db.from('partidos').select('id,equipo_a_id,equipo_b_id').eq('torneo_id',Number(torneo.id)),
 ]);
 if(teamsResult?.error||partidosResult?.error) throw Object.assign(new Error('No se pudo verificar el fixture antes de iniciar.'),{status:503,code:'TOURNAMENT_FIXTURE_CANCELLED_CHECK_UNAVAILABLE'});
 const canceledIds=new Set((Array.isArray(teamsResult?.data)?teamsResult.data:[]).filter(e=>e?.cancelado_at).map(e=>Number(e.id)));
 if(!canceledIds.size) return;
 const offending=(Array.isArray(partidosResult?.data)?partidosResult.data:[]).filter(p=>canceledIds.has(Number(p?.equipo_a_id))||canceledIds.has(Number(p?.equipo_b_id)));
 if(offending.length) throw Object.assign(new Error('El fixture existente incluye un equipo cancelado. Regenerá el fixture explícitamente antes de iniciar; no se borraron partidos.'),{status:409,code:'TOURNAMENT_FIXTURE_HAS_CANCELLED_TEAM'});
}

const rosterSnapshot=teams=>teams.map(({id,jugadores,inscripcion_estado})=>{
 if((typeof id!=='number'&&(typeof id!=='string'||!/^\d+$/.test(id)))||!Number.isSafeInteger(Number(id))||Number(id)<=0)throw invalid('Identificador de equipo inválido en el plantel.',400);
 return {id:Number(id),jugadores,inscripcion_estado};
}).sort((a,b)=>a.id-b.id);
export async function startPlannedTournament(db,{torneo,equipos,actorId}) {
 equipos = (Array.isArray(equipos) ? equipos : []).filter(e => e && !e.cancelado_at);
 await assertNoCancelledFixtureTeams(db,{torneo});
 await assertTournamentTeamsSportReady(db,{torneo,equipos});
 const {data,error}=await db.rpc('iniciar_torneo_planificado',{p_torneo_id:Number(torneo.id),p_actor_id:actorId,p_roster:rosterSnapshot(equipos)});
 if(error)throw invalid('No se pudo iniciar: comprueba equipos confirmados y fixture pendiente.',error.code==='42501'?403:409);
 if(data?.ok!==true||data.estado!=='en_curso'||Number(data.torneo_id)!==Number(torneo.id))throw invalid('No se pudo comprobar el inicio del torneo.',503);
 return data;
}
export function mountTournamentPlanningRoutes(app,{db,requireTorneoAdmin,ensureScoreboard=ensureScoreboardForCompletedBracketPartido}) {
 const load=async(req,res)=>{
  const auth=await requireTorneoAdmin(req,res,req.params.id);if(!auth)return null;
  const torneo=await read(db.from('torneos').select('*').eq('id',Number(req.params.id)).single());
  const equipos=(await read(db.from('equipos').select('*').eq('torneo_id',Number(torneo.id)).order('id'))).filter(e=>!e?.cancelado_at);
  return {auth,torneo,equipos};
 };
 const route=(method,path,fn)=>app[method](path,async(req,res,next)=>{try{const c=await load(req,res);if(c && path.endsWith('/generar-partidos') && !['knockout','round_robin'].includes(c.torneo.tipo_torneo))return next();if(c)await fn(req,res,c);}catch(e){sendHttpError(res,e);}});
 for(const path of ['/api/torneos/:id/generar-partidos','/api/torneos/:id/planificar-fixture'])route('post',path,async(req,res,{auth,torneo,equipos})=>{
  if(isNationsEvent(torneo))throw invalid('Usa la programación y el sorteo propios de Nations Cup.');
  res.json(await persistTournamentPlan(db,{torneo,equipos,actorId:auth.user.id,origin:req.body?.origen??'automatico',pairings:req.body?.cruces}));
 });
 route('post','/api/torneos/:id/iniciar',async(req,res,{auth,torneo,equipos})=>{if(isNationsEvent(torneo))throw invalid('Usa el inicio propio de Nations Cup.');return res.json(await startPlannedTournament(db,{torneo,equipos,actorId:auth.user.id}));});
 route('get','/api/torneos/:id/partidos/:partidoId/operacion',async(req,res,{torneo,equipos})=>{
  const partido=await read(db.from('partidos').select('*').eq('id',Number(req.params.partidoId)).eq('torneo_id',Number(torneo.id)).single());
  if(partido.fecha_hora&&!/(Z|[+-]\d\d:\d\d)$/.test(partido.fecha_hora))partido.fecha_hora+='Z';
  const canchas=await read(db.from('canchas').select('id,nombre,deporte,estado').eq('sede_id',torneo.sede_id));
  const schedule=await read(db.from('torneo_partidos_programacion').select('court_id,inicio,duration_minutes').eq('partido_id',partido.id).maybeSingle());
  const sede=await read(db.from('sedes').select('timezone').eq('id',torneo.sede_id).single());
  // Never create or reset a marker when returning to an ongoing match.
  const markerResult=await db.from('scoreboard_partidos').select('id,estado,torneo_id,sede_id',{count:'exact'}).eq('partido_torneo_id',partido.id);
  const markers=markerResult.data;
  if(markerResult.error || !Array.isArray(markers) || !Number.isSafeInteger(markerResult.count) || markerResult.count!==markers.length)throw invalid('No se pudo consultar el marcador existente.',503);
  const active=markers.filter(marker=>isScoreboardTorneoPartidoActivo(marker.estado));
  if(active.length>1 || active.some(marker=>Number(marker.torneo_id)!==Number(torneo.id)||Number(marker.sede_id)!==Number(torneo.sede_id)||!marker.id))throw invalid('El marcador vinculado requiere revisión antes de abrirlo.',409);
  const scoreboardId=active[0]?.id??null;
  const matchTeams=equipos.filter(e=>[Number(partido.equipo_a_id),Number(partido.equipo_b_id)].includes(Number(e.id)));
  let ready=matchTeams.length===2,requirements=ready?[]:['Este cruce todavía no tiene sus dos equipos definidos. Completa la asignación o los resultados de los cruces anteriores antes de abrir el marcador.'];try{await assertTournamentTeamsSportReady(db,{torneo,equipos:matchTeams});if(ready && torneo.modalidad_plantel==='selecciones')await assertNationalLineupsReady(db,partido);}catch(e){ready=false;requirements=[e.message];}
  const tournamentStarted=['en_curso','activo'].includes(torneo.estado);
  if(!tournamentStarted)requirements.unshift('El torneo debe estar iniciado antes de abrir un marcador.');
  res.json({ok:true,partido,timezone:sede.timezone||'America/Argentina/Buenos_Aires',canchas:canchas.filter(c=>c.estado!=='inactiva'&&(c.deporte||'padbol')===(torneo.deporte||'padbol')),schedule,scoreboard_id:scoreboardId,equipos:matchTeams.map(e=>({id:e.id,nombre:e.nombre,jugadores:(e.jugadores||[]).map(p=>({nombre:p.nombre,apellido:p.apellido,participante_id:p.participante_id}))})),can_open:tournamentStarted&&ready,requirements});
 });
 route('put','/api/torneos/:id/partidos/:partidoId/programacion',async(req,res,{auth,torneo})=>{
  const b=req.body??{};if(!Number.isSafeInteger(Number(b.court_id))||Number(b.court_id)<=0||!Number.isSafeInteger(Number(b.duration_minutes))||Number(b.duration_minutes)<1||Number(b.duration_minutes)>720||typeof b.fecha_hora!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(b.fecha_hora)||!Number.isFinite(Date.parse(b.fecha_hora)))throw invalid('Completa fecha con zona horaria, cancha y duración válida.',400);
  const {data,error}=await db.rpc('programar_partido_torneo',{p_torneo_id:Number(torneo.id),p_partido_id:Number(req.params.partidoId),p_actor_id:auth.user.id,p_court_id:Number(b.court_id),p_inicio:b.fecha_hora,p_duration:Number(b.duration_minutes)});
  if(error)throw invalid('No se pudo programar: comprueba fecha, cancha disponible y partido pendiente.',error.code==='42501'?403:409);
  if(data?.ok!==true||Number(data.partido_id)!==Number(req.params.partidoId))throw invalid('Programación no confirmada.',503);
  res.json(data);
 });
 route('post','/api/torneos/:id/partidos/:partidoId/marcador',async(req,res,{auth,torneo,equipos})=>{
  if(!['en_curso','activo'].includes(torneo.estado))throw invalid('Primero revisa el fixture e inicia explícitamente el torneo.');
  const match=await read(db.from('partidos').select('*').eq('id',Number(req.params.partidoId)).eq('torneo_id',Number(torneo.id)).single());
  if(match.equipo_a_id==null||match.equipo_b_id==null)throw invalid('Faltan ganadores de los cruces anteriores.');
  const matchTeams=equipos.filter(e=>[Number(match.equipo_a_id),Number(match.equipo_b_id)].includes(Number(e.id)));
  if(matchTeams.length!==2)throw invalid('Los equipos del cruce no pertenecen al torneo o están incompletos.');
  await assertTournamentTeamsSportReady(db,{torneo,equipos:matchTeams});
  const courtId=Number(req.body?.court_id??match.cancha_id);
  if(!Number.isSafeInteger(courtId)||courtId<=0)throw invalid('Elige una cancha habilitada para abrir el marcador.',400);
  // Court allocation is independent of estimated schedule; SQL locks and checks the live court.
  const {data:allocation,error:allocationError}=await db.rpc('preparar_marcador_torneo_ahora',{p_torneo_id:Number(torneo.id),p_partido_id:Number(match.id),p_actor_id:auth.user.id,p_court_id:courtId});
  if(allocationError)throw invalid('No se pudo habilitar el marcador: comprueba permisos, cancha/pantalla ocupada y participantes.',allocationError.code==='42501'?403:409);
  if(allocation?.ok!==true||Number(allocation.partido_id)!==Number(match.id))throw invalid('No se confirmó la cancha del marcador.',503);
  let markerDeps={};
  if(torneo.modalidad_plantel==='selecciones') {
   const lineups=await read(db.from('torneo_partido_alineaciones').select('equipo_id,iniciales,suplentes').eq('partido_id',match.id));
   markerDeps={buildScoreboardInsertRow:params=>{
    const declared=team=>{const row=lineups.find(l=>Number(l.equipo_id)===Number(team.id));const valid=validateNationalLineup(row,team,{allowGeneric:true});const ids=new Set([...valid.iniciales,...valid.suplentes]);return {...team,jugadores:team.jugadores.filter(p=>ids.has(lineupPlayerId(p)))};};
    return buildScoreboardInsertRow({...params,equipoA:declared(params.equipoA),equipoB:declared(params.equipoB)});
   }};
  }
  const result=await ensureScoreboard(db,{partidoId:match.id},markerDeps);
  if(!result.scoreboard_id)throw invalid('No se pudo abrir el marcador vinculado. Comprueba equipos, integrantes y estado del cruce.');
  res.json({ok:true,partido_id:match.id,scoreboard_id:result.scoreboard_id});
 });
}
