import { normalizeEmail, normalizePhone } from './crmContact.js';
import { readManualLead } from './crmManualLead.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_KEYS = new Set(['name', 'email', 'phone', 'company', 'country', 'city', 'contactOnly']);
const CONTACT_KEYS = ['name', 'email', 'phone', 'company', 'country', 'city'];
const MAX_LENGTH = {name:160,email:254,phone:32,company:160,country:120,city:120};

const FIELD_MAP = {
  name: 'Nombre',
  email: 'Correo',
  phone: 'Teléfono',
  company: 'Empresa, club o sede',
  country: 'País',
  city: 'Ciudad',
};

const fail = (status, code, message = code) => Object.assign(new Error(message), { status, code });

function validatePayload(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fail(400, 'MANUAL_INVALID', 'Datos de contacto inválidos.');
  }
  if (input.contactOnly !== true) {
    throw fail(400, 'MANUAL_INVALID', 'Flag contactOnly requerido.');
  }
  const keys = Object.keys(input);
  for (const key of keys) {
    if (!ALLOWED_KEYS.has(key)) {
      throw fail(400, 'MANUAL_INVALID_FIELD', `Campo no permitido: ${key}`);
    }
  }
  const hasContact = CONTACT_KEYS.some(k => input[k] !== undefined);
  if (!hasContact) {
    throw fail(400, 'MANUAL_CONTACT_REQUIRED', 'Enviá al menos un campo de contacto.');
  }
  for (const key of CONTACT_KEYS) {
    if (input[key] !== undefined && input[key] !== null && typeof input[key] !== 'string') {
      throw fail(400, 'MANUAL_INVALID_FIELD', `Tipo inválido para ${key}.`);
    }
    if (typeof input[key] === 'string' && input[key].trim().length > MAX_LENGTH[key]) {
      throw fail(400, 'MANUAL_INVALID_FIELD', `El campo ${key} supera el largo permitido.`);
    }
  }
  const result = {};
  if (input.name !== undefined) result.name = String(input.name ?? '').trim().slice(0, 160);
  if (input.email !== undefined) {
    const raw = String(input.email ?? '').trim().slice(0, 254);
    if (raw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) throw fail(400, 'MANUAL_INVALID_EMAIL', 'Ingresá un correo válido.');
    result.email = normalizeEmail(raw);
    if (raw && !result.email) throw fail(400, 'MANUAL_INVALID_EMAIL', 'Ingresá un correo completo.');
  }
  if (input.phone !== undefined) {
    const raw = String(input.phone ?? '').trim().slice(0, 32);
    if (raw && !/^\+?[0-9 ().-]+$/.test(raw)) throw fail(400, 'MANUAL_INVALID_PHONE', 'Ingresá un teléfono válido.');
    result.phone = normalizePhone(raw);
    if (raw && !result.phone) throw fail(400, 'MANUAL_INVALID_PHONE', 'El teléfono debe tener entre 8 y 15 dígitos.');
  }
  if (input.company !== undefined) result.company = String(input.company ?? '').trim().slice(0, 160);
  if (input.country !== undefined) result.country = String(input.country ?? '').trim().slice(0, 120);
  if (input.city !== undefined) result.city = String(input.city ?? '').trim().slice(0, 120);
  return result;
}

function validateQualificationData(qd) {
  if (qd === null || qd === undefined) return {};
  if (typeof qd !== 'object' || Array.isArray(qd)) {
    throw fail(500, 'MANUAL_DATA_CORRUPT', 'qualification_data corrupto.');
  }
  if (qd.manual !== undefined && qd.manual !== null) {
    if (typeof qd.manual !== 'object' || Array.isArray(qd.manual)) {
      throw fail(500, 'MANUAL_DATA_CORRUPT', 'qualification_data.manual corrupto.');
    }
  }
  if (qd.form_submission !== undefined && qd.form_submission !== null) {
    if (typeof qd.form_submission !== 'object' || Array.isArray(qd.form_submission)) {
      throw fail(500, 'MANUAL_DATA_CORRUPT', 'qualification_data.form_submission corrupto.');
    }
    if (qd.form_submission.fields !== undefined && qd.form_submission.fields !== null) {
      if (typeof qd.form_submission.fields !== 'object' || Array.isArray(qd.form_submission.fields)) {
        throw fail(500, 'MANUAL_DATA_CORRUPT', 'qualification_data.form_submission.fields corrupto.');
      }
    }
  }
  return qd;
}

