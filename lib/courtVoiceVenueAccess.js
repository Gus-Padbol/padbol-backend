import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
import { filterSedesByTerritorialScope, hasCompleteTerritorialScope } from './adminTerritorialScope.js';

const positive = value => Number.isSafeInteger(value) && value > 0;
const identifier = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200 && !/[\x00-\x1f]/.test(value);
const active = value => typeof value === 'string' && ['activo','activa','active'].includes(value.trim().toLowerCase());
const unavailable = () => Object.assign(new Error('Court venue authorization unavailable'), { status: 503 });

/** principal.id must originate in the host's verified bearer authentication.
 * Every authorization re-reads user_id role, raw venue lifecycle and actual
 * numbered court. Client role/email/geography never participates in a grant.
 */
export function createCourtVoiceVenueAccess({ supabaseAdmin, strictSuperAdminRole,
  fetchCanchasRowsForSede, canchasConNumeroReserva, now = () => new Date() } = {}) {
  if (typeof supabaseAdmin?.from !== 'function' ||
      ![strictSuperAdminRole, fetchCanchasRowsForSede, canchasConNumeroReserva, now].every(fn => typeof fn === 'function')) {
    throw new TypeError('Explicit court, venue and strict identity bindings required');
  }
  async function readCourt({ sedeId, cancha } = {}) {
    if (!positive(sedeId) || !positive(cancha)) return null;
    const { data: venues, error } = await supabaseAdmin.from('sedes').select('*').eq('id', sedeId);
    if (error || !Array.isArray(venues)) throw unavailable();
    if (venues.length !== 1) return null;
    const venue = venues[0];
    if (!active(venue.estado) || !canAdministerSedeAlta(venue, { now: now() })) return null;
    const raw = await fetchCanchasRowsForSede(sedeId);
    if (!Array.isArray(raw)) throw unavailable();
    const numbered = canchasConNumeroReserva(raw);
    if (!Array.isArray(numbered)) throw unavailable();
    // Number is numero_reserva, never canchas.id; duplicates are ambiguous.
    const matches = numbered.filter(row => Number(row?.numero_reserva) === cancha);
    if (matches.length !== 1 || Number(matches[0].sede_id) !== sedeId || !active(matches[0].estado)) return null;
    return venue;
  }
  async function courtExists(scope) {
    try { return Boolean(await readCourt(scope)); }
    catch { throw unavailable(); }
  }
  async function authorizeAdmin(principal, scope) {
    if (!identifier(principal?.id) || !['read','configure','pair'].includes(scope?.action)) return false;
    try {
      const venue = await readCourt(scope);
      if (!venue) return false;
      const { data: rows, error } = await supabaseAdmin.from('user_roles')
        .select('role,alcance,sede_id,organizacion_id,pais,provincia,ciudad')
        .eq('user_id', principal.id);
      if (error || !Array.isArray(rows)) throw unavailable();
      if (rows.length !== 1) return false;
      const row = rows[0];
      if (row.role === 'super_admin') {
        return row.alcance === 'global' && await strictSuperAdminRole(supabaseAdmin, principal.id) === true;
      }
      if (row.role === 'admin_club') {
        return row.alcance === 'sede' && positive(Number(row.sede_id)) && Number(row.sede_id) === scope.sedeId;
      }
      if (row.role === 'admin_cadena') {
        if (row.alcance !== 'organizacion' || !identifier(row.organizacion_id)) return false;
        const { data: organizations, error: organizationError } = await supabaseAdmin.from('organizaciones')
          .select('id,estado').eq('id', row.organizacion_id);
        if (organizationError || !Array.isArray(organizations)) throw unavailable();
        if (organizations.length !== 1 || organizations[0].id !== row.organizacion_id || organizations[0].estado !== 'activa') return false;
        const { data: links, error: linksError } = await supabaseAdmin.from('organizacion_sedes')
          .select('sede_id').eq('organizacion_id', row.organizacion_id).eq('sede_id', scope.sedeId);
        if (linksError || !Array.isArray(links)) throw unavailable();
        return links.length === 1 && Number(links[0].sede_id) === scope.sedeId;
      }
      if (row.role === 'admin_nacional') {
        if (!['pais','provincia','ciudad'].includes(row.alcance) || !hasCompleteTerritorialScope(row)) return false;
        return filterSedesByTerritorialScope(row, [venue]).length === 1;
      }
      return false;
    } catch { throw unavailable(); }
  }
  return Object.freeze({ courtExists, authorizeAdmin });
}
