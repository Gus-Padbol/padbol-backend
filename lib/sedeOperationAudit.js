import {backendRuntime} from './backendRuntime.js';
import {assertQaRuntime,QA_SERVICE} from './sedeQaRuntimeGuard.js';
// Append-only venue operation audit (support action history).
// Server-authenticated actor only; append happens inside the SAME SQL
// transaction as the covered write so an audit failure rolls the write back.
// Read exposes only human-readable summary fields — never passwords,
// credentials, private payments, documents, contacts or raw bodies.
'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Feature guard: audit behavior is QA-only; production routes keep their
// current behavior and never depend on the new table.
export function sedeOperationAuditEnabled(env=process.env){
  if(env.SEDE_OPERATION_AUDIT_ENABLED!=='true')return false;
  if(env.BACKEND_RUNTIME_MODE==='production'&&env.RENDER_SERVICE_ID!==QA_SERVICE)return false;
  assertQaRuntime(backendRuntime(env),env);return true;
}

/** Static summary allowlist: only these keys may appear in a human-readable
 *  summary. Labels are human-readable, never raw body values or secret text. */
export const AUDIT_KEY_LABELS = Object.freeze({
  pico:'Precios en horario pico',
  cancelacion:'Condiciones de cancelación',
  canchas_activar:'Activación de canchas',
  cobros_en_sede: 'Cobros en sede',
  scoreboard_jugador_permitido: 'Marcador permitido al jugador',
  ubicacion_manual: 'Ubicación manual',
  duraciones_predeterminadas: 'Duraciones predeterminadas',
  canchas_visibilidad: 'Visibilidad de canchas',
  schedule: 'Horario semanal',
  specialDays: 'Días especiales',
  // profile PATCH public presentation labels (never raw values)
  nombre: 'Nombre', direccion: 'Dirección', ciudad: 'Ciudad', provincia: 'Provincia', pais: 'País',
  telefono: 'Teléfono', email_contacto: 'Email de contacto',
  horario_apertura: 'Horario de apertura', horario_cierre: 'Horario de cierre',
  moneda: 'Moneda', metodo_pago: 'Método de pago', pago_manual_instrucciones: 'Instrucciones de pago manual',
  instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', twitter: 'Twitter', youtube: 'YouTube', website: 'Sitio web',
  color_fondo_logo: 'Color de fondo del logo', color_hero_primario: 'Color principal del hero',
  color_hero_secundario: 'Color secundario del hero', color_borde_hero: 'Color de borde del hero',
  amenities: 'Servicios', descripcion: 'Descripción', slogan: 'Slogan', historia: 'Historia',
  fotos_destacadas: 'Fotos destacadas', fotos_urls: 'Fotos', foto_portada: 'Foto de portada',
  latitud: 'Latitud', longitud: 'Longitud',
  precio_60min: 'Precio 60 min', precio_90min: 'Precio 90 min', precio_120min: 'Precio 120 min', precio_turno: 'Precio por turno',
  surge_activo: 'Precio dinámico activo', surge_precio_minimo: 'Precio dinámico mínimo', surge_precio_maximo: 'Precio dinámico máximo',
  mp_access_token: 'Configuración de pagos (Mercado Pago)', mp_public_key: 'Configuración de pagos (Mercado Pago)', stripe_account_id: 'Configuración de pagos (Stripe)',
  // duration/price rows (static labels only, never raw values)
  duracion_minutos: 'Duración en minutos', precio: 'Precio', activo: 'Activo', deporte: 'Deporte',
  // court (cancha) rows — only court-specific labels; nombre/descripcion/deporte reuse existing labels
  estado: 'Estado de cancha', deporte_personalizado: 'Deporte personalizado',
  cantidad_jugadores: 'Cantidad de jugadores', modalidad_custom: 'Modalidad', duracion_sugerida_min: 'Duración sugerida', observacion_custom: 'Observación',
});

export function boundedPublicName(user) {
  const raw = user?.user_metadata?.full_name || user?.user_metadata?.nombre || user?.user_metadata?.name
    || user?.app_metadata?.full_name || user?.app_metadata?.nombre;
  const name = typeof raw === 'string' ? raw.trim().slice(0, 200) : '';
  return name || null;
}

export function auditActor(user, role) {
  const id = user?.id ?? user?.sub;
  const name = boundedPublicName(user);
  const rol = role?.rol ?? role?.role ?? null;
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  return { id, name, rol };
}