export async function updateManualLeadContactOnly(pool, db, ctx, id, input) {
  if (!UUID.test(String(id || ''))) throw fail(404, 'MANUAL_NOT_FOUND', 'Ficha no encontrada.');
  const fields = validatePayload(input);

  if (!ctx || !UUID.test(String(ctx.actor || ''))) {
    throw fail(403, 'MANUAL_UNAUTHORIZED', 'Identidad del actor inválida.');
  }
  if (typeof ctx.superadmin !== 'boolean') {
    throw fail(403, 'MANUAL_UNAUTHORIZED', 'Permiso de superadmin inválido.');
  }

  if (!pool || typeof pool.connect !== 'function') {
    throw fail(503, 'MANUAL_POOL_UNAVAILABLE', 'Servicio de base de datos no disponible.');
  }

  let client;
  try { client = await pool.connect(); }
  catch { throw fail(503, 'MANUAL_POOL_UNAVAILABLE', 'Servicio de base de datos no disponible.'); }
  try {
    await client.query('BEGIN');

    const { rows: convRows } = await client.query(
      'SELECT id, contact_id, origin, qualification_data FROM public.crm_conversations WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (!convRows.length || convRows[0].origin !== 'manual') {
      throw fail(404, 'MANUAL_NOT_FOUND', 'Ficha no encontrada.');
    }
    const conv = convRows[0];

    const { rows: caseRows } = await client.query(
      'SELECT conversation_id, assigned_user_id FROM public.crm_commercial_form_cases WHERE conversation_id = $1 FOR UPDATE',
      [id]
    );
    if (!caseRows.length) {
      throw fail(404, 'MANUAL_NOT_FOUND', 'Ficha no encontrada.');
    }
    const formCase = caseRows[0];

    const { rows: contactRows } = await client.query(
      'SELECT id, nombre, email_normalized, phone_normalized FROM public.crm_contacts WHERE id = $1 FOR UPDATE',
      [conv.contact_id]
    );
    if (!contactRows.length) {
      throw fail(404, 'MANUAL_NOT_FOUND', 'Contacto no encontrado.');
    }
    const contact = contactRows[0];

    const { rows: allowedRows } = await client.query(
      'SELECT public.crm_commercial_team_case_allowed($1, $2, $3) AS allowed',
      [ctx.actor, ctx.superadmin, formCase.assigned_user_id]
    );
    if (allowedRows[0]?.allowed !== true) {
      throw fail(404, 'MANUAL_NOT_FOUND', 'Ficha no encontrada.');
    }

    const qd = validateQualificationData(conv.qualification_data);

    const mergedEmail = fields.email !== undefined ? fields.email : contact.email_normalized;
    const mergedPhone = fields.phone !== undefined ? fields.phone : contact.phone_normalized;
    if (!mergedEmail && !mergedPhone) {
      throw fail(400, 'MANUAL_CONTACT_REQUIRED', 'El contacto debe conservar al menos un correo o teléfono.');
    }

    if (fields.email !== undefined && fields.email !== null && fields.email !== contact.email_normalized) {
      const { rows: dupEmail } = await client.query(
        'SELECT id FROM public.crm_contacts WHERE email_normalized = $1 AND id != $2',
        [fields.email, contact.id]
      );
      if (dupEmail.length) {
        throw fail(409, 'MANUAL_IDENTITY_CONFLICT', 'El correo ya pertenece a otra ficha.');
      }
    }

    if (fields.phone !== undefined && fields.phone !== null && fields.phone !== contact.phone_normalized) {
      const { rows: dupPhone } = await client.query(
        'SELECT id FROM public.crm_contacts WHERE phone_normalized = $1 AND id != $2',
        [fields.phone, contact.id]
      );
      if (dupPhone.length) {
        throw fail(409, 'MANUAL_IDENTITY_CONFLICT', 'El teléfono ya pertenece a otra ficha.');
      }
    }

    const contactSets = [];
    const contactParams = [];
    let paramIdx = 1;
    if (fields.name !== undefined) {
      contactSets.push(`nombre = $${paramIdx++}`);
      contactParams.push(fields.name || null);
    }
    if (fields.email !== undefined) {
      contactSets.push(`email_normalized = $${paramIdx++}`);
      contactParams.push(fields.email);
    }
    if (fields.phone !== undefined) {
      contactSets.push(`phone_normalized = $${paramIdx++}`);
      contactParams.push(fields.phone);
    }
    if (contactSets.length) {
      contactSets.push(`updated_at = $${paramIdx++}`);
      contactParams.push(new Date().toISOString());
      contactParams.push(contact.id);
      const { rows: updatedRows } = await client.query(
        `UPDATE public.crm_contacts SET ${contactSets.join(', ')} WHERE id = $${paramIdx} RETURNING id`,
        contactParams
      );
      if (updatedRows.length !== 1) {
        throw fail(500, 'MANUAL_UPDATE_FAILED', 'No se actualizó exactamente un contacto.');
      }
    }

    const manualPatch = {};
    if (fields.company !== undefined) manualPatch.company = fields.company || null;
    if (fields.country !== undefined) manualPatch.country = fields.country || null;
    if (fields.city !== undefined) manualPatch.city = fields.city || null;
    manualPatch.updated_by = ctx.email || null;
    manualPatch.updated_at = new Date().toISOString();

    const formFieldPatch = {};
    for (const key of Object.keys(fields)) {
      const formKey = FIELD_MAP[key];
      if (!formKey) continue;
      if (key === 'phone') {
        formFieldPatch[formKey] = fields.phone ? `+${fields.phone}` : null;
      } else {
        formFieldPatch[formKey] = fields[key] || null;
      }
    }

    const newManual = { ...(qd.manual || {}), ...manualPatch };
    const existingFields = qd.form_submission?.fields || {};
    const newFields = { ...existingFields, ...formFieldPatch };
    const newQd = {
      ...qd,
      manual: newManual,
      form_submission: { ...(qd.form_submission || {}), fields: newFields },
    };

    const { rows: convUpdated } = await client.query(
      'UPDATE public.crm_conversations SET qualification_data = $1, updated_at = $2 WHERE id = $3 RETURNING id',
      [JSON.stringify(newQd), new Date().toISOString(), id]
    );
    if (convUpdated.length !== 1) {
      throw fail(500, 'MANUAL_UPDATE_FAILED', 'No se actualizó exactamente una conversación.');
    }

    const { rows: advisorRows } = await client.query(
      "SELECT to_jsonb(advisor)->>'name' AS name, advisor.email FROM public.crm_commercial_advisors AS advisor WHERE user_id = $1",
      [ctx.actor]
    );
    const actorDisplayName = [advisorRows[0]?.name, advisorRows[0]?.email, ctx.email, ctx.actor]
      .map(value => String(value || '').trim()).find(Boolean).slice(0,160);

    const editedLabels = Object.keys(fields).map(k => FIELD_MAP[k]).filter(Boolean).join(', ');
    const activitySummary = `${actorDisplayName} editó: ${editedLabels}`;
    const activityAuthor = 'system:contact-edit:' + ctx.actor;

    const { rows: activityRows } = await client.query(
      'INSERT INTO public.crm_activities (contact_id, conversation_id, activity_type, summary, author) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [contact.id, id, 'note', activitySummary, activityAuthor]
    );
    if (activityRows.length !== 1 || !UUID.test(String(activityRows[0]?.id || ''))) {
      throw fail(500, 'MANUAL_UPDATE_FAILED', 'No se insertó exactamente una nota de historial.');
    }

    const auditDetails = { contact_id: contact.id, fields_updated: Object.keys(fields), activity_id: activityRows[0].id };
    await client.query(
      'INSERT INTO public.crm_commercial_team_audit (actor_id, action, subject_id, details) VALUES ($1, $2, $3, $4)',
      [ctx.actor, 'manual_lead_contact_updated', id, JSON.stringify(auditDetails)]
    );

    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* already rolled back or connection lost */ }
    if (err.code === '23505') {
      throw fail(409, 'MANUAL_IDENTITY_CONFLICT', 'El correo o teléfono ya pertenece a otra ficha.');
    }
    if (typeof err?.status === 'number' && String(err?.code || '').startsWith('MANUAL_')) throw err;
    throw fail(503, 'MANUAL_UPDATE_FAILED', 'No se pudo confirmar el cambio. Verificá la ficha antes de reintentar.');
  } finally {
    client.release();
  }

  try {
    return await readManualLead(db, ctx, id);
  } catch {
    throw fail(503, 'MANUAL_READBACK_FAILED', 'La ficha se actualizó pero no se pudo releer. Recargá la página.');
  }
}
