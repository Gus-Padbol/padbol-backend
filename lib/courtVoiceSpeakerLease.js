const fail = (status, code) => Object.assign(new Error(code), { status, code });
const tokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Read-only assertion against the existing court_voice_lease row.
 * It does not create, renew, release or otherwise mutate the lease.
 * The route must call this before synthesis/cache/transport.
 */
export function createCourtVoiceSpeakerLease({ pool } = {}) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('court voice pool required');

  return Object.freeze({
    async assertSpeakerLease({ principal, sedeId, cancha, token, fence } = {}) {
      if (!principal || principal.role !== 'tv_speaker' || typeof principal.id !== 'string' || !principal.id.trim()) {
        throw fail(403, 'COURT_VOICE_SPEAKER_REQUIRED');
      }
      if (!Number.isSafeInteger(sedeId) || sedeId < 1 || !Number.isSafeInteger(cancha) || cancha < 1) {
        throw fail(400, 'COURT_VOICE_COURT_INVALID');
      }
      if (typeof token !== 'string' || !tokenPattern.test(token)) throw fail(403, 'COURT_VOICE_LEASE_REQUIRED');
      if (!Number.isSafeInteger(fence) || fence < 1) throw fail(403, 'COURT_VOICE_LEASE_REQUIRED');

      let rows;
      try {
        ({ rows } = await pool.query(
          `SELECT 1 AS ok FROM public.court_voice_lease
             WHERE sede_id = $1 AND cancha = $2 AND token = $3 AND fence = $4
               AND principal_id = $5 AND expires_at > clock_timestamp()
             LIMIT 1`,
          [sedeId, cancha, token, fence, principal.id],
        ));
      } catch {
        throw fail(503, 'COURT_VOICE_LEASE_UNAVAILABLE');
      }
      if (!Array.isArray(rows) || !rows[0]) throw fail(409, 'COURT_VOICE_LEASE_EXPIRED');
      return true;
    },
  });
}
