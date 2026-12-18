/**
 * QA-only own-team cancellation contract.
 *
 * Minimum model: append-only cancellation fields on the existing equipos row
 * (cancelado_at / cancelado_por / cancelacion_motivo). The row, players,
 * creator/captain and match history are never deleted or reassigned. The
 * existing torneo_participante_operaciones table is the idempotency/audit log.
 *
 * The migration guard allows only the service writer (transaction-local
 * app.qa697_team_cancel_writer) to set those columns; direct client writes are
 * rejected by the trigger. The route is mounted only under the existing QA
 * runtime guard (see routes/teamCancellationQa.js).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRE_START = new Set(['planificacion', 'programado', 'proximo', 'abierto', 'inscripcion', 'inscripcion_abierta']);
const ACTION_CANCEL = 'cancelar_equipo';
const BODY_KEYS = new Set(['request_id', 'expected_equipo_id', 'expected_version', 'motivo']);

const fail = (status, code) => Object.assign(new Error(code), { status, code });
const clean = value => String(value ?? '').trim();
const lower = value => clean(value).toLowerCase();

function assertActor(actorId) {
  const actor = lower(actorId);
  if (!UUID.test(actor)) throw fail(400, 'TEAM_CANCEL_ACTOR_INVALID');
  return actor;
}

export function normalizeTeamCancellationRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'TEAM_CANCEL_REQUEST_INVALID');
  if (Object.keys(body).some(key => !BODY_KEYS.has(key))) throw fail(400, 'TEAM_CANCEL_REQUEST_INVALID');
  const requestId = lower(body.request_id);
  if (!UUID.test(requestId)) throw fail(400, 'TEAM_CANCEL_REQUEST_INVALID');
  const equipoId = Number(body.expected_equipo_id);
  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) throw fail(400, 'TEAM_CANCEL_REQUEST_INVALID');
  const version = clean(body.expected_version);
  if (!/^\d+$/.test(version)) throw fail(400, 'TEAM_CANCEL_REQUEST_INVALID');
  const motivo = clean(body.motivo);
  if ((motivo && motivo.length < 3) || motivo.length > 500) throw fail(400, 'TEAM_CANCEL_REQUEST_INVALID');
  return { request_id: requestId, expected_equipo_id: equipoId, expected_version: version, motivo: motivo || 'Sin motivo informado' };
}

function samePayload(actual, expected) {
  return Boolean(actual)
    && String(actual.request_id || '') === expected.request_id
    && Number(actual.expected_equipo_id) === expected.expected_equipo_id
    && String(actual.expected_version || '') === expected.expected_version
    && String(actual.motivo || '') === expected.motivo;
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

function isConfirmedRegistration(state) {
  const value = lower(state);
  return value.startsWith('confirm') || value.includes('inscript') || value.includes('activ');
}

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

function createStore(pool) {
  async function tx(fn) {
    if (!pool || typeof pool.connect !== 'function') throw fail(503, 'TEAM_CANCEL_ATOMIC_UNAVAILABLE');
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
          // Preserve the actionable error; release always runs.
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function loadTournament(c, torneoId, { lock = false } = {}) {
    const row = (await c.query(
      `select t.id, t.sede_id, t.estado, t.deporte, t.plan_nations, t.es_prueba,
              t.modalidad_plantel, t.formato_equipo,
              t.inscripcion_monto, t.costo_inscripcion, t.cupos_maximos
         from public.torneos t
        where t.id = $1${lock ? ' for update' : ''}`,
      [torneoId],
    )).rows[0];
    if (!row) throw fail(404, 'TEAM_CANCEL_TOURNAMENT_NOT_FOUND');
    return row;
  }

  async function tournamentCancellationSupported(c, torneo) {
    if (torneo?.plan_nations != null) return false;
    if (clean(torneo?.deporte) && lower(torneo.deporte) !== 'padbol') return false;
    if (['selecciones', 'seleccion'].includes(lower(torneo?.modalidad_plantel)) || ['selecciones', 'seleccion'].includes(lower(torneo?.formato_equipo))) return false;
    const lightning = await c.query('select 1 from public.qa_torneo_relampago where torneo_id=$1 limit 1', [torneo.id]);
    return lightning.rowCount === 0;
  }

  async function assertSupportedTournament(c, torneo) {
    if (!(await tournamentCancellationSupported(c, torneo))) throw fail(409, 'TEAM_CANCEL_UNSUPPORTED_TOURNAMENT');
  }

  function ownTeamCandidates(c, torneoId, actor, actorEmail, { mode = 'any' } = {}) {
    const cancelFilter = mode === 'active' ? 'and e.cancelado_at is null'
      : mode === 'cancelled' ? 'and e.cancelado_at is not null'
      : '';
    const order = mode === 'cancelled' ? 'order by e.cancelado_at desc nulls last, e.id desc' : 'order by e.id';
    const limit = mode === 'cancelled' ? 1 : 2;
    return c.query(
      `select e.id, e.nombre, e.creador_id, e.inscripcion_estado,
              e.cancelado_at, e.cancelado_por, e.cancelacion_motivo,
              e.xmin::text as team_xmin
         from public.equipos e
        where e.torneo_id = $1 ${cancelFilter}
          and (
            e.creador_id = $2::uuid
            or exists (
              select 1 from public.torneo_participantes p
              join public.torneo_participante_equipos pe
                on pe.torneo_id = p.torneo_id and pe.participante_id = p.id
              where p.torneo_id = e.torneo_id
                and pe.equipo_id = e.id
                and (p.linked_user_id = $2::uuid or pe.cuenta_user_id = $2::uuid)
            )
            or exists (
              select 1
                from jsonb_array_elements(case when jsonb_typeof(e.jugadores) = 'array' then e.jugadores else '[]'::jsonb end) j
               where lower(coalesce(nullif(j->>'user_id', ''), nullif(j->>'id', ''), nullif(j->>'participante_id', ''), '')) = lower($2::text)
                  or ($3::text <> '' and lower(coalesce(j->>'email', '')) = lower($3::text))
            )
          )
        ${order}
        limit ${limit}`,
      [torneoId, actor, lower(actorEmail)],
    );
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
    if ((await c.query('select 1 from public.torneo_partido_participacion where torneo_id=$1 limit 1', [torneoId])).rowCount > 0) return true;
    return (await c.query('select 1 from public.torneo_partido_alineaciones where torneo_id=$1 limit 1', [torneoId])).rowCount > 0;
  }

  function blockReason(ctx, torneo, activity, payment) {
    if (!ctx) return 'TEAM_CANCEL_NOT_ENROLLED';
    if (ctx.role !== 'creador') return 'TEAM_CANCEL_CREATOR_ONLY';
    if (ctx.team.cancelado_at) return 'TEAM_CANCEL_ALREADY_CANCELLED';
    if (!PRE_START.has(lower(torneo.estado))) return 'TEAM_CANCEL_TOURNAMENT_STARTED';
    if (activity) return 'TEAM_CANCEL_RESULTS_PRESENT';
    if (payment.required) return 'TEAM_CANCEL_PAYMENT_REVIEW_REQUIRED';
    return null;
  }

  async function context(c, torneoId, actor, actorEmail, { mode = 'any' } = {}) {
    const rows = (await ownTeamCandidates(c, torneoId, actor, actorEmail, { mode })).rows;
    if (mode !== 'cancelled' && rows.length > 1) throw fail(409, 'TEAM_CANCEL_AMBIGUOUS');
    if (!rows.length) return null;
    const team = rows[0];
    return { team, role: lower(team.creador_id) === actor ? 'creador' : 'miembro', version: String(team.team_xmin) };
  }

  return {
    async read({ actorId, actorEmail = '', torneoId } = {}) {
      const actor = assertActor(actorId);
      const id = Number(torneoId);
      if (!Number.isSafeInteger(id) || id <= 0) throw fail(400, 'TEAM_CANCEL_TOURNAMENT_INVALID');
      return tx(async c => {
        const torneo = await loadTournament(c, id);
        const supported = await tournamentCancellationSupported(c, torneo);
        // A player may re-enter with a new team after an earlier cancellation.
        // Prefer the current active enrollment; if none, return the latest
        // cancelled historical team instead of declaring an ambiguous read.
        const ctx = (await context(c, id, actor, actorEmail, { mode: 'active' }))
          || (await context(c, id, actor, actorEmail, { mode: 'cancelled' }));
        const activity = ctx ? await hasMatchActivity(c, id) : false;
        const payment = ctx ? paymentReviewRequired(torneo, ctx.team) : { required: false, reason: null };
        const reason = supported ? blockReason(ctx, torneo, activity, payment) : 'TEAM_CANCEL_UNSUPPORTED_TOURNAMENT';
        const base = {
          ok: true,
          torneo_id: id,
          torneo_estado: torneo.estado,
          pre_inicio: PRE_START.has(lower(torneo.estado)),
          actividad_partidos: activity,
          team_cancel_supported: supported,
        };
        if (!ctx) return {...base, equipo: null, motivo: reason};
        return {
          ...base,
          equipo: {
            equipo_id: Number(ctx.team.id),
            equipo_nombre: ctx.team.nombre ?? '',
            rol: ctx.role,
            inscripcion_estado: ctx.team.inscripcion_estado ?? null,
            cancelado: Boolean(ctx.team.cancelado_at),
            cancelado_at: ctx.team.cancelado_at ?? null,
            cancelacion_motivo: ctx.team.cancelacion_motivo ?? null,
            cancelado_por_mi: Boolean(ctx.team.cancelado_at && lower(ctx.team.cancelado_por) === actor),
            puede_cancelar: !reason,
            motivo_bloqueo: reason,
            payment_review_required: payment.required,
            version: ctx.version,
          },
          motivo: reason,
        };
      });
    },

    async cancel({ actorId, actorEmail = '', torneoId, body } = {}) {
      const actor = assertActor(actorId);
      const id = Number(torneoId);
      if (!Number.isSafeInteger(id) || id <= 0) throw fail(400, 'TEAM_CANCEL_TOURNAMENT_INVALID');
      const request = normalizeTeamCancellationRequest(body);
      return tx(async c => {
        const torneo = await loadTournament(c, id, { lock: true });
        await assertSupportedTournament(c, torneo);
        const existing = (await c.query(
          `select actor_id, accion, payload, receipt
             from public.torneo_participante_operaciones
            where torneo_id=$1 and request_id=$2`,
          [id, request.request_id],
        )).rows[0];
        if (existing) {
          if (lower(existing.actor_id) !== actor || existing.accion !== ACTION_CANCEL || !samePayload(existing.payload, request)) {
            throw fail(409, 'TEAM_CANCEL_OPERATION_CONFLICT');
          }
          return {...existing.receipt, idempotent: true};
        }

        const team = (await c.query(
          `select id, torneo_id, nombre, creador_id, inscripcion_estado,
                  cancelado_at, cancelado_por, cancelacion_motivo,
                  xmin::text as team_xmin
             from public.equipos
            where id=$1 and torneo_id=$2
            for update`,
          [request.expected_equipo_id, id],
        )).rows[0];
        if (!team) throw fail(404, 'TEAM_CANCEL_NOT_FOUND');
        if (lower(team.creador_id) !== actor) throw fail(403, 'TEAM_CANCEL_CREATOR_ONLY');
        if (team.cancelado_at) throw fail(409, 'TEAM_CANCEL_ALREADY_CANCELLED');
        if (!PRE_START.has(lower(torneo.estado))) throw fail(409, 'TEAM_CANCEL_TOURNAMENT_STARTED');
        if (await hasMatchActivity(c, id)) throw fail(409, 'TEAM_CANCEL_RESULTS_PRESENT');
        if (paymentReviewRequired(torneo, team).required) throw fail(409, 'TEAM_CANCEL_PAYMENT_REVIEW_REQUIRED');
        if (String(team.team_xmin) !== request.expected_version) throw fail(409, 'TEAM_CANCEL_VERSION_CONFLICT');

        // Single-writer boundary: the migration trigger only accepts this
        // transaction-local marker from the authenticated service writer.
        await c.query("set local app.qa697_team_cancel_writer = 'on'");
        const updated = (await c.query(
          `update public.equipos
              set cancelado_at = now(),
                  cancelado_por = $3::uuid,
                  cancelacion_motivo = $4
            where id=$1 and torneo_id=$2 and xmin::text=$5 and cancelado_at is null
            returning id, nombre, inscripcion_estado, cancelado_at,
                      cancelado_por, cancelacion_motivo, xmin::text as team_xmin`,
          [team.id, id, actor, request.motivo, request.expected_version],
        )).rows[0];
        if (!updated) throw fail(409, 'TEAM_CANCEL_VERSION_CONFLICT');

        // Release active sporting membership while preserving every historical
        // participant/relation row and the team roster snapshot. A later
        // authorized re-entry creates a new linked participant; the old team
        // and its matches remain intact.
        const released = await c.query(
          `update public.torneo_participantes p
              set linked_user_id = null,
                  estado_vinculacion = 'sin_cuenta'
            where p.torneo_id = $1
              and exists (
                select 1 from public.torneo_participante_equipos pe
                 where pe.torneo_id = p.torneo_id
                   and pe.participante_id = p.id
                   and pe.equipo_id = $2
              )
            returning p.id`,
          [id, team.id],
        );
        await c.query(
          `update public.torneo_participante_equipos
              set cuenta_user_id = null
            where torneo_id = $1 and equipo_id = $2 and cuenta_user_id is not null`,
          [id, team.id],
        );

        const receipt = {
          ok: true,
          torneo_id: id,
          action: ACTION_CANCEL,
          equipo_id: Number(updated.id),
          equipo_nombre: updated.nombre ?? team.nombre ?? '',
          rol: 'creador',
          cancelado: true,
          cancelado_at: updated.cancelado_at,
          cancelacion_motivo: updated.cancelacion_motivo,
          equipo_preservado: true,
          capitan_preservado: true,
          historial_partidos_preservado: true,
          participantes_preservados: true,
          relaciones_preservadas: true,
          miembros_liberados: released.rowCount ?? 0,
          at: new Date().toISOString(),
        };
        await c.query(
          `insert into public.torneo_participante_operaciones
             (torneo_id, request_id, actor_id, accion, payload, receipt)
           values ($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
          [id, request.request_id, actor, ACTION_CANCEL, JSON.stringify(request), JSON.stringify(receipt)],
        );
        return {...receipt, idempotent: false};
      });
    },
  };
}

export function createTeamCancellationStore(pool) {
  return createStore(pool);
}

export { ACTION_CANCEL, PRE_START };
