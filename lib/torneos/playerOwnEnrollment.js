/**
 * Player-owned tournament enrollment contract.
 *
 * This module deliberately uses the existing tournament team/participant
 * tables and the existing torneo_participante_operaciones idempotency/audit
 * table. It never uses /api/equipos/mis-equipos (that is a different permanent
 * team entity), never deletes a team or participant row, and never reassigns a
 * captain/creator. Team cancellation is a separate QA contract and is not
 * performed by this member-withdrawal endpoint.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRE_START = new Set(['planificacion', 'programado', 'proximo', 'abierto', 'inscripcion', 'inscripcion_abierta']);
const ACTION_WITHDRAW = 'retirar_inscripcion';
const BODY_KEYS = new Set(['request_id', 'expected_equipo_id', 'expected_version']);

const fail = (status, code) => Object.assign(new Error(code), { status, code });
const clean = value => String(value ?? '').trim();
const lower = value => clean(value).toLowerCase();

function assertActor(actorId) {
  const actor = lower(actorId);
  if (!UUID.test(actor)) throw fail(400, 'OWN_ENROLLMENT_ACTOR_INVALID');
  return actor;
}

export function normalizePlayerOwnEnrollmentWithdrawal(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw fail(400, 'OWN_ENROLLMENT_REQUEST_INVALID');
  }
  if (Object.keys(body).some(key => !BODY_KEYS.has(key))) {
    throw fail(400, 'OWN_ENROLLMENT_REQUEST_INVALID');
  }
  const requestId = lower(body.request_id);
  if (!UUID.test(requestId)) throw fail(400, 'OWN_ENROLLMENT_REQUEST_INVALID');
  const equipoId = Number(body.expected_equipo_id);
  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    throw fail(400, 'OWN_ENROLLMENT_REQUEST_INVALID');
  }
  const expectedVersion = clean(body.expected_version);
  if (!/^\d+(?::\d+){0,2}$/.test(expectedVersion)) {
    throw fail(400, 'OWN_ENROLLMENT_REQUEST_INVALID');
  }
  return { request_id: requestId, expected_equipo_id: equipoId, expected_version: expectedVersion };
}

function samePayload(actual, expected) {
  return Boolean(actual)
    && String(actual.request_id || '') === expected.request_id
    && Number(actual.expected_equipo_id) === expected.expected_equipo_id
    && String(actual.expected_version || '') === expected.expected_version;
}

function enrollmentVersion(team, participant) {
  // xmin is the existing CAS/version mechanism used by the backend (for
  // example clubReservaActionsQa). Zero placeholders keep a single format for
  // legacy teams without a canonical participant relation.
  return [
    String(team?.team_xmin ?? '0'),
    String(participant?.participant_xmin ?? '0'),
    String(participant?.relation_xmin ?? '0'),
  ].join(':');
}

function isConfirmedRegistration(state) {
  const value = lower(state);
  return value.startsWith('confirm') || value.includes('inscript') || value.includes('activ');
}

function configuredAmount(value) {
  if (value == null || clean(value) === '') return null;
  const n = Number(clean(value));
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

function tournamentAmount(torneo) {
  const modern = configuredAmount(torneo?.inscripcion_monto);
  if (modern != null) return modern;
  return configuredAmount(torneo?.costo_inscripcion);
}

/**
 * Current backend has no provider/reservation ledger linking an online
 * tournament payment to equipos.equipos (the generic reservation checkout
 * requires a court slot and does not persist torneo_id/equipo_id). Until that
 * contract exists, a confirmed positive/unknown-fee enrollment is treated as
 * requiring payment reconciliation and is not withdrawn. Free (explicit 0) and
 * still-pending enrollments are not blocked by this guard.
 */
function paymentReviewRequired(torneo, team) {
  const state = lower(team?.inscripcion_estado);
  if (['pendiente_pago', 'pendiente_pago_manual', 'pendiente_pago_efectivo', 'pendiente_cobro'].includes(state)) {
    return { required: true, reason: 'PAYMENT_STATE_PENDING' };
  }
  if (!isConfirmedRegistration(state)) return { required: false, reason: null };
  const amount = tournamentAmount(torneo);
  if (amount == null || Number.isNaN(amount) || amount > 0) {
    return { required: true, reason: 'PAYMENT_STATUS_UNVERIFIABLE' };
  }
  return { required: false, reason: null };
}

