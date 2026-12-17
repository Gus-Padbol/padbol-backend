import { assertQaRuntime, createQaGuardedPool, qaGuardRequired } from '../sedeQaRuntimeGuard.js';
import { assertQaRegistrationWindow } from './qaRegistrationWindow.js';
import { assertQaFipaEnrollment } from './qaFipaEnrollment.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPEN_STATES = new Set(['planificacion', 'proximo', 'abierto', 'inscripcion', 'inscripcion_abierta']);
const CREATE_ACTION = 'equipo_inscripcion_crear';
const MANUAL_ACTION = 'equipo_inscripcion_manual';
const fail = (status, code) => Object.assign(new Error(code), { status, code });
const clean = value => String(value ?? '').trim();
const lower = value => clean(value).toLowerCase();

function normalizePlayer(player) {
  if (!player || typeof player !== 'object' || Array.isArray(player)) throw fail(400, 'TEAM_CREATE_INVALID');
  const nombre = clean(player.nombre);
  if (!nombre) throw fail(400, 'TEAM_CREATE_INVALID');
  const out = { nombre };
  for (const key of ['id', 'user_id', 'apellido', 'alias', 'estado', 'tipo_identidad', 'foto_url', 'participante_id']) {
    if (player[key] != null) out[key] = player[key];
  }
  return out;
}

export function normalizeQaTeamCreate(body, actorId = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'TEAM_CREATE_INVALID');
  if (Object.keys(body).some(key => !['request_id', 'nombre', 'jugadores', 'cupo_maximo', 'equipo_abierto'].includes(key))) throw fail(400, 'TEAM_CREATE_INVALID');
  const requestId = lower(body.request_id);
  if (!UUID.test(requestId)) throw fail(400, 'TEAM_CREATE_INVALID');
  const nombre = clean(body.nombre);
  if (!nombre || nombre.length > 120) throw fail(400, 'TEAM_CREATE_INVALID');
  const cupo = Number(body.cupo_maximo);
  if (!Number.isSafeInteger(cupo) || cupo < 1 || cupo > 32) throw fail(400, 'TEAM_CREATE_INVALID');
  if (typeof body.equipo_abierto !== 'boolean') throw fail(400, 'TEAM_CREATE_INVALID');
  if (!Array.isArray(body.jugadores) || body.jugadores.length < 1 || body.jugadores.length > cupo) throw fail(400, 'TEAM_CREATE_INVALID');
  const raw = body.jugadores.map(normalizePlayer);
  let actorIndex = -1;
  if (actorId) {
    actorIndex = raw.findIndex(player => lower(player?.user_id || player?.id) === lower(actorId));
    if (actorIndex < 0) throw fail(409, 'TEAM_CREATOR_IDENTITY_REQUIRED');
  }
  const jugadores = raw.map((player, index) => {
    const safe = { nombre: player.nombre };
    for (const key of ['apellido', 'alias', 'estado', 'foto_url']) if (player[key] != null) safe[key] = player[key];
    if (index === actorIndex) { safe.id = actorId; safe.user_id = actorId; }
    return safe;
  });
  return { request_id: requestId, nombre, jugadores, cupo_maximo: cupo, equipo_abierto: body.equipo_abierto };
}

export function normalizeQaManualState(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'request_id')) throw fail(400, 'TEAM_MANUAL_REQUEST_INVALID');
  const requestId = lower(body.request_id);
  if (!UUID.test(requestId)) throw fail(400, 'TEAM_MANUAL_REQUEST_INVALID');
  return { request_id: requestId };
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function samePayload(a, b) { return stable(a) === stable(b); }
function safeTeam(team) {
  return {
    id: Number(team.id), torneo_id: Number(team.torneo_id), sede_id: team.sede_id == null ? null : Number(team.sede_id),
    nombre: String(team.nombre || ''), creador_id: team.creador_id || null,
    jugadores: Array.isArray(team.jugadores) ? team.jugadores : [],
    cupo_maximo: team.cupo_maximo == null ? null : Number(team.cupo_maximo),
    equipo_abierto: team.equipo_abierto === true, tipo_equipo: team.tipo_equipo || null,
    inscripcion_estado: team.inscripcion_estado || null,
  };
}
function actorInTeam(team, actorId) {
  if (String(team?.creador_id || '').toLowerCase() === String(actorId).toLowerCase()) return true;
  return Array.isArray(team?.jugadores) && team.jugadores.some(player => lower(player?.user_id || player?.id) === lower(actorId));
}
async function replay(c, torneoId, actorId, requestId, action, payload, extra = {}) {
  const row = (await c.query('select actor_id,accion,payload,receipt from public.torneo_participante_operaciones where torneo_id=$1 and request_id=$2', [torneoId, requestId])).rows[0];
  if (!row) return null;
  if (String(row.actor_id) !== String(actorId) || row.accion !== action || !samePayload(row.payload, payload)) throw fail(409, 'TEAM_OPERATION_CONFLICT');
  if (!row.receipt || row.receipt.ok !== true) throw fail(503, 'TEAM_OPERATION_UNCONFIRMED');
  return { ...row.receipt, ...extra, idempotent: true };
}
async function tx(pool, fn) {
  const client = await pool.connect();
  let began = false;
  try { await client.query('begin'); began = true; const out = await fn(client); await client.query('commit'); return out; }
  catch (error) { if (began) { try { await client.query('rollback'); } catch {} } throw error; }
  finally { client.release(); }
}

