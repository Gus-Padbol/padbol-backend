// Notificaciones web push para la PWA del CRM.
// La clave privada VAPID se lee del entorno del servidor y nunca se persiste ni se registra.
import webpush from 'web-push';

const MAX_ENDPOINT = 2000;

// Solo se envía a servicios de push de navegador conocidos. Evita que una
// suscripción almacenada apunte a un HTTPS arbitrario o a loopback y que el
// envío genérico del panel admin acabe haciendo POST a un destino no autorizado.
const BROWSER_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.apple.com',            // Safari/WebKit: web.push.apple.com, *.push.apple.com
  'push.services.mozilla.com', // Firefox autopush
  'notify.windows.com',        // WNS
  'wns.windows.com',
];

export function isBrowserPushEndpoint(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > MAX_ENDPOINT || !/^https:\/\//.test(raw)) return false;
  let hostname = null;
  try { const url = new URL(raw); if (url.username || url.password || (url.port && url.port !== '443')) return false; hostname = url.hostname; } catch { return false; }
  const host = hostname.toLowerCase();
  return BROWSER_PUSH_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildLeadNotification({ name, country, origin, caseUrl, kind = 'new' } = {}) {
  const who = String(name || 'un interesado').trim();
  const where = String(country || '').trim();
  const from = String(origin || 'consulta').trim();
  const url = String(caseUrl || '/admin/crm');
  if (kind === 'reminder') {
    return {
      title: 'RECORDATORIO URGENTE — LEAD PENDIENTE',
      body: `Nicolás, tenés pendiente la atención de ${who}${where ? `, de ${where}` : ''}. La consulta ingresó hace 24 horas y todavía no tiene atención registrada.`,
      url, tag: `lead-24h:${url}`,
    };
  }
  if (kind === 'critical') {
    return {
      title: 'ALERTA CRÍTICA — LEAD SIN ATENDER',
      body: `La consulta de ${who}${where ? `, de ${where}` : ''} lleva 48 horas sin atención registrada. Es necesario contactar al interesado o documentar la gestión.`,
      url, tag: `lead-48h:${url}`,
    };
  }
  return {
    title: 'NUEVO LEAD — PADBOL',
    body: `Ingresó una nueva consulta de ${who}${where ? `, de ${where}` : ''}. Origen: ${from}. Acción: ATENDER CONSULTA.`,
    url, tag: `lead-new:${url}`,
  };
}

// Envia con VAPID. Se construye solo si ambas claves existen en el entorno.
export function createVapidSender({ publicKey, privateKey, subject = 'mailto:soporte@padbol.com' } = {}) {
  if (!publicKey || !privateKey) return null;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  return async ({ subscription, payload }) => {
    await webpush.sendNotification(
      { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      JSON.stringify(payload),
      { TTL: 900, urgency: 'high' },
    );
  };
}

export function createWebPushService({ pool, send = null, logger = console, now = () => new Date() } = {}) {
  if (!pool?.query) throw new Error('WEB_PUSH_POOL_REQUIRED');

  async function subscribe({ userId, subscription, userAgent = null } = {}) {
    const endpoint = String(subscription?.endpoint || '').trim();
    const p256dh = String(subscription?.keys?.p256dh || '').trim();
    const auth = String(subscription?.keys?.auth || '').trim();
    if (!userId) throw Object.assign(new Error('USER_REQUIRED'), { status: 400 });
    if (!endpoint || endpoint.length > MAX_ENDPOINT || !/^https:\/\//.test(endpoint)) throw Object.assign(new Error('INVALID_ENDPOINT'), { status: 400 });
    if (!p256dh || !auth) throw Object.assign(new Error('INVALID_KEYS'), { status: 400 });
    const { rows } = await pool.query(
      `insert into public.push_web_subscriptions (user_id, endpoint, p256dh, auth, user_agent, last_seen_at)
       values ($1,$2,$3,$4,$5,$6)
       on conflict (endpoint) do update set user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth,
         user_agent=excluded.user_agent, last_seen_at=excluded.last_seen_at, revoked_at=null, failure_count=0
       returning id`,
      [userId, endpoint, p256dh, auth, userAgent ? String(userAgent).slice(0, 400) : null, now().toISOString()],
    );
    return { id: rows[0].id };
  }

  async function unsubscribe({ userId, endpoint } = {}) {
    const { rowCount } = await pool.query(
      'update public.push_web_subscriptions set revoked_at=now() where user_id=$1 and endpoint=$2 and revoked_at is null',
      [userId, String(endpoint || '')],
    );
    return { revoked: rowCount };
  }

  async function notify({ userId, payload } = {}) {
    if (typeof send !== 'function') return { sent: 0, skipped: 'NO_TRANSPORT' };
    const { rows } = await pool.query(
      'select id, endpoint, p256dh, auth from public.push_web_subscriptions where user_id=$1 and revoked_at is null',
      [userId],
    );
    let sent = 0;
    for (const row of rows) {
      try {
        await send({ subscription: row, payload });
        sent += 1;
      } catch (error) {
        const gone = [404, 410].includes(Number(error?.statusCode));
        await pool.query(
          gone
            ? 'update public.push_web_subscriptions set revoked_at=now() where id=$1'
            : 'update public.push_web_subscriptions set failure_count=failure_count+1 where id=$1',
          [row.id],
        );
        logger.warn?.('push web fallido', row.id, error?.message || error);
      }
    }
    return { sent, total: rows.length };
  }

  // Resuelve suscripciones web elegibles para un conjunto de usuarios. Lee
  // push_web_subscriptions + push_notification_preferences con la misma semántica
  // que el canal móvil: marketing exige opt-in explícito; transactional respeta
  // un false explícito. Un error de lectura se propaga (fail closed). Las filas
  // devueltas contienen endpoint/p256dh/auth y son solo para uso interno: nunca
  // deben serializarse en respuestas ni registrarse en logs.
  async function fetchEligible({ userIds = [], category = 'transactional' } = {}) {
    const ids = [...new Set((userIds || []).map((id) => String(id || '').trim()).filter((id) => USER_ID.test(id)))];
    if (!ids.length) return [];
    const cleanCategory = String(category || '').trim().toLowerCase();
    const preferencePredicate = cleanCategory === 'marketing'
      ? 'prefs.marketing_enabled = true'
      : 'prefs.transactional_enabled is not false';
    const { rows } = await pool.query(
      `select s.id, s.user_id, s.endpoint, s.p256dh, s.auth
         from public.push_web_subscriptions s
         left join public.push_notification_preferences prefs on prefs.user_id = s.user_id
        where s.user_id = any($1::uuid[]) and s.revoked_at is null
          and ${preferencePredicate}`,
      [ids],
    );
    return (rows || [])
      .filter((row) => isBrowserPushEndpoint(row.endpoint))
      .map((row) => ({ id: row.id, userId: row.user_id, endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth }));
  }

  // Envía a filas ya filtradas por fetchEligible. No re-consulta ni re-aplica
  // opt-in. 404/410 revocan la suscripción igual que el CRM; el resto solo
  // incrementa failure_count. Nunca se registra endpoint/keys, solo id y status.
  async function sendEligible({ rows = [], payload } = {}) {
    const targets = Array.isArray(rows) ? rows : [];
    if (typeof send !== 'function') return { sent: targets.length, accepted: 0, failed: targets.length, skipped: 'NO_TRANSPORT' };
    let accepted = 0;
    let failed = 0;
    for (const row of targets) {
      try {
        await send({
          subscription: { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth },
          payload,
        });
        accepted += 1;
      } catch (error) {
        failed += 1;
        const gone = [404, 410].includes(Number(error?.statusCode));
        await pool.query(
          gone
            ? 'update public.push_web_subscriptions set revoked_at=now() where id=$1'
            : 'update public.push_web_subscriptions set failure_count=failure_count+1 where id=$1',
          [row.id],
        );
        logger.warn?.('[web push] entrega fallida', { id: row.id, statusCode: Number(error?.statusCode) || null });
      }
    }
    return { sent: targets.length, accepted, failed };
  }

  return { subscribe, unsubscribe, notify, fetchEligible, sendEligible };
}
