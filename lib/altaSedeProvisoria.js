/**
 * Alta de sede provisoria · servicio puro.
 *
 * No importa server.js, SQL, Supabase ni conexiones. Toda persistencia pasa por
 * `repository.transaction(fn)` y el reloj del servidor por `repository.now()`.
 *
 * Códigos de resultado:
 *   401 autenticación/principal faltante
 *   400 datos de entrada inválidos (incluida declaración)
 *   403 authorize deniega
 *   404 alta no encontrada
 *   409 conflicto de idempotencia / vencimiento / estado
 *
 * Contrato de repository:
 *   transaction(fn)                         → ejecuta fn(tx), commit/rollback externo
 *   now()                                   → Date del reloj de servidor
 *   tx.findByIdempotencia({ principal, clave }) → alta | null; el servicio compara hash
 *   tx.findLatestByPrincipal(principal)      → alta | null
 *   tx.findByIdForUpdate(id)                → alta | null
 *   tx.insertSede(sede)                     → alta con id
 *   tx.insertCanchas({ sedeId, canchas })   → filas (obligatorio)
 *   tx.insertRol({ user_id, role, alcance, sede_id }) → fila (obligatorio)
 *   tx.insertAuditoria({ accion, principal, sede_id, ... }) → fila (obligatorio)
 *   tx.updateAlta(id, patch)                → alta actualizada
 *
 * `authorize({ principal, action, alta })` es OBLIGATORIO en el constructor y
 * debe devolver exactamente `true` para permitir. Recibe el principal original.
 */
import { createHash } from 'node:crypto';

export const DIAS_PROVISORIA = 7;
export const ESTADOS = Object.freeze(['provisoria', 'habilitada', 'revocada', 'suspendida']);

const CAMPOS_OBLIGATORIOS = [
  'titular', 'emailTitular', 'telefonoTitular', 'licencia', 'pais',
  'nombreSede', 'ciudad', 'direccion', 'whatsapp',
];
const LIMITES = Object.freeze({
  titular: 160, emailTitular: 254, telefonoCodigo: 8, telefonoTitular: 40,
  pais: 100, licencia: 120, nombreSede: 160, ciudad: 120, direccion: 240,
  whatsappCodigo: 8, whatsapp: 40, emailSede: 254,
});
const MAX_CANCHAS = 20;
const MAX_CLAVE = 200;
const MAX_DEPORTE = 60;

const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const phoneOk = (v) => v.replace(/\D/g, '').length >= 6;
const fecha = (v) => {
  const d = v instanceof Date ? new Date(v.getTime()) : new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
};
const addDays = (d, days) => new Date(d.getTime() + days * 86400000);
const principalId = (p) => {
  if (typeof p === 'string') return p.trim();
  if (p && typeof p.id === 'string') return p.id.trim();
  return '';
};
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = canonical(value[key]);
      return out;
    }, {});
  }
  return value;
};
export const hashPayload = (payload) => createHash('sha256')
  .update(JSON.stringify(canonical(payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {})))
  .digest('hex');
export const idempotencyKey = (principal, clave) => createHash('sha256')
  .update(`${principalId(principal)}\u0000${typeof clave === 'string' ? clave.trim() : ''}`)
  .digest('hex');

export class AltaSedeError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'AltaSedeError';
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

const fail = (status, code, error, extra = {}) => ({ ok: false, status, statusCode: status, code, error, message: error, ...extra });
const ok = (data = {}) => ({ ok: true, ...data });

function texto(campos, raw, campo, limite, { obligatorio = true } = {}) {
  if (raw == null) {
    if (obligatorio) campos.push(campo);
    return '';
  }
  if (typeof raw !== 'string') {
    campos.push(campo);
    return '';
  }
  const v = raw.trim();
  if (obligatorio && !v) campos.push(campo);
  if (v.length > limite) campos.push(campo);
  return v;
}