export function createQaInscriptionCreateStore(pool) {
  return {
    createTeam: async ({ actorId, torneoId, body } = {}) => {
      const tid = Number(torneoId);
      if (!Number.isSafeInteger(tid) || tid <= 0) throw fail(400, 'TEAM_TOURNAMENT_INVALID');
      const requestId = lower(body?.request_id);
      if (!UUID.test(requestId)) throw fail(400, 'TEAM_CREATE_INVALID');
      return tx(pool, async c => {
        const tournament = (await c.query('select id,sede_id,estado,es_prueba,nivel_torneo,cupos_maximos from public.torneos where id=$1 for update', [tid])).rows[0];
        if (!tournament) throw fail(404, 'TEAM_TOURNAMENT_NOT_FOUND');
        const priorRow = (await c.query('select actor_id,accion,payload,receipt from public.torneo_participante_operaciones where torneo_id=$1 and request_id=$2', [tid, lower(body?.request_id)])).rows[0];
        if (priorRow) {
          if (String(priorRow.actor_id) !== String(actorId) || priorRow.accion !== CREATE_ACTION) throw fail(409, 'TEAM_OPERATION_CONFLICT');
          const priorInput = normalizeQaTeamCreate(body, actorId);
          if (!samePayload(priorRow.payload, priorInput)) throw fail(409, 'TEAM_OPERATION_CONFLICT');
          if (!priorRow.receipt || priorRow.receipt.ok !== true) throw fail(503, 'TEAM_OPERATION_UNCONFIRMED');
          return { ...priorRow.receipt, idempotent: true };
        }
        if (tournament.es_prueba !== true) throw fail(409, 'TEAM_QA_TOURNAMENT_REQUIRED');
        if (!OPEN_STATES.has(lower(tournament.estado))) throw fail(409, 'TEAM_TOURNAMENT_NOT_OPEN');
        const window = await assertQaRegistrationWindow(c, tid);
        if (window && window.modo === 'relampago') throw fail(409, 'LIGHTNING_HAS_NO_REGISTRATION');
        if (window && window.permite_inscripcion === false) throw fail(409, window.estado === 'pendiente_fipa' ? 'FIPA_APPROVAL_REQUIRED' : window.estado === 'cerrada' ? 'REGISTRATION_CLOSED' : 'REGISTRATION_NOT_OPEN');
        await assertQaFipaEnrollment(c, tournament);
        const input = normalizeQaTeamCreate(body, actorId);
        const profile = (await c.query('select nombre,apellido from public.jugadores_perfil where user_id=$1', [actorId])).rows[0];
        if (!clean(profile?.nombre)) throw fail(409, 'TEAM_PROFILE_REQUIRED');
        const capacity = Number(tournament.cupos_maximos);
        if (Number.isSafeInteger(capacity) && capacity > 0) {
          const occupied = Number((await c.query('select count(*)::int as n from public.equipos where torneo_id=$1 and cancelado_at is null', [tid])).rows[0]?.n || 0);
          if (occupied >= capacity) throw fail(409, 'TOURNAMENT_FULL');
        }
        const existing = (await c.query(`select e.id,e.creador_id,e.jugadores from public.equipos e where e.torneo_id=$1 and e.cancelado_at is null and (e.creador_id=$2::uuid or exists(select 1 from jsonb_array_elements(case when jsonb_typeof(e.jugadores)='array' then e.jugadores else '[]'::jsonb end) j where lower(coalesce(j->>'user_id',j->>'id',''))=lower($2::text))) limit 1`, [tid, actorId])).rows[0];
        if (existing) throw fail(409, 'TEAM_ALREADY_EXISTS');
        const existingParticipation = (await c.query(`select pe.equipo_id from public.torneo_participante_equipos pe join public.torneo_participantes p on p.id=pe.participante_id and p.torneo_id=pe.torneo_id join public.equipos e on e.id=pe.equipo_id and e.torneo_id=pe.torneo_id where pe.torneo_id=$1 and p.linked_user_id=$2 and e.cancelado_at is null limit 1`, [tid, actorId])).rows[0];
        if (existingParticipation) throw fail(409, 'TEAM_ALREADY_EXISTS');
        const creatorIndex = input.jugadores.findIndex(player => lower(player?.user_id || player?.id) === lower(actorId));
        const rosterPlayers = input.jugadores.map((player, index) => index === creatorIndex
          ? { ...player, nombre: clean(profile.nombre), apellido: clean(profile.apellido) || player.apellido, estado: 'confirmado' }
          : player);
        const inserted = (await c.query(`insert into public.equipos(torneo_id,sede_id,nombre,creador_id,jugadores,solicitudes,cupo_maximo,equipo_abierto,tipo_equipo,inscripcion_estado)
          values($1,$2,$3,$4,$5::jsonb,'[]'::jsonb,$6,$7,$8,'pendiente')
          returning id,torneo_id,sede_id,nombre,creador_id,jugadores,cupo_maximo,equipo_abierto,tipo_equipo,inscripcion_estado`,
          [tid, tournament.sede_id, input.nombre, actorId, JSON.stringify(rosterPlayers), input.cupo_maximo, input.equipo_abierto, input.equipo_abierto ? 'abierto' : 'cerrado'])).rows[0];
        const participant = (await c.query('select id from public.torneo_participantes where torneo_id=$1 and linked_user_id=$2 limit 1', [tid, actorId])).rows[0]
          || (await c.query(`insert into public.torneo_participantes(torneo_id,sede_id,nombre,tipo_identidad,origen,creado_por,linked_user_id,estado_vinculacion)
            values($1,$2,$3,'cuenta','cuenta',$4,$4,'vinculado') returning id`, [tid, tournament.sede_id, clean(profile.nombre), actorId])).rows[0];
        if (!participant?.id) throw fail(503, 'TEAM_PARTICIPANT_UNCONFIRMED');
        await c.query('insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id) values($1,$2,$3,$4) on conflict (torneo_id,participante_id) do update set equipo_id=excluded.equipo_id,cuenta_user_id=excluded.cuenta_user_id', [tid, participant.id, inserted.id, actorId]);
        const canonicalRoster = [];
        for (let index = 0; index < rosterPlayers.length; index += 1) {
          const player = rosterPlayers[index];
          if (index === creatorIndex) {
            canonicalRoster.push({ participante_id: participant.id, id: actorId, user_id: actorId, nombre: clean(profile.nombre), apellido: clean(profile.apellido), alias: clean(player.alias), estado: 'confirmado', tipo_identidad: 'cuenta', estado_vinculacion: 'vinculado', foto_url: player.foto_url || null, ranking_oficial_elegible: false });
            continue;
          }
          const guest = (await c.query(`insert into public.torneo_participantes(torneo_id,sede_id,nombre,tipo_identidad,origen,creado_por,linked_user_id,estado_vinculacion)
            values($1,$2,$3,'generico','capitan',$4,null,'sin_cuenta') returning id`, [tid, tournament.sede_id, player.nombre, actorId])).rows[0];
          if (!guest?.id) throw fail(503, 'TEAM_PARTICIPANT_UNCONFIRMED');
          await c.query('insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id) values($1,$2,$3,null)', [tid, guest.id, inserted.id]);
          canonicalRoster.push({ participante_id: guest.id, nombre: player.nombre, apellido: player.apellido || '', alias: player.alias || '', estado: player.estado || 'pendiente', tipo_identidad: 'generico', estado_vinculacion: 'sin_cuenta', user_id: null, foto_url: player.foto_url || null, ranking_oficial_elegible: false });
        }
        const updated = (await c.query('update public.equipos set jugadores=$1::jsonb where id=$2 returning id,torneo_id,sede_id,nombre,creador_id,jugadores,cupo_maximo,equipo_abierto,tipo_equipo,inscripcion_estado', [JSON.stringify(canonicalRoster), inserted.id])).rows[0];
        const receipt = { ok: true, torneo_id: tid, request_id: input.request_id, status: 'created', equipo: safeTeam(updated || { ...inserted, jugadores: canonicalRoster }), at: new Date().toISOString() };
        await c.query('insert into public.torneo_participante_operaciones(torneo_id,request_id,actor_id,accion,payload,receipt) values($1,$2,$3,$4,$5::jsonb,$6::jsonb)', [tid, input.request_id, actorId, CREATE_ACTION, JSON.stringify(input), JSON.stringify(receipt)]);
        return receipt;
      });
    },
    markManual: async ({ actorId, torneoId, equipoId, body } = {}) => {
      const tid = Number(torneoId), eid = Number(equipoId);
      if (!Number.isSafeInteger(tid) || tid <= 0 || !Number.isSafeInteger(eid) || eid <= 0) throw fail(400, 'TEAM_MANUAL_SCOPE_INVALID');
      const input = normalizeQaManualState(body);
      const payload = { request_id: input.request_id, equipo_id: eid };
      return tx(pool, async c => {
        const row = (await c.query(`select e.id,e.torneo_id,e.creador_id,e.inscripcion_estado,t.estado,t.es_prueba,t.nivel_torneo,t.inscripcion_monto,t.costo_inscripcion
          from public.equipos e join public.torneos t on t.id=e.torneo_id
          where e.id=$1 and e.torneo_id=$2 and e.cancelado_at is null for update of e,t`, [eid, tid])).rows[0];
        if (!row) throw fail(404, 'TEAM_NOT_FOUND');
        if (String(row.creador_id || '') !== String(actorId)) throw fail(403, 'TEAM_CREATOR_ONLY');
        if (row.es_prueba !== true) throw fail(409, 'TEAM_QA_TOURNAMENT_REQUIRED');
        const prior = await replay(c, tid, actorId, input.request_id, MANUAL_ACTION, payload);
        if (prior) return prior;
        if (!OPEN_STATES.has(lower(row.estado))) throw fail(409, 'TEAM_TOURNAMENT_NOT_OPEN');
        const window = await assertQaRegistrationWindow(c, tid);
        if (window?.modo === 'relampago') throw fail(409, 'LIGHTNING_HAS_NO_REGISTRATION');
        if (window?.permite_inscripcion === false) throw fail(409, window.estado === 'pendiente_fipa' ? 'FIPA_APPROVAL_REQUIRED' : window.estado === 'cerrada' ? 'REGISTRATION_CLOSED' : 'REGISTRATION_NOT_OPEN');
        await assertQaFipaEnrollment(c, { ...row, id: tid });
        const configured = value => value == null || clean(value) === '' ? null : Number(value);
        const amount = configured(row.inscripcion_monto) ?? configured(row.costo_inscripcion);
        if (!Number.isFinite(amount) || amount <= 0) throw fail(409, 'TEAM_MANUAL_PRICE_REQUIRED');
        const before = lower(row.inscripcion_estado);
        if (before === 'confirmado' || before === 'confirmada') throw fail(409, 'TEAM_ALREADY_CONFIRMED');
        if (!['pendiente', 'pendiente_pago_manual'].includes(before)) throw fail(409, 'TEAM_MANUAL_STATE_INVALID');
        let receipt;
        if (before === 'pendiente_pago_manual') {
          receipt = { ok: true, torneo_id: tid, equipo_id: eid, request_id: input.request_id, status: 'already_manual', estado: 'pendiente_pago_manual', at: new Date().toISOString() };
        } else {
          const updated = (await c.query(`update public.equipos set inscripcion_estado='pendiente_pago_manual'
            where id=$1 and torneo_id=$2 and creador_id=$3 and inscripcion_estado is not distinct from $4
            returning id,inscripcion_estado`, [eid, tid, actorId, row.inscripcion_estado])).rows[0];
          if (!updated) throw fail(409, 'TEAM_CHANGED');
          receipt = { ok: true, torneo_id: tid, equipo_id: eid, request_id: input.request_id, status: 'updated', estado: updated.inscripcion_estado, at: new Date().toISOString() };
        }
        await c.query('insert into public.torneo_participante_operaciones(torneo_id,request_id,actor_id,accion,payload,receipt) values($1,$2,$3,$4,$5::jsonb,$6::jsonb)', [tid, input.request_id, actorId, MANUAL_ACTION, JSON.stringify(payload), JSON.stringify(receipt)]);
        return receipt;
      });
    },
  };
}
export function createQaInscriptionCreateQaStore({ pool, runtime, env = process.env }) {
  if (!qaGuardRequired(runtime, env)) return null;
  const store = createQaInscriptionCreateStore(createQaGuardedPool(pool, { runtime, env }));
  return { createTeam: args => { assertQaRuntime(runtime, env); return store.createTeam(args); }, markManual: args => { assertQaRuntime(runtime, env); return store.markManual(args); } };
}
export { CREATE_ACTION, MANUAL_ACTION };