function isOwnRosterEntry(entry, { actor, actorEmail, participant }) {
  if (!entry || typeof entry !== 'object') return false;
  const identity = lower(entry.user_id || entry.id);
  if (identity && identity === actor) return true;
  const participantId = lower(entry.participante_id);
  if (participant?.id && participantId && participantId === lower(participant.id)) return true;
  const email = lower(entry.email);
  return Boolean(actorEmail && email && email === actorEmail);
}

function createStore(pool) {
  async function tx(fn) {
    if (!pool || typeof pool.connect !== 'function') {
      throw fail(503, 'OWN_ENROLLMENT_ATOMIC_UNAVAILABLE');
    }
    const client = await pool.connect();
    let began = false;
    try {
      await client.query('begin');
      began = true;
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (error) {
      if (began) {
        try { await client.query('rollback'); } catch {
          // The original error is the actionable one; pool release still runs.
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function loadTournament(c, torneoId, { lock = false } = {}) {
    const row = (await c.query(
      `select t.id, t.estado, t.inscripcion_monto, t.costo_inscripcion, t.cupos_maximos,
              t.modalidad_plantel, t.formato_equipo
         from public.torneos t
        where t.id = $1${lock ? ' for update' : ''}`,
      [torneoId],
    )).rows[0];
    if (!row) throw fail(404, 'OWN_ENROLLMENT_TOURNAMENT_NOT_FOUND');
    return row;
  }

  function teamCandidates(c, torneoId, actor, actorEmail, { lock = false } = {}) {
    const email = lower(actorEmail);
    return c.query(
      `select e.id, e.nombre, e.inscripcion_estado, e.creador_id, e.jugadores,
              e.xmin::text as team_xmin
         from public.equipos e
        where e.torneo_id = $1
          and e.cancelado_at is null
          and (
            e.creador_id = $2::uuid
            or exists (
              select 1
                from jsonb_array_elements(
                  case when jsonb_typeof(e.jugadores) = 'array' then e.jugadores else '[]'::jsonb end
                ) j
               where lower(coalesce(nullif(j->>'user_id', ''), nullif(j->>'id', ''), nullif(j->>'participante_id', ''), '')) = lower($2::text)
                  or ($3::text <> '' and lower(coalesce(j->>'email', '')) = lower($3::text))
            )
            or exists (
              select 1
                from public.torneo_participantes p
                join public.torneo_participante_equipos pe
                  on pe.torneo_id = p.torneo_id and pe.participante_id = p.id
               where p.torneo_id = e.torneo_id
                 and pe.equipo_id = e.id
                 and (p.linked_user_id = $2::uuid or pe.cuenta_user_id = $2::uuid)
            )
          )
        order by e.id
        limit 2${lock ? ' for update' : ''}`,
      [torneoId, actor, email],
    );
  }

  async function participantFor(c, torneoId, teamId, actor, { lock = false } = {}) {
    return (await c.query(
      `select p.id, p.tipo_identidad, p.nombre, p.estado_vinculacion, p.linked_user_id,
              p.xmin::text as participant_xmin,
              pe.xmin::text as relation_xmin
         from public.torneo_participantes p
         join public.torneo_participante_equipos pe
           on pe.torneo_id = p.torneo_id and pe.participante_id = p.id
        where p.torneo_id = $1
          and pe.equipo_id = $2
          and (p.linked_user_id = $3::uuid or pe.cuenta_user_id = $3::uuid)
        order by p.id
        limit 1${lock ? ' for update of p, pe' : ''}`,
      [torneoId, teamId, actor],
    )).rows[0] || null;
  }

  async function ownContext(c, torneo, actor, actorEmail, { lock = false } = {}) {
    const teams = (await teamCandidates(c, torneo.id, actor, actorEmail, { lock })).rows;
    if (teams.length > 1) throw fail(409, 'OWN_ENROLLMENT_AMBIGUOUS');
    if (!teams.length) return null;
    const team = teams[0];
    const participant = await participantFor(c, torneo.id, team.id, actor, { lock });
    const role = lower(team.creador_id) === actor ? 'creador' : 'miembro';
    return { team, participant, role, version: enrollmentVersion(team, participant) };
  }

  async function hasMatchActivity(c, torneoId) {
    const matches = await c.query(
      `select 1
         from public.partidos p
        where p.torneo_id = $1
          and (
            p.resultado is not null
            or p.ganador_equipo_id is not null
            or lower(coalesce(p.estado, '')) in ('en_curso', 'finalizado', 'finalizada', 'terminado', 'terminada')
          )
        limit 1`,
      [torneoId],
    );
    if (matches.rowCount > 0) return true;
    const participation = await c.query(
      'select 1 from public.torneo_partido_participacion where torneo_id = $1 limit 1',
      [torneoId],
    );
    if (participation.rowCount > 0) return true;
    const lineups = await c.query(
      'select 1 from public.torneo_partido_alineaciones where torneo_id = $1 limit 1',
      [torneoId],
    );
    return lineups.rowCount > 0;
  }

  function blocks(ctx, torneo, activity, payment) {
    if (ctx.role === 'creador') return 'TEAM_CANCEL_UNSUPPORTED';
    if (!PRE_START.has(lower(torneo.estado))) return 'TOURNAMENT_STARTED';
    if (activity) return 'MATCH_ACTIVITY';
    if (payment.required) return 'PAYMENT_REVIEW_REQUIRED';
    return null;
  }

  return {
    async read({ actorId, actorEmail = '', torneoId } = {}) {
      const actor = assertActor(actorId);
      const id = Number(torneoId);
      if (!Number.isSafeInteger(id) || id <= 0) throw fail(400, 'OWN_ENROLLMENT_TOURNAMENT_INVALID');
      return tx(async c => {
        const torneo = await loadTournament(c, id);
        const ctx = await ownContext(c, torneo, actor, actorEmail);
        const activity = ctx ? await hasMatchActivity(c, id) : false;
        const payment = ctx ? paymentReviewRequired(torneo, ctx.team) : { required: false, reason: null };
        const reason = ctx ? blocks(ctx, torneo, activity, payment) : 'NOT_ENROLLED';
        return {
          ok: true,
          torneo_id: id,
          torneo_estado: torneo.estado,
          pre_inicio: PRE_START.has(lower(torneo.estado)),
          actividad_partidos: activity,
          team_cancel_supported: false,
          inscripcion: ctx ? {
            enrolado: true,
            equipo_id: Number(ctx.team.id),
            equipo_nombre: ctx.team.nombre ?? '',
            rol: ctx.role,
            inscripcion_estado: ctx.team.inscripcion_estado ?? null,
            participante_id: ctx.participant ? String(ctx.participant.id) : null,
            puede_retirar: !reason,
            motivo: reason,
            payment_review_required: payment.required,
            version: ctx.version,
          } : null,
          motivo: reason,
        };
      });
    },

    async withdraw({ actorId, actorEmail = '', torneoId, body } = {}) {
      const actor = assertActor(actorId);
      const id = Number(torneoId);
      if (!Number.isSafeInteger(id) || id <= 0) throw fail(400, 'OWN_ENROLLMENT_TOURNAMENT_INVALID');
      const request = normalizePlayerOwnEnrollmentWithdrawal(body);
      return tx(async c => {
        const torneo = await loadTournament(c, id, { lock: true });
        const existing = (await c.query(
          `select actor_id, accion, payload, receipt
             from public.torneo_participante_operaciones
            where torneo_id = $1 and request_id = $2`,
          [id, request.request_id],
        )).rows[0];
        if (existing) {
          if (lower(existing.actor_id) !== actor || existing.accion !== ACTION_WITHDRAW || !samePayload(existing.payload, request)) {
            throw fail(409, 'OWN_ENROLLMENT_OPERATION_CONFLICT');
          }
          return { ...existing.receipt, idempotent: true };
        }

        const ctx = await ownContext(c, torneo, actor, actorEmail, { lock: true });
        if (!ctx) throw fail(409, 'OWN_ENROLLMENT_NOT_FOUND');
        if (ctx.role === 'creador') throw fail(409, 'TEAM_CANCEL_UNSUPPORTED');
        if (!PRE_START.has(lower(torneo.estado))) throw fail(409, 'TOURNAMENT_STARTED');
        if (await hasMatchActivity(c, id)) throw fail(409, 'MATCH_ACTIVITY');
        const payment = paymentReviewRequired(torneo, ctx.team);
        if (payment.required) throw fail(409, 'PAYMENT_REVIEW_REQUIRED');
        if (Number(request.expected_equipo_id) !== Number(ctx.team.id) || request.expected_version !== ctx.version) {
          throw fail(409, 'OWN_ENROLLMENT_VERSION_CONFLICT');
        }

        if (!Array.isArray(ctx.team.jugadores)) throw fail(409, 'OWN_ENROLLMENT_ROSTER_INVALID');
        const roster = ctx.team.jugadores;
        const removed = roster.filter(entry => isOwnRosterEntry(entry, {
          actor, actorEmail: lower(actorEmail), participant: ctx.participant,
        }));
        const remaining = roster.filter(entry => !isOwnRosterEntry(entry, {
          actor, actorEmail: lower(actorEmail), participant: ctx.participant,
        }));
        const updatedTeam = (await c.query(
          `update public.equipos
              set jugadores = $3::jsonb
            where id = $1 and torneo_id = $2 and xmin::text = $4
            returning id, nombre, inscripcion_estado, jugadores, xmin::text as team_xmin`,
          [ctx.team.id, id, JSON.stringify(remaining), ctx.team.team_xmin],
        )).rows[0];
        if (!updatedTeam) throw fail(409, 'OWN_ENROLLMENT_VERSION_CONFLICT');

        if (ctx.participant) {
          const updatedParticipant = (await c.query(
            `update public.torneo_participantes
                set linked_user_id = null,
                    estado_vinculacion = 'sin_cuenta',
                    tipo_identidad = 'plaza_pendiente'
              where id = $1
                and torneo_id = $2
                and (linked_user_id = $3::uuid or exists (
                  select 1 from public.torneo_participante_equipos pe
                   where pe.torneo_id = $2 and pe.participante_id = torneo_participantes.id
                     and pe.cuenta_user_id = $3::uuid
                ))
              returning id, nombre, tipo_identidad, estado_vinculacion`,
            [ctx.participant.id, id, actor],
          )).rows[0];
          if (!updatedParticipant) throw fail(409, 'OWN_ENROLLMENT_VERSION_CONFLICT');
          await c.query(
            `update public.torneo_participante_equipos
                set cuenta_user_id = null
              where torneo_id = $1 and participante_id = $2 and cuenta_user_id = $3::uuid`,
            [id, ctx.participant.id, actor],
          );
        }

        const receipt = {
          ok: true,
          torneo_id: id,
          action: 'retirar_inscripcion',
          equipo_id: Number(ctx.team.id),
          equipo_nombre: updatedTeam.nombre ?? ctx.team.nombre ?? '',
          rol: 'miembro',
          retirado: true,
          equipo_preservado: true,
          participante_preservado: Boolean(ctx.participant),
          participante_id: ctx.participant ? String(ctx.participant.id) : null,
          removed_own_entries: removed.length,
          before: {
            equipo_inscripcion_estado: ctx.team.inscripcion_estado ?? null,
            participante: ctx.participant ? {
              id: String(ctx.participant.id),
              tipo_identidad: ctx.participant.tipo_identidad ?? null,
              nombre: ctx.participant.nombre ?? '',
              estado_vinculacion: ctx.participant.estado_vinculacion ?? null,
            } : null,
            removed_own_entries: removed.map(entry => ({
              id: entry.id ?? null,
              user_id: entry.user_id ?? null,
              participante_id: entry.participante_id ?? null,
              nombre: entry.nombre ?? '',
            })),
          },
          at: new Date().toISOString(),
        };
        await c.query(
          `insert into public.torneo_participante_operaciones
             (torneo_id, request_id, actor_id, accion, payload, receipt)
           values ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
          [id, request.request_id, actor, ACTION_WITHDRAW, JSON.stringify(request), JSON.stringify(receipt)],
        );
        return { ...receipt, idempotent: false };
      });
    },
  };
}

export function createPlayerOwnEnrollmentStore(pool) {
  return createStore(pool);
}

export { ACTION_WITHDRAW, PRE_START };
