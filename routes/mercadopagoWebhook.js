import { MercadoPagoConfig, Payment } from 'mercadopago';
import crypto from 'node:crypto';
import { mapPagoExitosoPollDto } from '../lib/dto/reservaDto.js';
import { resolveHttpStatus } from '../lib/httpErrors.js';
import { safeQueryLog, summarizeError } from '../lib/safeLog.js';
import { mercadoPagoWebhookRateLimit } from '../lib/rateLimit.js';
import {
  findMercadoPagoConnectionByAccount,
  resolveMercadoPagoSellerToken,
  sameMercadoPagoPayment,
} from '../lib/paymentCheckoutRouting.js';

/** Tolerancia mínima ARS entre monto MP y precio_esperado (redondeos MP). */
export const PAYMENT_AMOUNT_TOLERANCE = 1;

export const MP_WEBHOOK_PUBLIC_ERROR = 'No se pudo procesar el webhook de Mercado Pago';
export const MP_WEBHOOK_INVALID_PAYLOAD_ERROR = 'Solicitud de webhook inválida';
export const MP_WEBHOOK_VERIFY_UNAVAILABLE_ERROR = 'No se pudo verificar el pago en este momento';

const ALLOWED_PRE_CONFIRM_ESTADOS = new Set(['pendiente', 'prereserva']);
const MP_SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;
const mpReplayCache = new Map();

const RESERVA_CONFIRM_SELECT = `
  id, estado, pago_estado, sede, fecha, hora, cancha, whatsapp, telefono,
  precio, precio_esperado, moneda, monto_pagado, mp_payment_id, user_id, sede_id
`;

function jsonError(res, status, message, extra = {}) {
  if (res.headersSent) return;
  return res.status(status).json({ ok: false, error: message, ...extra });
}

function parseSignatureHeader(value) {
  const parts = Object.fromEntries(String(value || '').split(',').map((part) => part.trim().split('=', 2)));
  return { ts: parts.ts || '', v1: parts.v1 || '' };
}

