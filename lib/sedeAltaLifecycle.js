/** Pure policy for canonical DB rows. This never grants a user a role: callers
 * must authenticate and check venue scope separately, then apply this gate.
 * Historical rows (alta_estado NULL/absent) retain their pre-alta behavior.
 */
export function evaluateSedeAltaLifecycle(row, { now = new Date() } = {}) {
  const result = (allowed, reason, state, historical = false) => ({ allowed, reason, state, historical });
  if (!row || typeof row !== 'object' || Array.isArray(row)) return result(false, 'SEDE_NO_ENCONTRADA', null);
  if (row.alta_estado == null) return result(true, 'SEDE_HISTORICA', null, true);
  const state = row.alta_estado;
  if (state === 'revocada' || state === 'suspendida') return result(false, 'ALTA_BLOQUEADA', state);
  if (state === 'habilitada') {
    return row.tipo_sede === 'reservable' && row.licencia_activa === true
      ? result(true, 'ALTA_HABILITADA', state)
      : result(false, 'ALTA_HABILITACION_INCONSISTENTE', state);
  }
  if (state !== 'provisoria') return result(false, 'ALTA_ESTADO_INVALIDO', state);
  // Never coerce null/boolean/number deadlines into valid dates.
  const timestamp = value => value instanceof Date ? value.getTime()
    : typeof value === 'string' && value.trim() ? new Date(value).getTime() : NaN;
  const clock = timestamp(now);
  const deadline = timestamp(row.provisoria_hasta);
  if (!Number.isFinite(clock)) return result(false, 'RELOJ_INVALIDO', state);
  if (!Number.isFinite(deadline)) return result(false, 'ALTA_VENCIMIENTO_INVALIDO', state);
  return deadline > clock ? result(true, 'ALTA_PROVISORIA_VIGENTE', state)
    : result(false, 'ALTA_VENCIDA', state);
}

export const canAdministerSedeAlta = (row, options) => evaluateSedeAltaLifecycle(row, options).allowed;
export const isSedeAltaPubliclyVisible = (row, options) => evaluateSedeAltaLifecycle(row, options).allowed;
/** Lifecycle gate only. Host must still check court, opening hours, price,
 * availability and payment rules. Recheck at the time of the booking write.
 */
export const canBookSedeAlta = (row, options) => evaluateSedeAltaLifecycle(row, options).allowed;

// Inventory: SedePublica.jsx, ReservaForm.jsx, sedePreciosDuracion.js,
// reservaSlotsHorarios.js and server.js venue-profile DTO enrichments.
// Business venue contact is public; titular contact and account/billing data are not.
export const PUBLIC_SEDE_FIELDS = Object.freeze([
  'id', 'nombre', 'pais', 'provincia', 'ciudad', 'direccion', 'telefono',
  'email_contacto', 'whatsapp', 'whatsapp_url', 'whatsapp_contacto',
  'estado', 'tipo_sede', 'licencia_activa', 'numero_licencia',
  'cantidad_canchas', 'canchas_count', 'canchas_activas_count', 'num_canchas',
  'horario_apertura', 'horario_cierre', 'duracion_reserva_minutos',
  'precio_manana', 'precio_tarde', 'precio_60min', 'precio_90min', 'precio_120min',
  'precio_turno', 'precio_por_reserva', 'moneda', 'metodo_pago', 'surge_activo',
  'surge_precio_minimo', 'surge_precio_maximo', 'pago_manual_instrucciones',
  'logo_url', 'foto_portada', 'imagen_portada', 'slogan', 'descripcion', 'descripcion_corta',
  'historia', 'descripcion_larga', 'anio_fundacion',
  'color_nombre', 'color_fondo_logo', 'color_hero_primario', 'color_hero_secundario', 'color_borde_hero',
  'latitud', 'longitud', 'lat', 'lng', 'google_maps_url', 'maps_url',
  'instagram', 'facebook', 'tiktok', 'twitter', 'youtube', 'website',
  'updated_at', 'timezone', 'zona_horaria', 'time_zone', 'idioma',
]);

const scalar = value => value == null || ['string', 'boolean', 'number'].includes(typeof value);
const pickScalars = (value, fields) => {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const field of fields) {
    if (Object.hasOwn(value, field) && scalar(value[field])) out[field] = value[field];
  }
  return out;
};
const ARRAY_ROWS = Object.freeze({
  canchas_activas: ['id', 'numero', 'nombre', 'deporte', 'tipo', 'estado'],
  canchas_por_deporte: ['id', 'sede_id', 'deporte', 'cantidad', 'activo'],
  deportes_disponibles: ['deporte', 'nombre', 'label', 'canchas_count', 'cantidad'],
  duraciones_oferta: ['id', 'duracion_minutos', 'precio', 'precio_ars', 'precio_usd', 'moneda', 'activo', 'deporte'],
});

/** Explicit projection even for future columns. Nested enrichments are also
 * projected, so a raw DB row cannot hide private values inside JSON columns.
 * This helper does not filter visibility; call the lifecycle gate first.
 */
export function projectPublicSede(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const out = pickScalars(row, PUBLIC_SEDE_FIELDS);
  // Public UI needs readiness, not the connected-account identifier itself.
  out.stripe_habilitado = typeof row.stripe_account_id === 'string' && /^acct_[a-zA-Z0-9]+$/.test(row.stripe_account_id.trim());
  for (const field of ['fotos_urls', 'fotos_destacadas', 'amenities']) {
    if (Array.isArray(row[field])) out[field] = row[field].filter(v => typeof v === 'string');
  }
  for (const [field, fields] of Object.entries(ARRAY_ROWS)) {
    if (Array.isArray(row[field])) out[field] = row[field].map(item =>
      typeof item === 'string' && field === 'deportes_disponibles' ? item
        : typeof item === 'number' && Number.isFinite(item) && ['canchas_activas', 'duraciones_oferta'].includes(field)
          ? item : pickScalars(item, fields));
    else if (field === 'canchas_activas' && typeof row[field] === 'number' && Number.isFinite(row[field])) {
      out[field] = row[field];
    }
  }
  if (row.redes_sociales && typeof row.redes_sociales === 'object') {
    out.redes_sociales = pickScalars(row.redes_sociales, ['instagram', 'facebook', 'tiktok', 'twitter', 'youtube', 'website']);
  }
  if (Object.hasOwn(row, 'estadisticas_publicas')) {
    out.estadisticas_publicas = row.estadisticas_publicas == null ? null : pickScalars(row.estadisticas_publicas,
      ['torneos_realizados_total', 'jugadores_reservaron_total', 'reservas_realizadas_total', 'promedio_resenas', 'deporte_mas_jugado']);
  }
  return out;
}
