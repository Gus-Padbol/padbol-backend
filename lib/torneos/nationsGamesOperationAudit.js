// Narrow tracked-Nations games-operation audit helpers. Called INSIDE the existing
// runGamesMutation leased transaction: lock the fresh DB grant + venue BEFORE the
// board lock (role -> venue -> board, after the existing global occupancy advisory
// lock), then append a static row AFTER the original commit_games_command_candidate
// SQL (which runs on the same client, no internal COMMIT) and BEFORE COMMIT.
// Static labels only — never score/history/aggregate/receipt/payload/private data.
'use strict';

import { appendSedeOperationAudit, auditSummary } from '../sedeOperationAudit.js';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail = (code, status = 403) => { throw Object.assign(new Error(code), { code, status }); };

const KIND_ACTION = { point: 'scoreboard:point', undo: 'scoreboard:undo', reset: 'scoreboard:reset', tiebreak: 'scoreboard:tiebreak' };

export function nationsGamesAuditAction(kind) {
  return KIND_ACTION[kind] ?? null;
}

/** Server-auth only: accion must match the kind and actor_id must equal the passed actorId. */
export function validateNationsGamesAuditContext(auditContext, kind, actorId) {
  if (!auditContext || typeof auditContext !== 'object' || Array.isArray(auditContext)) fail('NATIONS_AUDIT_CONTEXT_INVALID', 400);
  if (auditContext.actor_id !== actorId || !UUID.test(actorId)) fail('NATIONS_AUDIT_ACTOR_MISMATCH', 400);
  if (!nationsGamesAuditAction(kind) || auditContext.accion !== nationsGamesAuditAction(kind)) fail('NATIONS_AUDIT_ACTION_MISMATCH', 400);
  return true;
}

/** Read board venue (no lock) then lock role rows + venue BEFORE the board lock. */
export async function lockNationsGamesAuditScope(client, { actorId, scoreboardId }) {
  if (typeof actorId !== 'string' || !UUID.test(actorId)) fail('NATIONS_AUDIT_ACTOR_INVALID', 400);
  const board = (await client.query('SELECT sede_id FROM public.scoreboard_partidos WHERE id=$1', [scoreboardId])).rows[0];
  if (!board?.sede_id) fail('NATIONS_AUDIT_BOARD_MISSING', 404);
  const venueId = Number(board.sede_id);
  if (!Number.isSafeInteger(venueId) || venueId <= 0) fail('NATIONS_AUDIT_SEDE_INVALID',400);
  // Lock ALL actor rows FOR SHARE once; exactly one SA or own-club (null-safe).
  const grants = (await client.query('SELECT role,sede_id FROM public.user_roles WHERE user_id=$1 FOR SHARE', [actorId])).rows;
  if (grants.length !== 1) fail('NATIONS_AUDIT_ROLE_AMBIGUOUS');
  const g = grants[0];
  if ((g.role === 'super_admin' || (g.role === 'admin_club' && Number(g.sede_id) === venueId)) !== true) fail('NATIONS_AUDIT_ROLE_FORBIDDEN');
  const venue = (await client.query('SELECT id FROM public.sedes WHERE id=$1 FOR NO KEY UPDATE', [venueId])).rows[0];
  if (!venue) fail('NATIONS_AUDIT_SEDE_NOT_FOUND', 404);
  return { venueId, role: g.role };
}

export function revalidateNationsGamesVenue(row, venueId) {
  if (Number(row?.sede_id) !== venueId) fail('NATIONS_AUDIT_VENUE_MISMATCH');
}

/** Append the static audit on the caller's existing transaction (before COMMIT). */
export async function appendNationsGamesAudit(client, { venueId, actorId, actorName = null, role, accion }) {
  await appendSedeOperationAudit(client, {
    sedeId: venueId,
    actor: { id: actorId, name: typeof actorName === 'string' && actorName.trim() ? actorName.trim().slice(0, 200) : null, rol: role },
    accion,
    resumen: auditSummary(accion, []),
    revision: null,
  });
}
