import {canReadQaCatalogRow} from '../qaCatalogVisibility.js';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../sedeQaRuntimeGuard.js';

export const OPENING_NOTICE_QA_TYPE = 'torneo_apertura_qa';
const fail = (status, code) => Object.assign(new Error(code), {status, code});
const positiveId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const lower = value => String(value ?? '').trim().toLowerCase();

export function normalizeOpeningSubscriptionBodies(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => key !== 'suscrito')
    || typeof body.suscrito !== 'boolean') {
    throw fail(400, 'OPENING_SUBSCRIPTION_INVALID');
  }
  return {suscrito: body.suscrito};
}

function openingState(row, now) {
  const pending = ['planificacion', 'proximo'].includes(lower(row.estado))
    && row.modo === 'abierta'
    && (row.window_configured === false || (row.closes_at != null
    && new Date(row.closes_at).getTime() > now.getTime()));
  return {
    mode: row.modo,
    state: row.estado,
    open_at: row.opens_at || null,
    close_at: row.closes_at || null,
    open_revision: Number(row.open_revision) || 0,
    capacity: Number(row.cupos_maximos) || 0,
    can_subscribe: pending,
    pending,
  };
}

function publicSubscription(row) {
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    active: row.active === true,
    subscription_hash: row.subscription_hash,
    last_open_revision: Number(row.last_open_revision) || 0,
    last_notification_id: row.last_notification_id == null ? null : String(row.last_notification_id),
    last_notified_at: row.last_notified_at || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

function visibleQaTournament(row, audience, env) {
  return row?.es_prueba === true
    && canReadQaCatalogRow({id: row.id, sede_id: row.sede_id, es_prueba: row.es_prueba}, audience, {env});
}

export function createTournamentOpeningSubscriptionQaStore({pool, runtime, env = process.env}) {
  if (!qaGuardRequired(runtime, env)) return null;
  const db = createQaGuardedPool(pool, {runtime, env});
  const tx = async fn => {
    const c = await db.connect();
    try { await c.query('begin'); await c.query("set local lock_timeout='2000ms'"); await c.query("set local statement_timeout='5000ms'"); const out = await fn(c); await c.query('commit'); return out; }
    catch (error) { await c.query('rollback'); throw error; }
    finally { c.release(); }
  };
  async function context(c, torneoId, audience) {
    if (!positiveId(torneoId)) throw fail(400, 'OPENING_TOURNAMENT_INVALID');
    // Same lock order as the opening transition: tournament first, window second.
    await c.query('select id from public.torneos where id=$1 for update',[Number(torneoId)]);
    const tournament = (await c.query(`select id,sede_id,nombre,estado,es_prueba,nivel_torneo,cupos_maximos,cantidad_equipos,fecha_inicio,fecha_fin from public.torneos where id=$1`,[Number(torneoId)])).rows[0];
    const window = (await c.query(`select modo,opens_at,closes_at,open_revision from public.torneo_registration_window_qa where torneo_id=$1 for update`,[Number(torneoId)])).rows[0];
    const row = tournament ? {...tournament, modo:'abierta', ...window, window_configured:Boolean(window)} : null;
    if (!row || !visibleQaTournament(row, audience, env)) throw fail(404, 'OPENING_NOT_VISIBLE');
    if (row.es_prueba !== true) throw fail(409, 'OPENING_QA_EVENT_REQUIRED');
    if (row.modo !== 'abierta') throw fail(409, 'OPENING_NOT_AVAILABLE');
    // Following an upcoming opening does not reserve a place. The actual
    // opening/enrollment transition still enforces its own capacity guards.
    const now = (await c.query('select clock_timestamp() as now')).rows[0].now;
    return {row, now: new Date(now), opening: openingState(row, new Date(now))};
  }
  async function own(c, torneoId, userId) {
    return (await c.query(`select id,torneo_id,user_id,active,subscription_hash,last_open_revision,last_notification_id,last_notified_at,created_at,updated_at
      from public.torneo_opening_subscription_qa where torneo_id=$1 and user_id=$2`,[Number(torneoId),userId])).rows[0] || null;
  }
  return {
    async read({torneoId, user, audience}) {
      if (!user?.id) throw fail(401, 'AUTH_REQUIRED');
      return tx(async c => {
        const ctx = await context(c, torneoId, audience);
        const found = await own(c, torneoId, user.id);
        return {ok: true, torneo_id: Number(torneoId), subscribed: found?.active === true, can_subscribe: ctx.opening.can_subscribe, opening: ctx.opening, subscription: publicSubscription(found)};
      });
    },
    async update({torneoId, user, audience, body}) {
      if (!user?.id) throw fail(401, 'AUTH_REQUIRED');
      const {suscrito} = normalizeOpeningSubscriptionBodies(body);
      return tx(async c => {
        const ctx = await context(c, torneoId, audience);
        const found = await own(c, torneoId, user.id);
        if (suscrito) {
          if (found?.active === true) {
            return {ok: true, torneo_id: Number(torneoId), subscribed: true, can_subscribe: ctx.opening.can_subscribe, idempotent: true, opening: ctx.opening, subscription: publicSubscription(found)};
          }
          if (!ctx.opening.can_subscribe) throw fail(409, 'OPENING_NOT_PENDING');
          const row = (await c.query('insert into public.torneo_opening_subscription_qa(torneo_id,user_id,active) values($1,$2,true) on conflict(torneo_id,user_id) do update set active=true,updated_at=clock_timestamp() returning *',[Number(torneoId), user.id])).rows[0];
          return {ok: true, torneo_id: Number(torneoId), subscribed: row?.active === true, can_subscribe: ctx.opening.can_subscribe, idempotent: false, opening: ctx.opening, subscription: publicSubscription(row)};
        }
        const row = found
          ? (await c.query('update public.torneo_opening_subscription_qa set active=false,updated_at=clock_timestamp() where torneo_id=$1 and user_id=$2 returning *',[Number(torneoId),user.id])).rows[0]
          : null;
        return {ok: true, torneo_id: Number(torneoId), subscribed: false, can_subscribe: ctx.opening.can_subscribe, idempotent: found?.active !== true, opening: ctx.opening, subscription: publicSubscription(row)};
      });
    },
  };
}

export function assertOpeningSubscriptionQa(runtime, env) {
  assertQaRuntime(runtime, env);
}
