import { requireAdminUser, requireSuperAdminUser } from '../lib/authAccess.js';
import { hasCompleteTerritorialScope, filterSedesByTerritorialScope } from '../lib/adminTerritorialScope.js';
import {
  parseSection, parsePageParams, validateVenueCatalog, mapSedePublic,
  listTorneos, listJugadores, mapTorneoPublic,
} from '../lib/representanteListsService.js';

import { redactSedePaymentValues } from '../utils/sedePublicSelect.js';

export function sanitizeAdminSede(row) {
  if (!row || typeof row !== 'object') return null;
  return redactSedePaymentValues(row);
}

export function mapAdminRoleRow(row, sedesById = new Map()) {
  const sedeIdRaw = row?.sede_id;
  const sedeId = sedeIdRaw != null && sedeIdRaw !== '' && Number.isFinite(Number(sedeIdRaw))
    ? Number(sedeIdRaw)
    : null;
  const role = String(row?.role || row?.rol || '').trim().toLowerCase();
  let alcance = String(row?.alcance || '').trim().toLowerCase();
  if (!alcance) {
    if (role === 'super_admin') alcance = 'global';
    else if (role === 'admin_club') alcance = 'sede';
    else if (role === 'admin_nacional') alcance = 'pais';
    else if (role === 'editor_contenido') alcance = 'contenido';
  }
  return {
    user_id: row?.user_id || null,
    email: String(row?.email || '').trim().toLowerCase(),
    nombre: row?.nombre || null,
    role,
    rol: role,
    alcance: alcance || null,
    sede_id: sedeId,
    organizacion_id: row?.organizacion_id || null,
    sede_nombre: sedeId != null ? sedesById.get(sedeId) || null : null,
    pais: row?.pais || null,
    provincia: row?.provincia || null,
    ciudad: row?.ciudad || null,
  };
}

async function safeCount(queryFactory) {
  try {
    const result = await queryFactory();
    if (result?.error) return 0;
    if (Number.isFinite(Number(result?.count))) return Number(result.count);
    return Array.isArray(result?.data) ? result.data.length : 0;
  } catch {
    return 0;
  }
}

