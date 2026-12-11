import { registerCourtVoiceRoutes } from '../routes/courtVoice.js';
import { registerCourtVoicePairingRoutes } from '../routes/courtVoicePairing.js';
import { createCourtVoiceAuthorization } from './courtVoiceAuthorization.js';
import { createCourtVoicePairingService, createCourtVoicePairingRepository } from './courtVoicePairing.js';
import { createCourtVoiceControlService, createCourtVoiceRepository } from './courtVoicePersistence.js';

/** Servidor HTTP de voz/pairing. No monta nada hasta register(app). */
const fail = (res, status, message) => res.status(status).json({ error: message });
const bearer = (req) => {
  const raw = req?.headers?.authorization;
  if (typeof raw !== 'string') return '';
  const match = /^Bearer\s+(\S{16,4096})$/.exec(raw);
  return match ? match[1] : '';
};
const ids = (req) => {
  const sedeId = Number(req?.params?.sedeId);
  const cancha = Number(req?.params?.cancha);
  return Number.isSafeInteger(sedeId) && sedeId > 0 && Number.isSafeInteger(cancha) && cancha > 0 ? { sedeId, cancha } : null;
};
const accion = (req) => {
  const path = String(req?.path || req?.originalUrl || '');
  if (path.includes('/speaker')) return 'speaker';
  if (req?.method === 'GET') return 'read';
  if (req?.method === 'PUT') return 'configure';
  return null;
};
const adminPrincipal = (user) => ({ id: String(user.id), email: String(user.email || ''), role: 'admin_club' });

function requiredFunctions(value, names, label) {
  for (const name of names) if (typeof value?.[name] !== 'function') throw new TypeError(`${label}.${name} requerido`);
}
function validarRepos(voiceRepository, pairingRepository) {
  requiredFunctions(voiceRepository, ['getConfig','saveConfig','acquire','renew','release'], 'voiceRepository');
  requiredFunctions(pairingRepository, ['issue','consume','session','revoke'], 'pairingRepository');
}

/**
 * @returns {object} host con register(app), authenticate y authenticateAdmin.
 * authorizeAdmin(principal,{sedeId,cancha,action}) debe verificar la sede/cancha EXACTA.
 * courtExists({sedeId,cancha}) verifica que la cancha exista.
 * rateLimit({action,...}) es obligatorio; exchange usa clientId=req.ip.
 */
export function createCourtVoiceHost({
  authUserFromBearer,
  authorizeAdmin,
  courtExists,
  rateLimit,
  voiceRepository,
  pairingRepository,
  pool,
  sessionSeconds = 3600,
  now = () => new Date(),
} = {}) {
  if (typeof authUserFromBearer !== 'function' || typeof authorizeAdmin !== 'function' ||
      typeof courtExists !== 'function' || typeof rateLimit !== 'function' || typeof now !== 'function') {
    throw new TypeError('authUserFromBearer, authorizeAdmin, courtExists, rateLimit y now son obligatorios');
  }
  const voiceRepo = voiceRepository || (pool ? createCourtVoiceRepository(pool) : null);
  const pairingRepo = pairingRepository || (pool ? createCourtVoicePairingRepository(pool) : null);
  if (!voiceRepo || !pairingRepo) throw new TypeError('voiceRepository/pairingRepository o pool son obligatorios');
  validarRepos(voiceRepo, pairingRepo);

  const pairingService = createCourtVoicePairingService({
    repository: pairingRepo,
    rateLimit,
    sessionSeconds,
    authorize: async (principal, scope) => {
      if (!principal || principal.role !== 'admin_club') return false;
      return await authorizeAdmin(principal, { ...scope, action: 'pair' }) === true;
    },
  });
  const controlService = createCourtVoiceControlService({
    repository: voiceRepo,
    authorize: createCourtVoiceAuthorization({ authorizeAdmin }),
  });

  async function scopeOVacio(req, res) {
    const scope = ids(req);
    if (!scope) { fail(res, 400, 'Cancha inválida'); return null; }
    try {
      if (!await courtExists(scope)) { fail(res, 403, 'Sin permiso para esta cancha'); return null; }
    } catch { fail(res, 503, 'Voz no disponible'); return null; }
    return scope;
  }

  async function admin(req, res, next, action) {
    const token = bearer(req);
    if (!token) return fail(res, 401, 'Autenticación requerida');
    const scope = await scopeOVacio(req, res);
    if (!scope) return undefined;
    let user;
    try { user = await authUserFromBearer(req); } catch { user = null; }
    if (!user?.id) return fail(res, 401, 'Autenticación requerida');
    const principal = adminPrincipal(user);
    try {
      if (await authorizeAdmin(principal, { ...scope, action }) !== true) return fail(res, 403, 'Sin permiso para esta cancha');
    } catch { return fail(res, 503, 'Voz no disponible'); }
    req.user = principal;
    return next();
  }

  async function authenticate(req, res, next) {
    const token = bearer(req);
    if (!token) return fail(res, 401, 'Autenticación requerida');
    const scope = await scopeOVacio(req, res);
    if (!scope) return undefined;
    const action = accion(req);
    if (!action) return fail(res, 403, 'Operación no permitida');

    let user;
    try { user = await authUserFromBearer(req); } catch { user = null; }
    if (user?.id) {
      // El panel nunca es speaker, ni siquiera si un admin tiene lease.
      if (action === 'speaker') return fail(res, 403, 'El panel no puede tomar el speaker');
      const principal = adminPrincipal(user);
      try {
        if (await authorizeAdmin(principal, { ...scope, action }) !== true) return fail(res, 403, 'Sin permiso para esta cancha');
      } catch { return fail(res, 503, 'Voz no disponible'); }
      req.user = principal;
      return next();
    }

    // La TV sólo puede read/speaker; config/pair quedan fuera antes de autenticar.
    if (!['read', 'speaker'].includes(action)) return fail(res, 403, 'La TV no puede configurar ni vincular');
    let tv;
    try { tv = await pairingService.authenticate(token); } catch { return fail(res, 401, 'Vincular TV para habilitar audio'); }
    if (!tv || tv.role !== 'tv_speaker' || !tv.sessionExpiresAt ||
        !Number.isFinite(new Date(tv.sessionExpiresAt).getTime()) || new Date(tv.sessionExpiresAt).getTime() <= now().getTime()) {
      return fail(res, 401, 'Vincular TV para habilitar audio');
    }
    if (Number(tv.sedeId) !== scope.sedeId || Number(tv.cancha) !== scope.cancha) return fail(res, 403, 'Sin permiso para esta cancha');
    req.user = tv;
    return next();
  }

  function authenticateAdmin(req, res, next) {
    return admin(req, res, next, 'pair');
  }

  function register(app) {
    if (!app || typeof app.get !== 'function' || typeof app.post !== 'function' ||
        typeof app.put !== 'function' || typeof app.patch !== 'function' || typeof app.delete !== 'function') {
      throw new TypeError('app Express requerido');
    }
    registerCourtVoiceRoutes({ app, authenticate, service: controlService });
    registerCourtVoicePairingRoutes({
      app,
      authenticateAdmin,
      service: pairingService,
      // Identidad del cliente exclusivamente del socket/IP del servidor.
      trustedClientId: (req) => String(req?.ip || '').trim(),
    });
    return { voiceRoutes: 5, pairingRoutes: 3 };
  }

  return { register, authenticate, authenticateAdmin, controlService, pairingService };
}

/** Azúcar de montaje: crea el host y registra las 8 rutas en una llamada. */
export function registerCourtVoiceHost({ app, ...options } = {}) {
  return createCourtVoiceHost(options).register(app);
}