export function verifyMercadoPagoWebhookSignature(req, {
  env = process.env,
  now = Date.now(),
} = {}) {
  const mode = String(env.BACKEND_RUNTIME_MODE || '').trim().toLowerCase();
  const secret = String(env.MERCADOPAGO_WEBHOOK_SECRET || '').trim();
  const signature = parseSignatureHeader(req.headers?.['x-signature']);
  const requestId = String(req.headers?.['x-request-id'] || '').trim();
  const dataId = String(extractMercadoPagoPaymentId(req) || '').trim().toLowerCase();
  if (!secret) {
    if (mode === 'development' || mode === 'test') return { ok: true, compatibilityUnsigned: true };
    return { ok: false, status: 503, code: 'MP_WEBHOOK_SIGNATURE_NOT_CONFIGURED' };
  }
  if (!signature.ts || !/^[a-f0-9]{64}$/i.test(signature.v1) || !requestId || !dataId) {
    return { ok: false, status: 401, code: 'MP_WEBHOOK_SIGNATURE_INVALID' };
  }
  const rawTs = Number(signature.ts);
  const timestampMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
  if (!Number.isFinite(timestampMs) || timestampMs > now + 60_000 || now - timestampMs > MP_SIGNATURE_MAX_AGE_MS) {
    return { ok: false, status: 401, code: 'MP_WEBHOOK_SIGNATURE_EXPIRED' };
  }
  const manifest = `id:${dataId};request-id:${requestId};ts:${signature.ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const provided = Buffer.from(signature.v1.toLowerCase(), 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (provided.length !== expectedBuffer.length || !crypto.timingSafeEqual(provided, expectedBuffer)) {
    return { ok: false, status: 401, code: 'MP_WEBHOOK_SIGNATURE_INVALID' };
  }
  const replayKey = `${requestId}:${signature.ts}:${signature.v1.toLowerCase()}`;
  const replayState = mpReplayCache.get(replayKey);
  if (replayState?.state === 'done') return { ok: true, replay: true };
  if (replayState?.state === 'processing') return { ok: true, inFlight: true };
  if (mpReplayCache.size > 1000) {
    const cutoff = now - MP_SIGNATURE_MAX_AGE_MS;
    for (const [key, entry] of mpReplayCache) if (entry.at < cutoff) mpReplayCache.delete(key);
  }
  return { ok: true, replay: false, replayKey };
}

export function buildMercadoPagoWebhookClientError(err, { invalidPayload = false } = {}) {
  if (invalidPayload) {
    return {
      status: 400,
      body: { ok: false, error: MP_WEBHOOK_INVALID_PAYLOAD_ERROR },
    };
  }

  const status = resolveHttpStatus(err, 500);
  let error = MP_WEBHOOK_PUBLIC_ERROR;

  if (status === 503) {
    error = MP_WEBHOOK_VERIFY_UNAVAILABLE_ERROR;
  }

  return {
    status,
    body: { ok: false, error },
  };
}

function logMercadoPagoWebhookError(err, extra = {}) {
  console.error('❌ MP webhook:', {
    ...summarizeError(err),
    code: err?.code ?? undefined,
    status: err?.status ?? undefined,
    ...extra,
  });
}

export function parseReservaIdFromExternalReference(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep */
  }

  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  try {
    const o = JSON.parse(s);
    if (o == null) return null;
    if (typeof o === 'number' && Number.isFinite(o) && o > 0) return o;
    if (typeof o === 'string' && /^\d+$/.test(o.trim())) return parseInt(o.trim(), 10);
    if (typeof o === 'object') {
      const candidate = o.reserva_id ?? o.id ?? o.reservaId;
      const n = parseInt(String(candidate ?? ''), 10);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
  } catch {
    /* not JSON — ignore */
  }

  return null;
}

export function extractMercadoPagoPaymentId(req) {
  const q = req.query || {};
  if (q['data.id']) return String(q['data.id']).trim();
  if (String(q.topic || '').toLowerCase() === 'payment' && q.id) {
    return String(q.id).trim();
  }
  if (q.payment_id) return String(q.payment_id).trim();
  if (q.collection_id && String(q.collection_status || q.status || '').toLowerCase() === 'approved') {
    return String(q.collection_id).trim();
  }

  const b = req.body || {};
  if (String(b.type || '').toLowerCase() === 'payment' && b.data?.id != null) {
    return String(b.data.id).trim();
  }
  if (String(b.action || '').startsWith('payment.') && b.data?.id != null) {
    return String(b.data.id).trim();
  }
  if (b.payment_id != null) return String(b.payment_id).trim();

  return null;
}

function parseReservaIdFromRequest(req) {
  const q = req.query || {};
  const fromQuery = parseReservaIdFromExternalReference(
    q.external_reference ?? q.reserva_id ?? q.reservaId,
  );
  if (fromQuery) return fromQuery;
  const b = req.body || {};
  return parseReservaIdFromExternalReference(
    b.external_reference ?? b.reserva_id ?? b.reservaId,
  );
}

async function collectMpAccessTokensPg(pgPool, defaultToken) {
  const tokens = [];
  const main = String(defaultToken || process.env.MP_ACCESS_TOKEN || '').trim();
  if (main) tokens.push(main);

  if (pgPool) {
    try {
      const { rows } = await pgPool.query(
        `SELECT DISTINCT mp_access_token
         FROM sedes
         WHERE mp_access_token IS NOT NULL AND trim(mp_access_token) <> ''`,
      );
      for (const row of rows) {
        const t = String(row.mp_access_token || '').trim();
        if (t && !tokens.includes(t)) tokens.push(t);
      }
    } catch (err) {
      console.warn('⚠️ MP tokens sedes pg:', err.message);
    }
  }

  return tokens;
}

export async function fetchMercadoPagoPaymentById(paymentId, pgPool, defaultToken) {
  const id = String(paymentId || '').trim();
  if (!id) throw new Error('payment id vacío');

  const tokens = await collectMpAccessTokensPg(pgPool, defaultToken);
  if (!tokens.length) throw new Error('Ningún MP_ACCESS_TOKEN configurado');

  let lastErr;
  for (const token of tokens) {
    try {
      const client = new MercadoPagoConfig({ accessToken: token });
      const api = new Payment(client);
      const data = await api.get({ id });
      if (data?.id != null) return data;
    } catch (e) {
      lastErr = e;
    }
  }

  throw lastErr || new Error('No se pudo obtener el pago en Mercado Pago');
}

export async function fetchMercadoPagoPaymentWithToken(paymentId, accessToken) {
  const id = String(paymentId || '').trim();
  const token = String(accessToken || '').trim();
  if (!id) throw new Error('payment id vacío');
  if (!token) throw new Error('MP access token vacío');
  const client = new MercadoPagoConfig({ accessToken: token });
  const data = await new Payment(client).get({ id });
  if (!data || data.id == null) throw new Error('No se pudo obtener el pago en Mercado Pago');
  return data;
}

function normalizeEstado(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function normalizeMpCurrency(moneda) {
  const normalized = String(moneda ?? '').trim().toLowerCase();
  return normalized || null;
}

export function assertMpCurrencyMatchesReserva(paymentCurrencyId, reservaMoneda) {
  const paymentCurrency = normalizeMpCurrency(paymentCurrencyId);
  if (!paymentCurrency) {
    const err = new Error('Pago sin moneda (currency_id)');
    err.status = 400;
    err.code = 'MP_CURRENCY_MISSING';
    throw err;
  }

  const reservaCurrency = normalizeMpCurrency(reservaMoneda) || 'ars';
  if (paymentCurrency !== reservaCurrency) {
    const err = new Error(
      `Moneda del pago (${paymentCurrencyId}) no coincide con la reserva (${reservaMoneda ?? 'ARS'})`,
    );
    err.status = 400;
    err.code = 'MP_CURRENCY_MISMATCH';
    throw err;
  }
}

export function assertPaymentAmountCoversExpected(montoPagado, precioEsperado, tolerance = PAYMENT_AMOUNT_TOLERANCE) {
  const paid = Number(montoPagado);
  const expected = Number(precioEsperado);
  if (!Number.isFinite(expected) || expected <= 0) {
    const err = new Error('La reserva no tiene precio_esperado válido');
    err.status = 400;
    throw err;
  }
  if (!Number.isFinite(paid) || paid <= 0) {
    const err = new Error('Monto del pago inválido');
    err.status = 400;
    throw err;
  }
  if (paid + tolerance < expected) {
    const err = new Error(
      `Monto pagado insuficiente: ${paid} < precio_esperado ${expected}`,
    );
    err.status = 402;
    err.monto_pagado = paid;
    err.precio_esperado = expected;
    throw err;
  }
}

async function fetchReservaForPaymentConfirmPg(pgPool, reservaId) {
  const rid = parseInt(String(reservaId), 10);
  const { rows } = await pgPool.query(
    `SELECT ${RESERVA_CONFIRM_SELECT} FROM reservas WHERE id = $1`,
    [rid],
  );
  return rows[0] ?? null;
}

export async function assertMpPaymentIdNotUsedOnOtherReservaPg(pgPool, mpPaymentId, reservaId) {
  if (!mpPaymentId) return null;

  let rows;
  try {
    ({ rows } = await pgPool.query(
      `SELECT id, estado, pago_estado FROM reservas
       WHERE mp_payment_id = $1 AND id <> $2
       LIMIT 1`,
      [mpPaymentId, reservaId],
    ));
  } catch {
    const err = new Error('No se pudo verificar unicidad del pago de Mercado Pago');
    err.status = 503;
    err.code = 'MP_PAYMENT_ID_CHECK_FAILED';
    throw err;
  }

  if (rows[0]) {
    const err = new Error(`El pago MP ${mpPaymentId} ya fue usado en la reserva ${rows[0].id}`);
    err.status = 409;
    err.code = 'MP_PAYMENT_ID_ALREADY_USED';
    throw err;
  }
  return null;
}

/**
 * Valida pago MP + reserva antes de confirmar. No muta DB.
 */
export async function validateVerifiedPaymentForReserva(pgPool, payment) {
  if (!pgPool) {
    const err = new Error('DATABASE_URL no configurada — pgPool no disponible');
    err.status = 503;
    throw err;
  }

  const status = String(payment?.status || '').toLowerCase();
  if (status !== 'approved') {
    const err = new Error(status ? `Pago en estado ${status}` : 'Estado de pago desconocido');
    err.status = 400;
    err.payment_status = status;
    throw err;
  }

  const reservaId = parseReservaIdFromExternalReference(payment.external_reference);
  if (!reservaId) {
    const err = new Error('external_reference vacío o no es un reserva_id válido');
    err.status = 400;
    throw err;
  }

  const mpPaymentId = payment?.id != null ? String(payment.id).trim() : null;
  if (!mpPaymentId) {
    const err = new Error('Pago MP sin id');
    err.status = 400;
    throw err;
  }

  const montoPagado = payment.transaction_amount != null
    ? Number(payment.transaction_amount)
    : null;

  const reserva = await fetchReservaForPaymentConfirmPg(pgPool, reservaId);
  if (!reserva) {
    const err = new Error(`Reserva ${reservaId} no encontrada`);
    err.status = 404;
    throw err;
  }

  const estado = normalizeEstado(reserva.estado);
  const pagoEstado = normalizeEstado(reserva.pago_estado);

  if (estado === 'confirmada' && pagoEstado === 'pagado') {
    if (reserva.mp_payment_id && String(reserva.mp_payment_id) !== mpPaymentId) {
      const err = new Error('La reserva ya está confirmada con otro pago');
      err.status = 409;
      throw err;
    }
    return {
      reservaId,
      reserva,
      montoPagado,
      mpPaymentId,
      already: true,
    };
  }

  if (!ALLOWED_PRE_CONFIRM_ESTADOS.has(estado)) {
    const err = new Error(`Estado de reserva no válido para confirmar pago: ${estado || 'desconocido'}`);
    err.status = 400;
    throw err;
  }

  if (reserva.precio_esperado == null || Number(reserva.precio_esperado) <= 0) {
    const err = new Error('La reserva no tiene precio_esperado — crear checkout con crear-preferencia');
    err.status = 400;
    throw err;
  }

  assertMpCurrencyMatchesReserva(payment.currency_id, reserva.moneda);
  assertPaymentAmountCoversExpected(montoPagado, reserva.precio_esperado);
  await assertMpPaymentIdNotUsedOnOtherReservaPg(pgPool, mpPaymentId, reservaId);

  return {
    reservaId,
    reserva,
    montoPagado,
    mpPaymentId,
    already: false,
  };
}

/**
 * Confirma reserva con datos ya verificados. Único punto de UPDATE a confirmada/pagado vía MP.
 */
export async function confirmReservaAfterVerifiedPayment(pgPool, {
  reservaId,
  montoPagado,
  mpPaymentId,
}) {
  if (!pgPool) {
    const err = new Error('DATABASE_URL no configurada — pgPool no disponible');
    err.status = 503;
    throw err;
  }

  const rid = parseInt(String(reservaId), 10);
  if (!Number.isFinite(rid) || rid <= 0) {
    const err = new Error('reserva_id inválido');
    err.status = 400;
    throw err;
  }

  const monto = Number(montoPagado);
  const pid = String(mpPaymentId || '').trim();
  if (!pid) {
    const err = new Error('mp_payment_id requerido');
    err.status = 400;
    throw err;
  }

  let updatedRows;
  try {
    ({ rows: updatedRows } = await pgPool.query(
      `UPDATE reservas
       SET estado = 'confirmada',
           pago_estado = 'pagado',
           monto_pagado = $2::numeric,
           mp_payment_id = $3
       WHERE id = $1
         AND lower(trim(estado)) IN ('pendiente', 'prereserva')
       RETURNING ${RESERVA_CONFIRM_SELECT}`,
      [rid, Number.isFinite(monto) ? monto : null, pid],
    ));
  } catch (updateErr) {
    if (!/mp_payment_id|colum|column/i.test(String(updateErr.message || ''))) throw updateErr;
    ({ rows: updatedRows } = await pgPool.query(
      `UPDATE reservas
       SET estado = 'confirmada',
           pago_estado = 'pagado',
           monto_pagado = $2::numeric
       WHERE id = $1
         AND lower(trim(estado)) IN ('pendiente', 'prereserva')
       RETURNING id, estado, pago_estado, sede, fecha, hora, cancha, whatsapp, telefono,
                 precio, precio_esperado, moneda, monto_pagado, user_id`,
      [rid, Number.isFinite(monto) ? monto : null],
    ));
  }

  if (updatedRows[0]) {
    return { reserva: updatedRows[0], already: false };
  }

  const existing = await fetchReservaForPaymentConfirmPg(pgPool, rid);
  if (!existing) {
    const err = new Error(`Reserva ${rid} no encontrada`);
    err.status = 404;
    throw err;
  }

  const estado = normalizeEstado(existing.estado);
  const pagoEstado = normalizeEstado(existing.pago_estado);
  if (estado === 'confirmada' && pagoEstado === 'pagado') {
    return { reserva: existing, already: true };
  }

  const err = new Error(`No se pudo confirmar la reserva ${rid} (estado actual: ${estado})`);
  err.status = 409;
  throw err;
}

/** @deprecated Usar confirmReservaAfterVerifiedPayment + validateVerifiedPaymentForReserva */
export async function confirmarReservaPorPagoPg(pgPool, reservaId, payment) {
  const validated = await validateVerifiedPaymentForReserva(pgPool, payment);
  if (validated.already) {
    return { reserva: validated.reserva, already: true };
  }
  return confirmReservaAfterVerifiedPayment(pgPool, {
    reservaId: validated.reservaId,
    montoPagado: validated.montoPagado,
    mpPaymentId: validated.mpPaymentId,
  });
}

function paymentMismatch(message, code = 'MP_PAYMENT_RECONSULT_MISMATCH') {
  const err = new Error(message);
  err.status = 409;
  err.code = code;
  return err;
}

async function fetchExactMercadoPagoPayment(pgPool, paymentId, reserva, deps = {}) {
  const seller = await resolveMercadoPagoSellerToken({
    pgPool,
    sedeId: reserva.sede_id,
    runtime: deps.runtime,
    env: deps.env,
    defaultToken: deps.defaultMpToken,
  });
  const payment = await fetchMercadoPagoPaymentWithToken(paymentId, seller.token);
  const expectedCollectorId = seller.mode === 'oauth' ? seller.accountId : (deps.mpUserId ? String(deps.mpUserId) : null);
  return { payment, seller, expectedCollectorId };
}

async function reconsultMercadoPagoPayment(pgPool, paymentId, deps = {}) {
  const expectedLiveMode = deps.runtime?.staging === true ? false : true;
  const reservaHint = parseReservaIdFromExternalReference(deps.reservaId ?? '');
  const mpUserId = deps.mpUserId == null ? '' : String(deps.mpUserId).trim();
  let reserva = null;
  let seller = null;
  let expectedCollectorId = null;
  let payment = null;
  let discovered = null;

  if (reservaHint) {
    reserva = await fetchReservaForPaymentConfirmPg(pgPool, reservaHint);
    if (reserva) {
      const exact = await fetchExactMercadoPagoPayment(pgPool, paymentId, reserva, deps);
      payment = exact.payment;
      seller = exact.seller;
      expectedCollectorId = exact.expectedCollectorId;
    }
  }

  if (!payment && mpUserId) {
    const connection = await findMercadoPagoConnectionByAccount({
      pgPool, accountId: mpUserId, runtime: deps.runtime, env: deps.env,
    });
    if (connection) {
      seller = await resolveMercadoPagoSellerToken({
        pgPool, sedeId: connection.sedeId, runtime: deps.runtime, env: deps.env, defaultToken: deps.defaultMpToken,
      });
      if (seller.mode !== 'oauth' || String(seller.accountId) !== String(connection.accountId)) {
        throw paymentMismatch('El hint de vendedor OAuth no coincide con la cuenta vinculada', 'MP_OAUTH_SELLER_MISMATCH');
      }
      expectedCollectorId = seller.accountId;
      payment = await fetchMercadoPagoPaymentWithToken(paymentId, seller.token);
    }
  }

  if (!payment) {
    // Legacy discovery keeps platform/sede legacy tokens only. OAuth tokens are never scanned; a mapped seller is selected by hint.
    discovered = await fetchMercadoPagoPaymentById(paymentId, pgPool, deps.defaultMpToken);
    const discoveredReservaId = parseReservaIdFromExternalReference(discovered?.external_reference);
    if (!discoveredReservaId) {
      const err = new Error('external_reference vacío o no es un reserva_id válido');
      err.status = 400;
      throw err;
    }
    reserva = await fetchReservaForPaymentConfirmPg(pgPool, discoveredReservaId);
    if (!reserva) {
      const err = new Error(`Reserva ${discoveredReservaId} no encontrada`);
      err.status = 404;
      throw err;
    }
    const resolved = await resolveMercadoPagoSellerToken({
      pgPool, sedeId: reserva.sede_id, runtime: deps.runtime, env: deps.env, defaultToken: deps.defaultMpToken,
    });
    if (resolved.mode === 'oauth') {
      throw paymentMismatch('La notificación OAuth requiere un user_id mapeado al vendedor de la sede', 'MP_OAUTH_USER_HINT_REQUIRED');
    }
    seller = resolved;
    expectedCollectorId = mpUserId || null;
    payment = await fetchMercadoPagoPaymentWithToken(paymentId, seller.token);
    if (!sameMercadoPagoPayment(discovered, payment)) {
      throw paymentMismatch('La reconsulta del pago no coincide con el vendedor de la sede');
    }
  }

  const reservaId = parseReservaIdFromExternalReference(payment?.external_reference);
  if (!reservaId) {
    const err = new Error('external_reference vacío o no es un reserva_id válido');
    err.status = 400;
    throw err;
  }
  if (reserva && Number(reserva.id) !== Number(reservaId)) {
    throw paymentMismatch('El pago no corresponde a la reserva indicada', 'MP_RESERVATION_MISMATCH');
  }
  if (!reserva) reserva = await fetchReservaForPaymentConfirmPg(pgPool, reservaId);
  if (!reserva) {
    const err = new Error(`Reserva ${reservaId} no encontrada`);
    err.status = 404;
    throw err;
  }
  if (seller?.sedeId != null && Number(seller.sedeId) !== Number(reserva.sede_id)) {
    // A seller can have separate OAuth grants for multiple venues. The hint
    // identifies an account, never the reservation's grant: re-read with the
    // exact venue token and compare the provider truth before confirming.
    const exact = await fetchExactMercadoPagoPayment(pgPool, paymentId, reserva, deps);
    if (exact.seller.mode !== 'oauth' || seller.mode !== 'oauth'
      || String(exact.seller.accountId) !== String(seller.accountId)
      || !sameMercadoPagoPayment(payment, exact.payment)) {
      throw paymentMismatch('El vendedor del pago no corresponde a la sede de la reserva', 'MP_SELLER_VENUE_MISMATCH');
    }
    payment = exact.payment;
    seller = exact.seller;
    expectedCollectorId = exact.expectedCollectorId;
  }
  if (expectedCollectorId && String(payment.collector_id ?? '') !== String(expectedCollectorId)) {
    throw paymentMismatch('El collector_id del pago no coincide con el vendedor de la sede', 'MP_COLLECTOR_MISMATCH');
  }
  if (typeof payment.live_mode !== 'boolean' || payment.live_mode !== expectedLiveMode) {
    throw paymentMismatch('El modo del pago no coincide con el entorno', 'MP_MODE_MISMATCH');
  }
  return payment;
}

export async function procesarPagoMercadoPago(pgPool, paymentId, deps = {}) {
  const payment = await reconsultMercadoPagoPayment(pgPool, paymentId, deps);
  const pid = String(payment?.id ?? paymentId);
  const status = String(payment?.status || '').toLowerCase();

  if (status !== 'approved') {
    return {
      ok: true,
      processed: false,
      payment_id: pid,
      status,
      message: status ? `Pago en estado ${status} — sin confirmar reserva` : 'Estado de pago desconocido',
    };
  }

  const validated = await validateVerifiedPaymentForReserva(pgPool, payment);

  if (validated.already) {
    return {
      ok: true,
      processed: true,
      payment_id: pid,
      reserva_id: validated.reservaId,
      already: true,
      reserva: validated.reserva,
      confirmed: true,
    };
  }

  const { reserva, already } = await confirmReservaAfterVerifiedPayment(pgPool, {
    reservaId: validated.reservaId,
    montoPagado: validated.montoPagado,
    mpPaymentId: validated.mpPaymentId,
  });

  if (!already && deps.sendWhatsAppConfirmation && reserva) {
    const phone = reserva.whatsapp || reserva.telefono;
    if (phone) {
      let direccion = null;
      if (deps.supabase && reserva.sede) {
        try {
          const { data: sedeRow } = await deps.supabase
            .from('sedes')
            .select('direccion')
            .eq('nombre', reserva.sede)
            .maybeSingle();
          direccion = sedeRow?.direccion ?? null;
        } catch {
          /* noop */
        }
      }
      deps.sendWhatsAppConfirmation(phone, {
        sede: reserva.sede,
        fecha: reserva.fecha,
        hora: reserva.hora,
        cancha: reserva.cancha,
        direccion,
      }).catch((err) => console.warn('⚠️ WhatsApp confirmación MP:', err.message));
    }
  }

  console.log(`✓ MP pago ${pid} → reserva ${validated.reservaId} confirmada${already ? ' (ya estaba)' : ''}`);

  return {
    ok: true,
    processed: true,
    payment_id: pid,
    reserva_id: validated.reservaId,
    already,
    reserva,
    confirmed: true,
  };
}

function buildPagoExitosoReadResponse({ reserva, reservaId, payment, paymentStatus }) {
  const estado = normalizeEstado(reserva?.estado);
  const pagoEstado = normalizeEstado(reserva?.pago_estado);
  const confirmed = estado === 'confirmada' && pagoEstado === 'pagado';

  return mapPagoExitosoPollDto({
    reserva,
    reservaId,
    confirmed,
    paymentStatus: paymentStatus ?? (payment?.status ? String(payment.status) : null),
    message: confirmed
      ? 'Reserva confirmada por webhook de Mercado Pago'
      : 'Pago pendiente de confirmación — esperá unos segundos o revisá el estado de la reserva',
  });
}

/** GET/POST /api/pago-exitoso — solo lectura; no confirma reservas. */
export async function handlePagoExitosoReadOnly(req, res, pgPool, deps) {
  try {
    console.log('[PAGO-EXITOSO] query params:', safeQueryLog(req.query));

    if (!pgPool) {
      return jsonError(res, 503, 'DATABASE_URL no configurada — pgPool no disponible');
    }

    const paymentId = extractMercadoPagoPaymentId(req)
      ?? (req.query?.payment_id ? String(req.query.payment_id).trim() : null)
      ?? (req.query?.collection_id ? String(req.query.collection_id).trim() : null);

    let reservaId = parseReservaIdFromRequest(req);
    let payment = null;
    let paymentStatus = null;

    if (paymentId) {
      try {
        payment = await reconsultMercadoPagoPayment(pgPool, paymentId, {
          ...deps,
          reservaId: reservaId || null,
          mpUserId: req.query?.user_id ?? req.query?.userId ?? req.body?.user_id ?? deps.mpUserId ?? null,
        });
        paymentStatus = String(payment?.status || '').toLowerCase();
        if (!reservaId) {
          reservaId = parseReservaIdFromExternalReference(payment.external_reference);
        }
      } catch (fetchErr) {
        console.warn('[PAGO-EXITOSO] no se pudo leer pago MP:', fetchErr.message);
      }
    }

    if (!reservaId) {
      return res.status(400).json({
        ok: false,
        read_only: true,
        error: 'Falta reserva_id o payment_id con external_reference válido',
      });
    }

    const reserva = await fetchReservaForPaymentConfirmPg(pgPool, reservaId);
    if (!reserva) {
      return res.status(404).json({
        ok: false,
        read_only: true,
        error: `Reserva ${reservaId} no encontrada`,
      });
    }

    return res.status(200).json(buildPagoExitosoReadResponse({
      reserva,
      reservaId,
      payment,
      paymentId,
      paymentStatus,
    }));
  } catch (err) {
    console.error('[PAGO-EXITOSO] error:', err?.message);
    return jsonError(res, err.status || 500, err.message || 'Error al consultar estado de pago');
  }
}

async function handleMercadoPagoWebhook(req, res, pgPool, deps, replayKey = null) {
  let completed = false;
  try {
    if (!pgPool) {
      const err = new Error('pgPool no disponible');
      err.status = 503;
      err.code = 'MP_WEBHOOK_DB_UNAVAILABLE';
      logMercadoPagoWebhookError(err);
      const { status, body } = buildMercadoPagoWebhookClientError(err);
      return res.status(status).json(body);
    }

    const paymentId = extractMercadoPagoPaymentId(req)
      ?? (req.query?.payment_id ? String(req.query.payment_id).trim() : null)
      ?? (req.query?.collection_id ? String(req.query.collection_id).trim() : null);

    if (!paymentId) {
      const { status, body } = buildMercadoPagoWebhookClientError(null, { invalidPayload: true });
      return res.status(status).json(body);
    }

    // Payment notifications include the seller user_id (helper is a hint only):
    // https://www.mercadopago.com.ar/developers/en/docs/checkout-pro-preferences/payment-notifications
    // The payment API response remains authoritative for collector, amount and mode.
    const result = await procesarPagoMercadoPago(pgPool, paymentId, {
      ...deps,
      reservaId: parseReservaIdFromRequest(req),
      mpUserId: req.body?.user_id ?? req.query?.user_id ?? null,
    });
    if (replayKey) mpReplayCache.set(replayKey, { state: 'done', at: Date.now() });
    completed = true;
    return res.status(200).json(result);
  } catch (err) {
    logMercadoPagoWebhookError(err);
    const { status, body } = buildMercadoPagoWebhookClientError(err);
    return res.status(status).json(body);
  } finally {
    if (!completed && replayKey) mpReplayCache.delete(replayKey);
  }
}

export function mountMercadoPagoWebhookRoutes(app, deps) {
  const { pgPool, sendWhatsAppConfirmation, supabase, defaultMpToken, runtime, env } = deps;
  const handlerDeps = { sendWhatsAppConfirmation, supabase, defaultMpToken, runtime, env };

  /** Validación URL en panel MP — siempre JSON */
  app.get('/api/webhooks/mercadopago', (_req, res) => {
    res.status(200).json({ ok: true, service: 'mercadopago-webhook' });
  });

  /** Notificación IPN de Mercado Pago — único endpoint que confirma reservas */
  app.post('/api/webhooks/mercadopago', mercadoPagoWebhookRateLimit, (req, res) => {
    const verification = verifyMercadoPagoWebhookSignature(req);
    if (!verification.ok) return res.status(verification.status).json({ ok: false, error: 'Webhook no autorizado', code: verification.code });
    if (verification.replay) return res.status(200).json({ ok: true, idempotent: true });
    if (verification.inFlight) return res.status(202).json({ ok: true, processing: true });
    if (verification.replayKey) mpReplayCache.set(verification.replayKey, { state: 'processing', at: Date.now() });
    void handleMercadoPagoWebhook(req, res, pgPool, handlerDeps, verification.replayKey);
  });

  /**
   * Retorno del checkout — solo lectura (poll de confirmación vía webhook).
   * Query: payment_id, collection_id, external_reference, reserva_id
   */
  app.get('/api/pago-exitoso', (req, res) => {
    void handlePagoExitosoReadOnly(req, res, pgPool, handlerDeps);
  });

  app.post('/api/pago-exitoso', (req, res) => {
    void handlePagoExitosoReadOnly(req, res, pgPool, handlerDeps);
  });
}
