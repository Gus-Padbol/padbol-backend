/**
 * Repositorio PostgreSQL para el alta de sede provisoria.
 *
 * Usa SÓLO el `query` inyectado por createAltaSedeTransaction: todas las
 * operaciones de una transacción comparten el mismo client. No crea pools,
 * no lee env y no aplica SQL.
 *
 * `sql/alta_sede_persistence.proposed.sql` define el schema propuesto; este
 * archivo asume esas columnas/tablas y falla de forma cerrada si el schema no
 * está aplicado.
 */
import { createAltaSedeTransaction } from './altaSedeTransaction.js';
import { idempotencyKey } from './altaSedeProvisoria.js';
import { hasConfiguredReservationPrice } from './sedeReservablePricing.js';

// Campos públicos: pueden leerse por PostgREST/anon sin exponer privados.
const SEDE_PUBLIC_COLUMNS = `
  s.id, s.nombre, s.pais, s.ciudad, s.direccion, s.telefono, s.email_contacto,
  s.cantidad_canchas, s.numero_licencia, s.estado, s.tipo_sede, s.licencia_activa,
  s.alta_estado, s.provisoria_hasta, s.alta_en, s.horario_apertura, s.horario_cierre,
  s.precio_por_reserva, s.precio_60min, s.precio_90min, s.precio_120min,
  s.whatsapp_contacto, s.habilitada_en, s.revocada_en,
  s.actualizado_en
`;
// JOIN sólo para el repositorio (service_role). Nunca se expone por PostgREST.
const SEDE_SELECT = `${SEDE_PUBLIC_COLUMNS},
  p.titular_user_id, p.titular_nombre, p.titular_email,
  p.titular_telefono, p.idempotency_key, p.idempotency_payload_hash,
  p.motivo_revocacion
`;
const SEDE_PUBLIC_RETURNING = `
  id, nombre, pais, ciudad, direccion, telefono, email_contacto,
  cantidad_canchas, numero_licencia, estado, tipo_sede, licencia_activa,
  alta_estado, provisoria_hasta, alta_en, horario_apertura, horario_cierre,
  precio_por_reserva, precio_60min, precio_90min, precio_120min,
  whatsapp_contacto, habilitada_en, revocada_en, actualizado_en
`;

export class AltaRepositoryError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'AltaRepositoryError';
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

const req = (value, campo) => {
  if (value == null || (typeof value === 'string' && !value.trim())) {
    throw new AltaRepositoryError(500, 'REPOSITORY_PARAMETRO_FALTANTE', `Falta ${campo}.`);
  }
  return value;
};

/** Convierte una fila de sedes al contrato del servicio. */
export function mapSedeRow(row) {
  if (!row) return null;
  return {
    ...row,
    principal_user_id: row.titular_user_id || null,
    estado: row.alta_estado || 'habilitada',
    provisoria_hasta: row.provisoria_hasta || null,
  };
}

function telefonoCompleto(codigo, numero) {
  const c = String(codigo || '').trim();
  const n = String(numero || '').trim();
  return [c, n].filter(Boolean).join(' ');
}

function assertReservable(row) {
  const faltan = [];
  for (const campo of ['horario_apertura', 'horario_cierre', 'whatsapp_contacto']) {
    if (row?.[campo] == null || String(row[campo]).trim() === '') faltan.push(campo);
  }
  if (!hasConfiguredReservationPrice(row)) faltan.push('precios_reserva');
  if (faltan.length) {
    throw new AltaRepositoryError(
      409,
      'DATOS_RESERVABLES_INCOMPLETOS',
      'La sede no se puede habilitar: faltan horarios, un precio de reserva o WhatsApp.',
      { campos: faltan },
    );
  }
}

/**
 * Crea el tx con las operaciones canónicas. `query` DEBE ser el query de la
 * misma conexión/transacción para todas las llamadas.
 */
