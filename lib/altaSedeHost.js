import { crearServicioAltaSede } from './altaSedeProvisoria.js';

/** Explicit host bindings; no server imports, credentials, SQL or route mounting.
 * resolveRole receives only the verified auth identity and MUST throw on lookup
 * failure. A null row means a verified player without an administrative role.
 * strictSuperAdminRole has the existing (supabaseAdmin, userId) signature.
 */
export function createAltaSedeHost({ repository, authUserFromBearer, resolveRole,
  strictSuperAdminRole, supabaseAdmin } = {}) {
  if (![authUserFromBearer, resolveRole, strictSuperAdminRole].every(fn => typeof fn === 'function') ||
      !supabaseAdmin || typeof supabaseAdmin !== 'object' ||
      typeof repository?.transaction !== 'function' || typeof repository?.now !== 'function') {
    throw new TypeError('Explicit verified alta authentication and strict role bindings required');
  }
  // Request/body fields or a copied principal cannot manufacture these grants.
  const grants = new WeakMap();
  const deny = (res, status) => res.status(status).json({ ok: false,
    error: status === 401 ? 'Autenticación requerida' : status === 403 ? 'Sin permiso' : 'Alta no disponible' });
  const validId = id => typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= 200 && !/[\x00-\x1f]/.test(id);

  async function authenticate(req, res, next) {
    res.set('Cache-Control', 'no-store');
    // Never reuse a principal supplied by an earlier/request-controlled path.
    delete req.user;
    try {
      const user = await authUserFromBearer(req);
      if (!validId(user?.id) || typeof user.email !== 'string' || !user.email.trim()) return deny(res, 401);
      const identity = Object.freeze({ id: user.id, email: user.email.trim().toLowerCase() });
      const row = await resolveRole(identity);
      if (row != null && (typeof row !== 'object' || Array.isArray(row))) throw new TypeError('Invalid trusted role row');
      const principal = Object.freeze({ ...identity, role: typeof row?.role === 'string' ? row.role : null });
      grants.set(principal, { id: identity.id, strict: false });
      req.user = principal;
    } catch {
      delete req.user;
      return deny(res, 503);
    }
    return next();
  }

  async function requireSuperAdmin(req, res, next) {
    res.set('Cache-Control', 'no-store');
    const grant = req.user && grants.get(req.user);
    if (!grant) return deny(res, 401);
    // Recheck for every administrative request, before service opens its tx.
    grant.strict = false;
    try {
      if (await strictSuperAdminRole(supabaseAdmin, grant.id) !== true) return deny(res, 403);
      grant.strict = true;
    } catch {
      return deny(res, 503);
    }
    return next();
  }

  function authorize({ principal, action, alta } = {}) {
    const grant = principal && typeof principal === 'object' && grants.get(principal);
    if (!grant || principal.id !== grant.id) return false;
    if (action === 'create') return alta == null;
    if (action === 'getOwn') return alta?.principal_user_id === grant.id;
    if (action === 'approve' || action === 'revoke' || action === 'review') return grant.strict === true;
    return false;
  }

  const service = crearServicioAltaSede({ repository, authorize });
  return Object.freeze({ authenticate, requireSuperAdmin, authorize, service });
}
