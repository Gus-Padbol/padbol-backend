// Endpoints de suscripcion a notificaciones web (PWA del CRM y jugador web).
// La clave publica VAPID se entrega al navegador; la privada nunca sale del servidor.
import {buildLeadNotification} from '../lib/webPushNotifications.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function webPushUnavailable(res) {
  return res.status(503).json({
    error: 'Las notificaciones web no estan disponibles.',
    code: 'WEB_PUSH_UNAVAILABLE',
  });
}

export function mountWebPushRoutes(app, { authUserFromBearer, webPush = null, publicKey = null, enabled = true }) {
  // Se monta siempre: sin servicio o sin clave la configuracion responde
  // enabled:false/publicKey:null en lugar de 404, y las mutaciones devuelven un
  // 503 controlado sin escribir nada. La clave privada nunca se expone.
  const available = Boolean(enabled && webPush);

  const authenticated = async (req, res) => {
    const user = await authUserFromBearer(req);
    if (!user?.id || !UUID.test(String(user.id))) {
      res.status(401).json({ error: 'No autorizado' });
      return null;
    }
    return user;
  };

  // Configuracion publica: el navegador necesita esta clave para suscribirse.
  const sendConfig = (req, res) => res.json({
    enabled: available && Boolean(publicKey),
    publicKey: available && publicKey ? publicKey : null,
  });
  app.get('/api/push/web/config', sendConfig);
  app.get('/api/crm/push/config', sendConfig);

  const subscribe = async (req, res) => {
    const user = await authenticated(req, res);
    if (!user) return;
    if (!available) return webPushUnavailable(res);
    try {
      const result = await webPush.subscribe({
        userId: user.id,
        subscription: req.body?.subscription,
        userAgent: req.headers?.['user-agent'] || null,
      });
      res.json({ ok: true, id: result.id });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message || 'SUSCRIPCION_INVALIDA', code: error.message });
    }
  };
  app.post('/api/push/web/subscribe', subscribe);
  app.post('/api/crm/push/subscribe', subscribe);

  const unsubscribe = async (req, res) => {
    const user = await authenticated(req, res);
    if (!user) return;
    if (!available) return webPushUnavailable(res);
    try {
      const result = await webPush.unsubscribe({ userId: user.id, endpoint: req.body?.endpoint });
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || 'No se pudo revocar la suscripcion.', code: error.code || 'WEB_PUSH_UNAVAILABLE' });
    }
  };
  app.post('/api/push/web/unsubscribe', unsubscribe);
  app.post('/api/crm/push/unsubscribe', unsubscribe);

  // Notificacion de prueba al propio dispositivo (solo CRM). No envia nada comercial.
  app.post('/api/crm/push/test', async (req, res) => {
    const user = await authenticated(req, res);
    if (!user) return;
    if (!available) return webPushUnavailable(res);
    const payload = buildLeadNotification({
      name: req.body?.name || 'Prueba de notificacion',
      country: req.body?.country || 'Argentina',
      origin: 'prueba del sistema',
      caseUrl: req.body?.url || '/admin/crm',
      kind: 'new',
    });
    const result = await webPush.notify({ userId: user.id, payload });
    res.json({ ok: result.sent > 0, ...result });
  });

  return { enabled: available };
}