function validarYNormalizar(raw, principal) {
  const campos = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, campos: ['payload'] };
  }
  const out = {
    titular: texto(campos, raw.titular, 'titular', LIMITES.titular),
    emailTitular: texto(campos, raw.emailTitular, 'emailTitular', LIMITES.emailTitular),
    telefonoCodigo: texto(campos, raw.telefonoCodigo, 'telefonoCodigo', LIMITES.telefonoCodigo, { obligatorio: false }) || '+54',
    telefonoTitular: texto(campos, raw.telefonoTitular, 'telefonoTitular', LIMITES.telefonoTitular),
    pais: texto(campos, raw.pais, 'pais', LIMITES.pais),
    licencia: texto(campos, raw.licencia, 'licencia', LIMITES.licencia),
    nombreSede: texto(campos, raw.nombreSede, 'nombreSede', LIMITES.nombreSede),
    ciudad: texto(campos, raw.ciudad, 'ciudad', LIMITES.ciudad),
    direccion: texto(campos, raw.direccion, 'direccion', LIMITES.direccion),
    whatsappCodigo: texto(campos, raw.whatsappCodigo, 'whatsappCodigo', LIMITES.whatsappCodigo, { obligatorio: false }) || '+54',
    whatsapp: texto(campos, raw.whatsapp, 'whatsapp', LIMITES.whatsapp),
    emailSede: texto(campos, raw.emailSede, 'emailSede', LIMITES.emailSede, { obligatorio: false }).toLowerCase(),
    canchasPadbol: raw.canchasPadbol,
    deportes: [],
    declaracion: raw.declaracion,
  };
  for (const campo of CAMPOS_OBLIGATORIOS) if (out[campo] === '') campos.push(campo);
  if (out.emailTitular && !emailOk(out.emailTitular)) campos.push('emailTitular');
  if (out.telefonoTitular && !phoneOk(out.telefonoTitular)) campos.push('telefonoTitular');
  if (out.whatsapp && !phoneOk(out.whatsapp)) campos.push('whatsapp');
  if (out.emailSede && !emailOk(out.emailSede)) campos.push('emailSede');
  if (typeof out.canchasPadbol !== 'number' || !Number.isInteger(out.canchasPadbol) || out.canchasPadbol < 1 || out.canchasPadbol > MAX_CANCHAS) {
    campos.push('canchasPadbol');
  }
  if (raw.deportes != null) {
    if (!Array.isArray(raw.deportes) || raw.deportes.length > 10) campos.push('deportes');
    else {
      for (const d of raw.deportes) {
        if (typeof d !== 'string' || !d.trim() || d.trim().length > MAX_DEPORTE) { campos.push('deportes'); break; }
        out.deportes.push(d.trim());
      }
      out.deportes = [...new Set(out.deportes)];
    }
  }
  return { ok: campos.length === 0, campos: [...new Set(campos)], payload: out };
}

function requireRepo(repository) {
  if (!repository || typeof repository.transaction !== 'function') {
    throw new AltaSedeError(503, 'REPOSITORY_NO_CONFIGURADO', 'repository.transaction es obligatorio.');
  }
  if (typeof repository.now !== 'function') {
    throw new AltaSedeError(503, 'RELOJ_NO_CONFIGURADO', 'repository.now es obligatorio.');
  }
}

function deadline(now) { return addDays(now, DIAS_PROVISORIA); }

function diasRestantes(alta, now) {
  const hasta = fecha(alta?.provisoria_hasta || alta?.provisoriaHasta);
  if (!hasta) return 0;
  return Math.max(0, Math.ceil((hasta.getTime() - now.getTime()) / 86400000));
}
function vencida(alta, now) {
  if (alta?.estado !== 'provisoria') return false;
  const hasta = fecha(alta?.provisoria_hasta || alta?.provisoriaHasta);
  return !hasta || hasta.getTime() <= now.getTime();
}
function publicAlta(alta, now) {
  if (!alta) return null;
  const hasta = alta.provisoria_hasta || alta.provisoriaHasta || null;
  return { ...alta, provisoria_hasta: hasta, dias_restantes: diasRestantes(alta, now), vencida: vencida(alta, now) };
}

