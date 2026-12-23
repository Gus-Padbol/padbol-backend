// Narrowly scoped court (cancha) audit helpers. Reuses the authoritative
// generic audit append; adds only the court action actor re-lock that must run
// INSIDE the same transaction as the court write, before the venue lock, to
// keep lock-order coherent (role -> venue -> canchas) and reject ambiguous/
// revoked/foreign grants.
'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function canchaAuditActor(actor) {
  if (!actor || typeof actor.id !== 'string' || !UUID.test(actor.id)) return null;
  return { id: actor.id, name: typeof actor.name === 'string' && actor.name.trim() ? actor.name.trim().slice(0, 200) : null };
}

/** Re-read + lock the single fresh DB grant for the verified user id. */
export async function lockCanchaActor(client, { actorId }) {
  const { rows } = await client.query('select role,sede_id from public.user_roles where user_id=$1 for share', [actorId]);
  if (rows.length !== 1) throw Object.assign(new Error('CANCHA_ROLE_AMBIGUOUS'), { status: 403 });
  const role = rows[0];
  if (role.role !== 'super_admin' && role.role !== 'admin_club') throw Object.assign(new Error('CANCHA_ROLE_FORBIDDEN'), { status: 403 });
  return role;
}

export function courtAction(canchaId) {
  return canchaId == null ? 'cancha:create' : 'cancha:update';
}