export function createAltaSedePostgresTx({ query, provisionalType = 'provisoria' } = {}) {
  if (provisionalType !== 'provisoria') throw new TypeError('provisionalType inválido');
  if (typeof query !== 'function') throw new TypeError('query es obligatorio');
  const q = (text, values) => query(text, values);

  async function findByIdempotencia({ principal, clave } = {}) {
    req(principal, 'principal');
    req(clave, 'clave');
    const key = idempotencyKey(principal, clave);
    // El lock es por PRINCIPAL: dos claves distintas del mismo usuario también
    // se serializan y no pueden crear dos sedes/roles.
    await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`alta-principal:${principal}`]);
    const { rows } = await q(
      `SELECT ${SEDE_SELECT}
         FROM public.sedes s
         JOIN public.sedes_altas_privadas p ON p.sede_id = s.id
        WHERE p.titular_user_id = $1 AND p.idempotency_key = $2 LIMIT 1`,
      [principal, key],
    );
    const exacta = rows?.[0] || null;
    if (exacta) return mapSedeRow(exacta);
    const { rows: activas } = await q(
      `SELECT ${SEDE_SELECT}
         FROM public.sedes s
         JOIN public.sedes_altas_privadas p ON p.sede_id = s.id
        WHERE p.titular_user_id = $1 AND s.alta_estado IN ('provisoria','habilitada')
        ORDER BY s.id DESC LIMIT 1`,
      [principal],
    );
    if (activas?.[0]) {
      throw new AltaRepositoryError(409, 'ALTA_YA_EXISTE', 'Ya existe un alta activa para este usuario.');
    }
    return null;
  }

  async function findLatestByPrincipal(principal) {
    req(principal, 'principal');
    const { rows } = await q(
      `SELECT ${SEDE_SELECT}
         FROM public.sedes s
         JOIN public.sedes_altas_privadas p ON p.sede_id = s.id
        WHERE p.titular_user_id = $1 ORDER BY s.id DESC LIMIT 1`,
      [principal],
    );
    return mapSedeRow(rows?.[0] || null);
  }

  async function findByIdForUpdate(id) {
    req(id, 'id');
    const { rows } = await q(
      `SELECT ${SEDE_SELECT}
         FROM public.sedes s
         LEFT JOIN public.sedes_altas_privadas p ON p.sede_id = s.id
        WHERE s.id = $1 FOR UPDATE OF s`,
      [id],
    );
    return mapSedeRow(rows?.[0] || null);
  }

  async function insertSede(alta = {}) {
    req(alta.principal_user_id, 'principal_user_id');
    req(alta.idempotency_key, 'idempotency_key');
    req(alta.idempotency_payload_hash, 'idempotency_payload_hash');
    const publicValues = [
      alta.nombreSede, alta.pais, alta.ciudad, alta.direccion,
      telefonoCompleto(alta.whatsappCodigo, alta.whatsapp),
      telefonoCompleto(alta.whatsappCodigo, alta.whatsapp),
      alta.emailSede || null,
      alta.canchasPadbol, alta.licencia,
      provisionalType, 'activo', false,
      'provisoria', alta.provisoria_hasta, alta.alta_en,
    ];
    const privateValues = [
      alta.principal_user_id, alta.titular, alta.emailTitular,
      telefonoCompleto(alta.telefonoCodigo, alta.telefonoTitular),
      alta.idempotency_key, alta.idempotency_payload_hash,
    ];
    try {
      const { rows: publicRows } = await q(
        `INSERT INTO public.sedes (
           nombre, pais, ciudad, direccion, telefono, whatsapp_contacto, email_contacto,
           cantidad_canchas, numero_licencia, tipo_sede, estado, licencia_activa,
           alta_estado, provisoria_hasta, alta_en
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING ${SEDE_PUBLIC_RETURNING}`,
        publicValues,
      );
      const publicRow = publicRows?.[0];
      if (!publicRow?.id) throw new AltaRepositoryError(500, 'SEDE_SIN_ID', 'El INSERT de sede no devolvió id.');
      const { rows: privateRows } = await q(
        `INSERT INTO public.sedes_altas_privadas (
           sede_id, titular_user_id, titular_nombre, titular_email,
           titular_telefono, idempotency_key, idempotency_payload_hash
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING sede_id, titular_user_id, titular_nombre, titular_email,
                   titular_telefono, idempotency_key, idempotency_payload_hash,
                   motivo_revocacion`,
        [publicRow.id, ...privateValues],
      );
      const privateRow = privateRows?.[0];
      if (!privateRow) throw new AltaRepositoryError(500, 'PRIVADA_NO_CREADA', 'No se creó la fila privada del alta.');
      return mapSedeRow({ ...publicRow, ...privateRow, titular_user_id: privateRow.titular_user_id });
    } catch (error) {
      if (error?.code === '23505') {
        throw new AltaRepositoryError(409, 'IDEMPOTENCIA_CONFLICTO', 'La clave de idempotencia ya existe.');
      }
      throw error;
    }
  }

  async function insertCanchas({ sedeId, canchas = [] } = {}) {
    req(sedeId, 'sedeId');
    const out = [];
    for (const cancha of canchas) {
      const { rows } = await q(
        `INSERT INTO public.canchas (sede_id, nombre, deporte, estado)
         VALUES ($1,$2,$3,$4) RETURNING id, sede_id, nombre, deporte, estado`,
        [sedeId, cancha.nombre, cancha.deporte || 'padbol', cancha.estado || 'activa'],
      );
      if (!rows?.[0]) {
        throw new AltaRepositoryError(500, 'CANCHA_NO_CREADA', 'El INSERT de cancha no devolvió fila.');
      }
      out.push(rows[0]);
    }
    if (out.length !== canchas.length) {
      throw new AltaRepositoryError(500, 'CANCHAS_INCOMPLETAS', 'No se crearon todas las canchas.');
    }
    return out;
  }

  async function insertRol(rol = {}) {
    req(rol.user_id, 'user_id');
    req(rol.sede_id, 'sede_id');
    const email = typeof rol.email === 'string' && rol.email.trim() ? rol.email.trim().toLowerCase() : null;
    // Lookup matches either identity. Lock each independently, in a stable order,
    // so changed/missing emails or shared emails cannot create competing roles.
    const identityLocks = [`alta-role-user:${rol.user_id}`];
    if (email) identityLocks.push(`alta-role-email:${email}`);
    for (const key of identityLocks.sort()) await q('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
    const { rows } = await q(
      `SELECT id, user_id, email, role, alcance, sede_id
         FROM public.user_roles
        WHERE user_id = $1 OR ($2::text IS NOT NULL AND lower(email) = lower($2))
        FOR UPDATE`,
      [rol.user_id, email],
    );
    const coincidencias = rows || [];
    if (coincidencias.length > 1) {
      throw new AltaRepositoryError(409, 'ROL_AMBIGUO', 'Hay más de un rol para el usuario/email.');
    }
    const existente = coincidencias[0];
    if (existente) {
      const compatible = existente.role === 'admin_club'
        && Number(existente.sede_id) === Number(rol.sede_id)
        && (!existente.user_id || String(existente.user_id) === String(rol.user_id));
      if (!compatible) {
        throw new AltaRepositoryError(409, 'ROL_CONFLICTO', 'El usuario ya tiene un rol incompatible; no se sobreescribe.');
      }
      if (!existente.user_id) {
        const updateResult = await q(
          `UPDATE public.user_roles SET user_id = $1 WHERE id = $2
           RETURNING id, user_id, email, role, alcance, sede_id`,
          [rol.user_id, existente.id],
        );
        const claimed = updateResult?.rows?.[0];
        const rowCount = updateResult?.rowCount;
        if (!claimed || (rowCount != null && Number(rowCount) !== 1)) {
          throw new AltaRepositoryError(500, 'ROL_NO_ACTUALIZADO', 'No se pudo reclamar el rol email-only.');
        }
        return claimed;
      }
      return existente;
    }
    const { rows: inserted } = await q(
      `INSERT INTO public.user_roles (user_id, email, role, alcance, sede_id)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, user_id, email, role, alcance, sede_id`,
      [rol.user_id, email, 'admin_club', 'sede', rol.sede_id],
    );
    if (!inserted?.[0]) {
      throw new AltaRepositoryError(500, 'ROL_NO_CREADO', 'El INSERT de user_roles no devolvió fila.');
    }
    return inserted[0];
  }

  async function insertAuditoria(auditoria = {}) {
    req(auditoria.sede_id, 'sede_id');
    req(auditoria.accion, 'accion');
    const { rows } = await q(
      `INSERT INTO public.sedes_altas_auditoria (
         sede_id, accion, principal_user_id, estado_anterior, estado_nuevo,
         idempotency_key, payload_hash, provisoria_hasta, motivo, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::timestamptz, now()))
       RETURNING id, sede_id, accion, principal_user_id, estado_anterior,
                 estado_nuevo, idempotency_key, payload_hash, provisoria_hasta,
                 motivo, created_at`,
      [
        auditoria.sede_id, auditoria.accion, auditoria.principal || null,
        auditoria.estado_anterior || null, auditoria.estado_nuevo || null,
        auditoria.idempotency_key || null, auditoria.payload_hash || null,
        auditoria.provisoria_hasta || null, auditoria.motivo_revocacion || auditoria.motivo || null,
        auditoria.at || null,
      ],
    );
    if (!rows?.[0]) {
      throw new AltaRepositoryError(500, 'AUDITORIA_NO_CREADA', 'El INSERT de auditoría no devolvió fila.');
    }
    return rows[0];
  }

  async function updateAlta(id, patch = {}) {
    req(id, 'id');
    const { rows: actuales } = await q(
      `SELECT s.tipo_sede, s.alta_estado, s.licencia_activa, s.horario_apertura, s.horario_cierre,
              s.precio_por_reserva, s.precio_60min, s.precio_90min, s.precio_120min,
              s.whatsapp_contacto, p.titular_user_id,
              p.titular_nombre, p.titular_email, p.titular_telefono,
              p.idempotency_key, p.idempotency_payload_hash, p.motivo_revocacion
         FROM public.sedes s
         LEFT JOIN public.sedes_altas_privadas p ON p.sede_id = s.id
        WHERE s.id = $1 FOR UPDATE OF s`,
      [id],
    );
    const actual = actuales?.[0];
    if (!actual) throw new AltaRepositoryError(404, 'ALTA_NO_ENCONTRADA', 'Alta no encontrada.');
    const esAprobacion = patch.estado === 'habilitada';
    if (esAprobacion) assertReservable(actual);
    const nuevaAlta = patch.estado || actual.alta_estado;
    const tipoSede = esAprobacion ? 'reservable' : (actual.tipo_sede || 'provisoria');
    const { rows } = await q(
      `UPDATE public.sedes SET
         alta_estado = $2,
         provisoria_hasta = $3,
         tipo_sede = $4,
         licencia_activa = $5,
         habilitada_en = COALESCE($6::timestamptz, habilitada_en),
         revocada_en = COALESCE($7::timestamptz, revocada_en),
         actualizado_en = COALESCE($8::timestamptz, now())
       WHERE id = $1
       RETURNING ${SEDE_PUBLIC_RETURNING}`,
      [
        id, nuevaAlta, patch.provisoria_hasta === undefined ? null : patch.provisoria_hasta,
        tipoSede, esAprobacion ? true : (patch.estado === 'revocada' ? false : actual.licencia_activa ?? false),
        patch.habilitada_en || null, patch.revocada_en || null, patch.actualizado_en || null,
      ],
    );
    if (!rows?.[0]) {
      throw new AltaRepositoryError(500, 'ALTA_NO_ACTUALIZADA', 'El UPDATE de sede no devolvió fila.');
    }
    // motivo_revocacion vive SÓLO en la tabla privada.
    const { rows: privadas } = await q(
      `UPDATE public.sedes_altas_privadas
          SET motivo_revocacion = COALESCE($2, motivo_revocacion),
              updated_at = COALESCE($3::timestamptz, now())
        WHERE sede_id = $1
        RETURNING sede_id, titular_user_id, titular_nombre, titular_email,
                  titular_telefono, idempotency_key, idempotency_payload_hash,
                  motivo_revocacion`,
      [id, patch.motivo_revocacion || null, patch.actualizado_en || null],
    );
    const privada = privadas?.[0];
    if (!privada) {
      throw new AltaRepositoryError(500, 'PRIVADA_NO_ACTUALIZADA', 'No se pudo actualizar la fila privada del alta.');
    }
    return mapSedeRow({
      ...rows[0],
      ...privada,
      titular_user_id: privada.titular_user_id,
    });
  }

  return {
    findByIdempotencia,
    findLatestByPrincipal,
    findByIdForUpdate,
    insertSede,
    insertCanchas,
    insertRol,
    insertAuditoria,
    updateAlta,
  };
}

/**
 * Repositorio listo para `crearServicioAltaSede({ repository })`:
 * el boundary existente administra BEGIN/COMMIT/ROLLBACK y el reloj.
 */
export function createAltaSedePostgresRepository({ pool, provisionalType = 'provisoria' } = {}) {
  if (typeof pool?.connect !== 'function') throw new TypeError('pool.connect es obligatorio');
  return createAltaSedeTransaction({
    pool,
    createTx: ({ query }) => createAltaSedePostgresTx({ query, provisionalType }),
  });
}

export default createAltaSedePostgresRepository;
