import { authorizePairedTv } from './courtVoicePairing.js';

/** The panel can configure/read; a paired TV can read/play only its own court.
 * authorizeAdmin must use the host's current server-side venue role lookup.
 * No email, display URL or editable user metadata grants access here.
 */
export function createCourtVoiceAuthorization({ authorizeAdmin }) {
  if (typeof authorizeAdmin !== 'function') throw new TypeError('Host venue authorization required');
  return async (principal, scope) => {
    if (!principal || typeof principal.id !== 'string' || !principal.id.trim() || !scope ||
        !Number.isSafeInteger(scope.sedeId) || scope.sedeId < 1 ||
        !Number.isSafeInteger(scope.cancha) || scope.cancha < 1) return false;
    if (principal.role === 'tv_speaker') return authorizePairedTv(principal, scope);
    // Public/admin panels are never the speaker host, even if the injected
    // venue authorization function would otherwise permit every operation.
    if (!['read', 'configure', 'pair'].includes(scope.action)) return false;
    if (!['admin_club', 'admin_nacional', 'admin_cadena', 'super_admin'].includes(principal.role)) return false;
    return await authorizeAdmin(principal, scope) === true;
  };
}
