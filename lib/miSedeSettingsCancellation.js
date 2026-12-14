import { miSedeSettingsEnabled } from './miSedeSettingsStore.js';
import { miSedeCancellationAllowed } from './miSedeSettings.js';
import { resolveReservaAccessContext } from './reservaAccess.js';

// Runs after canonical reservation authorization and before cancellation or any
// credit/reputation side effect. An operational admin may cancel; a player must
// satisfy the window captured at booking creation. Later venue edits must not
// change existing reservations. No email allowlist grants this exception.
export async function assertMiSedeCancellationPolicy({ user, reserva, hoursUntilStart, supabaseAdmin, fetchUserRoleRowForAuthUser, pgPool, env = process.env }) {
  if (!miSedeSettingsEnabled(env)) return;
  let policy;
  try {
    const snapshot = reserva.cancellation_policy_snapshot;
    if (snapshot == null) return; // Historical booking retains legacy eligibility.
    if (snapshot.version !== 1 || !Number.isInteger(snapshot.settings_revision) || snapshot.settings_revision < 0) throw new Error('Invalid cancellation snapshot');
    policy = snapshot.cancelacion;
    if (policy == null) return;
    let sedeId = Number(reserva.sede_id);
    if (!Number.isSafeInteger(sedeId) || sedeId <= 0) {
      const { data, error } = await supabaseAdmin.from('sedes').select('id').eq('nombre', reserva.sede).maybeSingle();
      if (error) throw error;
      sedeId = Number(data?.id);
    }
    if (!Number.isSafeInteger(sedeId) || sedeId <= 0) throw new Error('Venue unresolved');
    // Validate even when the actor is an admin; corrupted policy is unavailable.
    const allowed = miSedeCancellationAllowed(policy, hoursUntilStart);
    // The persisted venue ID is authoritative. Do not grant an operational
    // exception through the legacy name fallback for a different venue ID.
    const access = await resolveReservaAccessContext(user, { ...reserva, sede_id: sedeId }, {
      fetchUserRoleRowForAuthUser, legacySuperAdminEmails: [],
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