export function mountAdminCoreRoutes(app, {
  supabaseAdmin,
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails = [],
  resolveTerritorialScope = null,
  sedesPermitidasPorScope = null,
}) {
  const adminDeps = {
    getAuthenticatedUser,
    fetchUserRoleRowForAuthUser,
    legacySuperAdminEmails,
  };

  app.get('/api/sedes/todas', async (req, res) => {
    try {
      const auth = await requireSuperAdminUser(req, res, adminDeps);
      if (!auth) return;
      const { data, error } = await supabaseAdmin.from('sedes').select('*').order('nombre');
      if (error) throw error;
      return res.json((data || []).map(sanitizeAdminSede).filter(Boolean));
    } catch (error) {
      console.error('❌ GET /api/sedes/todas:', error.message);
      return res.status(500).json({ error: 'No se pudieron cargar las sedes' });
    }
  });

  app.get('/api/admin/sedes-alcance', async (req, res) => {
    try {
      if (resolveTerritorialScope && sedesPermitidasPorScope) {
        const scope = await resolveTerritorialScope(req);
        if (!scope) return res.status(401).json({ error: 'No autorizado' });
        if (!['super_admin', 'admin_nacional', 'admin_cadena', 'admin_club', 'empleado'].includes(scope.rol)) {
          return res.status(403).json({ error: 'No autorizado' });
        }
        const allowed = await sedesPermitidasPorScope(scope);
        return res.json({ rol: scope.rol, alcance: scope.alcance, sede_id: scope.sedeId,
          organizacion_id: scope.organizacionId, pais: scope.pais, provincia: scope.provincia,
          ciudad: scope.ciudad, sedes: (allowed.sedes || []).map(sanitizeAdminSede).filter(Boolean) });
      }
      const auth = await requireAdminUser(req, res, adminDeps);
      if (!auth) return;
      let query = supabaseAdmin.from('sedes').select('*').order('nombre');
      if (auth.role.rol === 'admin_club') query = query.eq('id', auth.role.sede_id);
      const { data, error } = await query;
      if (error) throw error;
      return res.json({
        rol: auth.role.rol,
        alcance: auth.role.rol === 'super_admin' ? 'global' : 'sede',
        sede_id: auth.role.sede_id,
        sedes: (data || []).map(sanitizeAdminSede).filter(Boolean),
      });
    } catch (error) {
      console.error('❌ GET /api/admin/sedes-alcance:', error.message);
      return res.status(500).json({ error: 'No se pudo resolver el alcance de sedes' });
    }
  });

   // Read-only Representante (admin_nacional) territorial lists. One section per
   // request so frontend loading/errors/pagination stay independent. Scope is
   // always fresh server authority; never a client country/scope override.
   app.get('/api/admin/representante/listas', async (req, res) => {
     try {
       if (!resolveTerritorialScope || !sedesPermitidasPorScope) return res.status(501).json({ error: 'No disponible' });
       const section = parseSection(req.query?.section);
       const { limit, offset } = parsePageParams(req.query || {});

       const scope = await resolveTerritorialScope(req);
       if (!scope) return res.status(401).json({ error: 'No autorizado' });
       if (scope.rol !== 'admin_nacional') return res.status(403).json({ error: 'No autorizado' });
       if (scope.superA) return res.status(403).json({ error: 'No autorizado' });
       const alcance = scope.alcance;
       if (alcance === 'global' || !['pais', 'provincia', 'ciudad'].includes(alcance) || !hasCompleteTerritorialScope(scope)) {
         return res.status(403).json({ error: 'Alcance territorial incompleto o no admitido' });
       }

       const allowed = await sedesPermitidasPorScope(scope);
       if (allowed?.mode !== alcance) {
         return res.status(502).json({ error: 'Alcance de sedes no admitido' });
       }
       const rawSedes = allowed?.sedes;
       if (!Array.isArray(rawSedes) || filterSedesByTerritorialScope(scope,rawSedes).length !== rawSedes.length) return res.status(502).json({ error: 'Catálogo territorial inválido' });
       const ids = validateVenueCatalog(rawSedes);

       const base = { alcance, pais: scope.pais, provincia: scope.provincia, ciudad: scope.ciudad };
       const sorted = [...rawSedes].sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'));

       if (section === 'sedes') {
         return res.json({ ...base, section, status: 'ready', rows: sorted.slice(offset, offset + limit).map(mapSedePublic), total: sorted.length, offset, limit });
       }
       if (section === 'altas') {
         const altas = sorted.filter((sede) => ['provisoria', 'habilitada', 'revocada'].includes(String(sede.alta_estado || '')));
         return res.json({ ...base, section, status: 'ready', rows: altas.slice(offset, offset + limit).map(mapSedePublic), total: altas.length, offset, limit });
       }
       if (ids.length && !pgPool) return res.status(503).json({ error: 'Base de datos no disponible' });
       if (section === 'torneos') {
         const venuesById = new Map(sorted.map((sede) => [Number(sede.id), sede]));
         const result = await listTorneos(pgPool, { ids, limit, offset });
         return res.json({ ...base, section, status: 'ready', rows: result.rows.map((row) => mapTorneoPublic(row, venuesById)), total: result.total, offset, limit });
       }
       if (section === 'jugadores') {
         const result = await listJugadores(pgPool, { ids, limit, offset });
         return res.json({ ...base, section, status: 'ready', rows: result.rows, total: result.total, offset, limit });
       }
       return res.status(400).json({ error: 'Sección no admitida' });
     } catch (error) {
       const status = error?.status || 500;
       console.error('GET /api/admin/representante/listas:', error.message);
       return res.status([400,502].includes(status) ? status : 503).json({ error: status === 400 ? (error.message || 'Parámetros inválidos') : 'No se pudieron cargar las listas' });
     }
   });

  app.get('/api/admin/roles', async (req, res) => {
    try {
      const auth = await requireSuperAdminUser(req, res, adminDeps);
      if (!auth) return;
      const [{ data: roles, error: rolesError }, { data: sedes, error: sedesError }] = await Promise.all([
        supabaseAdmin.from('user_roles').select('*').order('email'),
        supabaseAdmin.from('sedes').select('id, nombre'),
      ]);
      if (rolesError) throw rolesError;
      if (sedesError) throw sedesError;
      const sedesById = new Map((sedes || []).map((row) => [Number(row.id), row.nombre]));
      return res.json((roles || []).map((row) => mapAdminRoleRow(row, sedesById)));
    } catch (error) {
      console.error('❌ GET /api/admin/roles:', error.message);
      return res.status(500).json({ error: 'No se pudieron cargar los roles administrativos' });
    }
  });

  app.get('/api/admin/alertas-campanita', async (req, res) => {
    try {
      const auth = await requireAdminUser(req, res, adminDeps);
      if (!auth) return;
      const sedeId = auth.role.rol === 'admin_club' ? auth.role.sede_id : null;
      const withSedeScope = (query) => (sedeId != null ? query.eq('sede_id', sedeId) : query);
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      const [
        instructoresPendientes,
        sedesPendientes,
        pagosFallidos,
        cancelaciones24h,
        validacionesPendientes,
        conversacionesPendientes,
        canjesPendientes,
      ] = await Promise.all([
        safeCount(() => withSedeScope(
          supabaseAdmin.from('profesores').select('id', { count: 'exact', head: true }).eq('estado', 'pendiente'),
        )),
        auth.role.rol === 'super_admin'
          ? safeCount(() => supabaseAdmin.from('sedes_pendientes').select('id', { count: 'exact', head: true }).eq('estado', 'pendiente'))
          : 0,
        safeCount(() => withSedeScope(
          supabaseAdmin.from('reservas').select('id', { count: 'exact', head: true }).eq('pago_estado', 'fallido'),
        )),
        safeCount(() => withSedeScope(
          supabaseAdmin
            .from('reservas')
            .select('id', { count: 'exact', head: true })
            .eq('estado', 'cancelada')
            .gte('updated_at', since),
        )),
        safeCount(() => supabaseAdmin
          .from('perfiles')
          .select('id', { count: 'exact', head: true })
          .eq('pendiente_validacion', true)),
        safeCount(() => supabaseAdmin
          .from('crm_conversations')
          .select('id', { count: 'exact', head: true })
          .in('status', ['new', 'open', 'pending'])),
        safeCount(() => withSedeScope(
          supabaseAdmin
            .from('padcoins_canjes')
            .select('id', { count: 'exact', head: true })
            .eq('estado', 'pendiente'),
        )),
      ]);

      return res.json({
        rol: auth.role.rol,
        sede_id: sedeId,
        instructores_pendientes: instructoresPendientes,
        sedes_pendientes: sedesPendientes,
        pagos_fallidos: pagosFallidos,
        cancelaciones_24h: cancelaciones24h,
        validaciones_pendientes: validacionesPendientes,
        conversaciones_pendientes: conversacionesPendientes,
        canjes_pendientes: canjesPendientes,
        total_pendientes: instructoresPendientes + sedesPendientes + pagosFallidos
          + validacionesPendientes + conversacionesPendientes + canjesPendientes,
        updated_at: new Date().toISOString(),
      });
    } catch (error) {
      console.error('❌ GET /api/admin/alertas-campanita:', error.message);
      return res.status(500).json({ error: 'No se pudieron cargar las alertas administrativas' });
    }
  });
}
