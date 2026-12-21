import { createWebPushService, createVapidSender } from './webPushNotifications.js';
import { crmNotificationsWithoutTransport } from './crmLeadNotificationRuntime.js';

/**
 * Creates the web-push transport only outside the QA read/fixture-only runtime.
 * Production behavior remains unchanged; QA with all delivery flags false
 * returns null before creating VAPID or web-push transport services.
 */
export function crmWebPushServiceForRuntime({
  runtime = null,
  vapidPublic = '',
  vapidPrivate = '',
  subject = 'mailto:soporte@padbol.com',
  pgPool = null,
  createService = createWebPushService,
  createSender = createVapidSender,
} = {}) {
  if (crmNotificationsWithoutTransport(runtime)) return null;
  if (!vapidPublic || !vapidPrivate || !pgPool) return null;
  return createService({
    pool: pgPool,
    send: createSender({ publicKey: vapidPublic, privateKey: vapidPrivate, subject }),
  });
}