/** El alta no puede devolver éxito si falta cualquiera de sus writes. */
function requireAltaWrites(tx) {
  for (const name of ['insertSede', 'insertCanchas', 'insertRol', 'insertAuditoria']) {
    if (typeof tx?.[name] !== 'function') {
      throw new AltaSedeError(500, 'REPOSITORY_INCOMPLETO', `Falta tx.${name}; el alta no puede quedar parcial.`);
    }
  }
}
/** Aprobar/revocar exige lock + update + auditoría no opcionales. */
function requireTransitionWrites(tx) {
  for (const name of ['findByIdForUpdate', 'updateAlta', 'insertAuditoria']) {
    if (typeof tx?.[name] !== 'function') {
      throw new AltaSedeError(500, 'REPOSITORY_INCOMPLETO', `Falta tx.${name}; no se puede transicionar.`);
    }
  }
}

/**
 * Crea el servicio con dependencias inyectadas. No hay estado global.
 */
export function crearServicioAltaSede({ repository, authorize } = {}) {
  requireRepo(repository);
  if (typeof authorize !== 'function') {
    throw new TypeError('authorize es obligatorio en crearServicioAltaSede.');
  }

  async function auth({ principal, action, alta }) {
    try {
      const permitido = await authorize({ principal, action, alta });
      if (permitido !== true) return fail(403, 'NO_AUTORIZADO', 'No autorizado para esta operación.');
      return null;
    } catch {
      return fail(503, 'AUTORIZACION_ERROR', 'No se pudo verificar la autorización.');
    }
  }

  async function crear(input = {}) {
    const principal = input.principal;
    const p = principalId(principal);
    if (!p) return fail(401, 'PRINCIPAL_REQUERIDO', 'Falta principal (JWT.id).', { campos: ['principal'] });
    if (typeof input.clave !== 'string' || !input.clave.trim() || input.clave.trim().length > MAX_CLAVE) {
      return fail(400, 'CLAVE_REQUERIDA', 'La clave de idempotencia es obligatoria y válida.', { campos: ['clave'] });
    }
    const clave = input.clave.trim();
    const validacion = validarYNormalizar(input.payload ?? input.datos, principal);
    if (!validacion.ok) return fail(400, 'DATOS_INVALIDOS', 'Revisá los datos del alta.', { campos: validacion.campos });
    const payload = validacion.payload;
    if (payload.declaracion !== true) return fail(400, 'DECLARACION_REQUERIDA', 'La declaración de titularidad es obligatoria.');

    // Autorización explícita ANTES de abrir la transacción.
    const denied = await auth({ principal, action: 'create', alta: null });
    if (denied) return denied;

    const payloadHash = hashPayload(payload);
    const key = idempotencyKey(p, clave);

    return repository.transaction(async (tx) => {
      requireAltaWrites(tx);
      const now = fecha(await repository.now());
      if (!now) throw new AltaSedeError(503, 'RELOJ_INVALIDO', 'repository.now no devolvió una fecha válida.');

      const existente = await tx.findByIdempotencia({ principal: p, clave });
      if (existente) {
        const hashPrevio = existente.idempotency_payload_hash || existente.payloadHash || null;
        if (!hashPrevio || hashPrevio !== payloadHash) {
          return fail(409, 'IDEMPOTENCIA_CONFLICTO', 'La misma clave ya existe sin hash válido o con otro contenido.');
        }
        return ok({ alta: publicAlta(existente, now), idempotente: true });
      }

      const altaBase = {
        principal_user_id: p,
        idempotency_key: key,
        idempotency_clave: clave,
        idempotency_payload_hash: payloadHash,
        estado: 'provisoria',
        alta_en: now.toISOString(),
        provisoria_hasta: deadline(now).toISOString(),
        ...payload,
      };
      const sede = await tx.insertSede(altaBase);
      const sedeId = sede?.id;
      if (sedeId == null) throw new AltaSedeError(500, 'SEDE_SIN_ID', 'El repositorio no devolvió id de sede.');
      const canchas = Array.from({ length: payload.canchasPadbol }, (_, i) => ({
        sede_id: sedeId, nombre: `Cancha ${i + 1}`, deporte: 'padbol', estado: 'activa',
      }));
      await tx.insertCanchas({ sedeId, canchas });

      // El email del rol sale SÓLO del principal verificado; nunca del payload.
      const rol = { user_id: p, role: 'admin_club', alcance: 'sede', sede_id: sedeId };
      const principalEmail = principal && typeof principal === 'object' && typeof principal.email === 'string'
        ? principal.email.trim().toLowerCase() : '';
      if (principalEmail && emailOk(principalEmail)) rol.email = principalEmail;
      await tx.insertRol(rol);

      await tx.insertAuditoria({
        accion: 'alta_provisoria',
        principal: p,
        sede_id: sedeId,
        idempotency_key: key,
        payload_hash: payloadHash,
        provisoria_hasta: altaBase.provisoria_hasta,
        at: now.toISOString(),
      });
      return ok({ alta: publicAlta({ ...altaBase, ...sede, id: sedeId }, now), idempotente: false });
    });
  }

  async function getOwn(input = {}) {
    const principal = input.principal;
    const p = principalId(principal);
    if (!p) return fail(401, 'PRINCIPAL_REQUERIDO', 'Falta principal (JWT.id).');
    return repository.transaction(async (tx) => {
      const now = fecha(await repository.now());
      if (!now) return fail(503, 'RELOJ_INVALIDO', 'El reloj del repositorio no es válido.');
      const alta = await tx.findLatestByPrincipal(p);
      if (!alta) return fail(404, 'ALTA_NO_ENCONTRADA', 'No tenés un alta de sede.');
      const denied = await auth({ principal, action: 'getOwn', alta });
      if (denied) return denied;
      return ok({ alta: publicAlta(alta, now) });
    });
  }

  async function transicion({ principal, id, action, patchFinal }) {
    const p = principalId(principal);
    if (!p) return fail(401, 'PRINCIPAL_REQUERIDO', 'Falta principal (JWT.id).');
    if (id == null || String(id).trim() === '') return fail(400, 'ALTA_ID_REQUERIDA', 'Falta id de alta.');
    return repository.transaction(async (tx) => {
      requireTransitionWrites(tx);
      const alta = await tx.findByIdForUpdate(id);
      if (!alta) return fail(404, 'ALTA_NO_ENCONTRADA', 'Alta no encontrada.');
      const denied = await auth({ principal, action, alta });
      if (denied) return denied;
      // A transaction-start clock may be stale after a contended row lock.
      // Production repositories read the SAME client's wall clock only after
      // lock + authorization; keep old injected repositories compatible.
      const decision = typeof repository.decisionNow === 'function'
        ? await repository.decisionNow() : await repository.now();
      const now = decision == null ? null : fecha(decision);
      if (!now) return fail(503, 'RELOJ_INVALIDO', 'El reloj del repositorio no es válido.');
      if (action === 'approve' && vencida(alta, now)) {
        return fail(409, 'ALTA_VENCIDA', 'El alta provisoria venció y no se puede aprobar automáticamente.');
      }
      if (alta.estado !== 'provisoria') {
        return fail(409, 'ESTADO_NO_PERMITIDO', `La sede está en estado ${alta.estado}.`);
      }
      const patch = { ...patchFinal(now), actualizado_en: now.toISOString() };
      const actualizada = await tx.updateAlta(alta.id, patch);
      await tx.insertAuditoria({
        accion: action,
        principal: p,
        sede_id: alta.id,
        estado_anterior: alta.estado,
        estado_nuevo: patch.estado,
        at: now.toISOString(),
      });
      return ok({ alta: publicAlta({ ...alta, ...patch, ...(actualizada || {}) }, now) });
    });
  }

  return {
    crear,
    create: crear,
    crearAlta: crear,
    submit: crear,
    getOwn,
    approve({ principal, id } = {}) {
      return transicion({
        principal, id, action: 'approve',
        patchFinal: (now) => ({ estado: 'habilitada', habilitada_en: now.toISOString(), provisoria_hasta: null }),
      });
    },
    revoke({ principal, id, motivo = '' } = {}) {
      const motivoNorm = typeof motivo === 'string' ? motivo.trim().slice(0, 500) : '';
      return transicion({
        principal, id, action: 'revoke',
        // Una provisoria vencida SÍ puede revocarse; sólo approve rechaza vencimiento.
        patchFinal: (now) => ({ estado: 'revocada', revocada_en: now.toISOString(), motivo_revocacion: motivoNorm || null }),
      });
    },
    /** No hay método automático: habilitar siempre requiere approve explícito. */
    _noAutoHabilitar: true,
  };
}

export const createAltaSedeProvisoriaService = crearServicioAltaSede;
export default crearServicioAltaSede;