/** Human-readable summary from a static allowlist; no raw values, no injection. */
export function auditSummary(accion, changedKeys) {
  const labels = (Array.isArray(changedKeys) ? changedKeys : [])
    .map(String)
    .filter((key) => Object.hasOwn(AUDIT_KEY_LABELS, key))
    .slice(0, 20)
    .map((key) => AUDIT_KEY_LABELS[key]);
  const actionLabel={'mi_sede_settings:update':'Configuración de la sede actualizada','mi_sede_horario:update':'Horario de la sede actualizado','sede_profile:update':'Perfil de la sede actualizado','sede_duration:create':'Duración de la sede creada','sede_duration:update':'Duración de la sede actualizada','sede_duration:delete':'Duración de la sede desactivada','cancha:create':'Cancha creada','cancha:update':'Cancha actualizada','sede_cover:update':'Foto de portada de la sede actualizada','template:create':'Plantilla de torneo creada','template:delete':'Plantilla de torneo eliminada','tournament:create':'Torneo creado','scoreboard:clock:start':'Cronómetro del marcador iniciado','scoreboard:clock:pause':'Cronómetro del marcador pausado','scoreboard:point':'Punto registrado en el marcador','scoreboard:undo':'Punto deshecho en el marcador','scoreboard:tiebreak':'Tie-break iniciado en el marcador','scoreboard:reset':'Marcador reiniciado','scoreboard:free:create':'Partido libre creado','scoreboard:screen_config:save':'Configuración de pantalla actualizada','scoreboard:reserva:open':'Marcador de reserva abierto','club_reserva:create':'Reserva creada','club_reserva:cobrar':'Cobro de reserva registrado','club_reserva:mover':'Reserva movida','club_reserva:cancelar':'Reserva cancelada','club_reserva:asistencia':'Asistencia registrada'}[accion];
  if(!actionLabel)throw Object.assign(new Error('AUDIT_ACTION_INVALID'),{status:400});
  return `${actionLabel}${labels.length ? ': ' + labels.join(', ') : ''}`;
}

/** Append inside the caller's existing transaction; throws so the write rolls back. */
export async function appendSedeOperationAudit(client, { sedeId, actor, accion, resumen = '', revision = null }) {
  if (!Number.isSafeInteger(sedeId) || sedeId <= 0 || !actor || !UUID.test(actor.id)) {
    throw Object.assign(new Error('sede_operation_audit_actor_or_sede_invalid'), { status: 400 });
  }
  if (!['mi_sede_settings:update','mi_sede_horario:update','sede_profile:update','sede_duration:create','sede_duration:update','sede_duration:delete','cancha:create','cancha:update','sede_cover:update','template:create','template:delete','tournament:create','scoreboard:clock:start','scoreboard:clock:pause','scoreboard:point','scoreboard:undo','scoreboard:tiebreak','scoreboard:reset','scoreboard:free:create','scoreboard:screen_config:save','scoreboard:reserva:open','club_reserva:create','club_reserva:cobrar','club_reserva:mover','club_reserva:cancelar','club_reserva:asistencia'].includes(accion)||!['admin_club','super_admin'].includes(actor.rol)) {
    throw Object.assign(new Error('sede_operation_audit_accion_required'), { status: 400 });
  }
  await client.query(
    `insert into public.sedes_operacion_auditoria
       (sede_id, actor_user_id, actor_name, actor_role, accion, resumen, revision)
     values ($1, $2::uuid, $3, $4, $5, $6, $7)`,
    [sedeId, actor.id, actor.name, actor.rol, accion.trim(), String(resumen).slice(0, 500), revision],
  );
}

/** Read same-venue history, redacting the internal actor uuid; bigint-safe string ids. */
export async function readSedeOperationAudit(pool, { sedeId, limit = 50, offset = 0 }) {
  if (!Number.isSafeInteger(sedeId) || sedeId <= 0) {
    throw Object.assign(new Error('sede_operation_audit_sede_invalid'), { status: 400 });
  }
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(offset+limit))throw Object.assign(new Error('PAGINATION_INVALID'),{status:400});
  const boundedLimit=limit,boundedOffset=offset;
  const { rows } = await pool.query(
    `select id::text, actor_name, actor_role, accion, resumen, revision, created_at
     from public.sedes_operacion_auditoria
     where sede_id = $1
     order by created_at desc, id desc
     limit $2 offset $3`,
    [sedeId, boundedLimit, boundedOffset],
  );
  return {
    sede_id: String(sedeId),
    entries: rows.map((row) => ({
      id: String(row.id),
      actor_name: row.actor_name ?? null,
      actor_role: row.actor_role ?? null,
      accion: row.accion,
      resumen: row.resumen ?? null,
      revision: row.revision ?? null,
      created_at: row.created_at,
    })),
  };
}
