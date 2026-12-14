import { miSedeSettingsEnabled } from './miSedeSettingsStore.js';
import { miSedeCancellationAllowed } from './miSedeSettings.js';
import { resolveReservaAccessContext } from './reservaAccess.js';

// Runs after canonical reservation authorization and before cancellation or any
// credit/reputation side effect. An operational admin may cancel; a player must
// satisfy the venue's saved window. No email allowlist grants this exception.
export async function assertMiSedeCancellationPolicy({ user, reserva, hoursUntilStart, supabaseAdmin, fetchUserRoleRowForAuthUser, pgPool, env = process.env }) {
  if (!miSedeSettingsEnabled(env)) return;
  let policy;
  try {
    let sedeId = Number(reserva.sede_id);
    if (!Number.isSafeInteger(sedeId) || sedeId <= 0) {
      const { data, error } = await supabaseAdmin.from('sedes').select('id').eq('nombre', reserva.sede).maybeSingle();
      if (error) throw error;
      sedeId = Number(data?.id);
    }
    if (!Number.isSafeInteger(sedeId) || sedeId <= 0) throw new Error('Venue unresolved');
    const { data, error } = await supabaseAdmin.from('sedes_mi_sede_settings').select('revision,settings').eq('sede_id', sedeId).maybeSingle();
    if (error) throw error;
    if (!data) return;
    if (!Number.isInteger(data.revision) || data.revision <= 0 || !data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) throw new Error('Invalid stored settings');
    policy = data.settings.cancelacion;
    if (policy == null) return;
    // Validate even when the actor is an admin; corrupted policy is unavailable.
    const allowed = miSedeCancellationAllowed(policy, hoursUntilStart);
    const access = await resolveReservaAccessContext(user, { ...reserva, sede_id: sedeId }, {
      fetchUserRoleRowForAuthUser, supabaseAdmin, pgPool, legacySuperAdminEmails: [],
    });
    if (!access.access) throw Object.assign(new Error('No tienes permiso para esta reserva'), { status: 403, code: 'MI_SEDE_CANCELLATION_FORBIDDEN' });
    if (access.access === 'admin' || allowed) return;
  } catch (cause) {
    if (cause.code === 'MI_SEDE_CANCELLATION_FORBIDDEN') throw cause;
    throw Object.assign(new Error('No se pudieron confirmar las condiciones de cancelación'), { status: 503, code: 'MI_SEDE_CANCELLATION_UNAVAILABLE', cause });
  }
  throw Object.assign(new Error(policy.activo ? `La sede requiere cancelar con al menos ${policy.horas} horas de anticipación` : 'La sede no permite la cancelación por el jugador'), {
    status: 409, code: 'MI_SEDE_CANCELLATION_WINDOW_CLOSED',
  });
}
