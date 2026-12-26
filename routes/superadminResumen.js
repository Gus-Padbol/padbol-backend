import { requireSuperAdminUser } from '../lib/authAccess.js';

const PAGE_SIZE = 500;
const MAX_ROWS = 50000;
const PERIODS = new Set(['hoy', 'semana', 'mes', 'anio', 'rango']);
const RESERVATION_SELECT = 'fecha,hora,estado,precio,moneda,sede,sede_id,cancha,deporte';
const SEDE_SELECT = 'id,nombre,pais,moneda,licencia_activa,numero_licencia,es_prueba,estado,alta_estado,provisoria_hasta';
const TORNEO_SELECT = 'id,sede_id,estado,es_prueba';
const CANCHA_SELECT = 'id,sede_id,estado';

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function isoParts(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { y, m, d };
}

function addDaysISO(iso, delta) {
  const parts = isoParts(iso);
  if (!parts) return '';
  const date = new Date(Date.UTC(parts.y, parts.m - 1, parts.d));
  date.setUTCDate(date.getUTCDate() + Number(delta || 0));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function argentinaTodayISO(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function resolvePeriod(periodo, fechaDesde, fechaHasta, anclaISO, now = new Date()) {
  if (!PERIODS.has(periodo)) throw fail(400, 'PERIOD_INVALID', 'Período inválido.');
  if (periodo === 'rango') {
    if (!isoParts(fechaDesde) || !isoParts(fechaHasta) || fechaDesde > fechaHasta) {
      throw fail(400, 'RANGE_INVALID', 'Rango de fechas inválido.');
    }
    return { startISO: fechaDesde, endISO: fechaHasta, anclaISO: null };
  }
  const ancla = anclaISO || argentinaTodayISO(now);
  if (!isoParts(ancla)) throw fail(400, 'ANCHOR_INVALID', 'Día ancla inválido.');
  if (periodo === 'hoy') return { startISO: ancla, endISO: ancla, anclaISO: ancla };
  if (periodo === 'semana') {
    const parts = isoParts(ancla);
    const day = new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
    const startISO = addDaysISO(ancla, -(day === 0 ? 6 : day - 1));
    return { startISO, endISO: addDaysISO(startISO, 6), anclaISO: ancla };
  }
  if (periodo === 'mes') {
    const parts = isoParts(ancla);
    const startISO = `${parts.y}-${String(parts.m).padStart(2, '0')}-01`;
    const next = parts.m === 12 ? `${parts.y + 1}-01-01` : `${parts.y}-${String(parts.m + 1).padStart(2, '0')}-01`;
    return { startISO, endISO: addDaysISO(next, -1), anclaISO: ancla };
  }
  const parts = isoParts(ancla);
  return { startISO: `${parts.y}-01-01`, endISO: `${parts.y}-12-31`, anclaISO: ancla };
}

function humanDateISO(iso) {
  const parts = String(iso || '').split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : String(iso || '—');
}

function monthYearLabelISO(iso) {
  const [year, month] = String(iso || '').split('-').map(Number);
  if (!year || !month) return String(iso || '—');
  try {
    const raw = new Intl.DateTimeFormat('es-AR', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
    return `${raw.charAt(0).toUpperCase()}${raw.slice(1)} ${year}`;
  } catch {
    return `${String(month).padStart(2, '0')}/${year}`;
  }
}

function periodLabel(periodo, bounds, fechaDesde, fechaHasta) {
  if (!bounds) return periodo === 'rango' ? `Rango: ${fechaDesde || '—'} → ${fechaHasta || '—'}` : periodo;
  if (periodo === 'hoy') return `Hoy · ${humanDateISO(bounds.startISO)}`;
  if (periodo === 'semana') return `Semana del ${humanDateISO(bounds.startISO)} al ${humanDateISO(bounds.endISO)}`;
  if (periodo === 'mes') return monthYearLabelISO(bounds.startISO);
  if (periodo === 'anio') return `Año ${bounds.startISO.slice(0, 4)}`;
  return `Del ${humanDateISO(bounds.startISO)} al ${humanDateISO(bounds.endISO)}`;
}

async function readAllRows({ supabaseAdmin, table, select, order = 'id', filter = null }) {
  const rows = [];
  let from = 0;
  while (true) {
    let query = supabaseAdmin.from(table).select(select).order(order, { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (filter) query = filter(query);
    const { data, error } = await query;
    if (error) throw fail(503, 'READ_FAILED', `No se pudo leer ${table}.`);
    if (!Array.isArray(data)) throw fail(503, 'READ_SHAPE_INVALID', `Respuesta inválida al leer ${table}.`);
    rows.push(...data);
    if (rows.length > MAX_ROWS) throw fail(503, 'READ_TOO_LARGE', `La lectura de ${table} supera el máximo seguro.`);
    if (data.length < PAGE_SIZE) break;
    from += data.length;
  }
  return rows;
}

async function countExact({ supabaseAdmin, table, filter = null }) {
  let query = supabaseAdmin.from(table).select('id', { count: 'exact', head: true });
  if (filter) query = filter(query);
  const { count, error } = await query;
  if (error || !Number.isSafeInteger(count) || count < 0) throw fail(503, 'COUNT_FAILED', `No se pudo contar ${table}.`);
  return count;
}

function normalizeSede(row) {
  return {
    id: row?.id,
    nombre: row?.nombre ?? null,
    pais: row?.pais ?? null,
    moneda: row?.moneda ?? null,
    licencia_activa: row?.licencia_activa ?? null,
    numero_licencia: row?.numero_licencia ?? null,
    es_prueba: row?.es_prueba ?? null,
    estado: row?.estado ?? null,
    alta_estado: row?.alta_estado ?? null,
    provisoria_hasta: row?.provisoria_hasta ?? null,
  };
}

function normalizeReservation(row) {
  return {
    fecha: row?.fecha ?? null,
    hora: row?.hora ?? null,
    estado: row?.estado ?? null,
    precio: row?.precio ?? null,
    moneda: row?.moneda ?? null,
    sede: row?.sede ?? null,
    sede_id: row?.sede_id ?? null,
    cancha: row?.cancha ?? null,
    deporte: row?.deporte ?? null,
  };
}

function courtActive(raw) {
  const value = String(raw || '').trim().toLowerCase();
  return !['inactiva', 'inactive', 'false'].includes(value);
}

function monthStartISO(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/**
 * Contrato de lectura completo para el Resumen757.
 * Devuelve sólo los campos de negocio necesarios y falla entero si una lectura
 * no se puede completar; nunca convierte una lectura parcial o limitada en total.
 */
export async function readSuperadminResumen757Data({ supabaseAdmin, query = {}, now = new Date() }) {
  const periodo = String(query.periodo || 'hoy').trim();
  const fechaDesde = String(query.desde || '').trim();
  const fechaHasta = String(query.hasta || '').trim();
  const bounds = resolvePeriod(periodo, fechaDesde, fechaHasta, String(query.ancla || '').trim(), now);
  const todayISO = argentinaTodayISO(now);
  const sourceFlags = {
    reservas: { status: 'complete', complete: true }, sedes: { status: 'complete', complete: true },
    torneos: { status: 'complete', complete: true }, analytics: { status: 'complete', complete: true },
    pendientes: { status: 'complete', complete: true }, sedesPendientes: { status: 'complete', complete: true },
    solicitudesLicencia: { status: 'complete', complete: true }, canchas: { status: 'complete', complete: true },
  };
  const [sedesRaw, reservasRaw, torneosRaw, canchasRaw, pendientesRaw, sedesPendientesRaw, solicitudesRaw, playersTotal, playersNew] = await Promise.all([
    readAllRows({ supabaseAdmin, table: 'sedes', select: SEDE_SELECT }),
    readAllRows({ supabaseAdmin, table: 'reservas', select: RESERVATION_SELECT }),
    readAllRows({ supabaseAdmin, table: 'torneos', select: TORNEO_SELECT }),
    readAllRows({ supabaseAdmin, table: 'canchas', select: CANCHA_SELECT }),
    readAllRows({
      supabaseAdmin, table: 'jugadores_perfil', select: 'pais',
      filter: (q) => q.eq('pendiente_validacion', true),
    }),
    readAllRows({
      supabaseAdmin, table: 'sedes_pendientes', select: 'pais',
      filter: (q) => q.eq('estado', 'pendiente'),
    }),
    readAllRows({
      supabaseAdmin, table: 'solicitudes_licencia', select: 'pais',
      filter: (q) => q.eq('estado', 'pendiente'),
    }),
    countExact({ supabaseAdmin, table: 'jugadores_perfil' }),
    countExact({
      supabaseAdmin, table: 'jugadores_perfil',
      filter: (q) => q.gte('created_at', monthStartISO(now)),
    }),
  ]);

  const sedesMap = {};
  for (const row of sedesRaw.map(normalizeSede)) {
    if (row.id == null) throw fail(503, 'SEDE_ID_INVALID', 'Sede sin identidad verificable.');
    sedesMap[String(row.id)] = row;
  }
  const countryOptions = [...new Set(sedesRaw.map((row) => String(row?.pais || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'es'));

  const canchasResumenPorSede = {};
  for (const row of canchasRaw) {
    const sid = String(row?.sede_id ?? '').trim();
    if (!sid) continue;
    if (!canchasResumenPorSede[sid]) canchasResumenPorSede[sid] = { total: 0, activas: 0 };
    canchasResumenPorSede[sid].total += 1;
    if (courtActive(row?.estado)) canchasResumenPorSede[sid].activas += 1;
  }

  const countryRow = (row) => ({ pais: row?.pais ?? null });
  return {
    ok: true,
    generated_at: now.toISOString(),
    scope: {
      periodo, ancla: bounds.anclaISO, startISO: bounds.startISO, endISO: bounds.endISO,
      periodLabel: periodLabel(periodo, bounds, fechaDesde, fechaHasta),
      todayISO,
    },
    sources: sourceFlags,
    data: {
      countryOptions,
      sedesMap,
      reservas: reservasRaw.map(normalizeReservation),
      torneos: torneosRaw.map((row) => ({ id: row?.id, sede_id: row?.sede_id ?? null, estado: row?.estado ?? null, es_prueba: row?.es_prueba ?? null })),
      analyticsGlobales: { jugadores_registrados_total: playersTotal, jugadores_nuevos_este_mes: playersNew },
      pendientes: pendientesRaw.map(countryRow),
      sedesPendientes: sedesPendientesRaw.map(countryRow),
      solicitudesLicencia: solicitudesRaw.map(countryRow),
      canchasResumenPorSede,
    },
  };
}

export function mountSuperadminResumenRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails = [],
}) {
  const authDeps = { getAuthenticatedUser, fetchUserRoleRowForAuthUser, legacySuperAdminEmails };
  app.get('/api/admin/superadmin-resumen', async (req, res) => {
    try {
      const auth = await requireSuperAdminUser(req, res, authDeps);
      if (!auth) return;
      const result = await readSuperadminResumen757Data({ supabaseAdmin, query: req.query });
      return res.json(result);
    } catch (error) {
      const status = Number.isInteger(error?.status) && [400, 401, 403, 503].includes(error.status) ? error.status : 503;
      console.error('GET /api/admin/superadmin-resumen:', error?.code || 'READ_FAILED');
      return res.status(status).json({
        ok: false,
        error: status === 400 ? (error?.message || 'Filtro inválido.') : 'No se pudo cargar el resumen completo; no se muestran totales parciales.',
        ...(error?.code ? { code: error.code } : {}),
      });
    }
  });
}
