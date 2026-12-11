import { createHash } from 'node:crypto';

const bounded = (value, max) => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const SQL = `WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS now)
  INSERT INTO public.court_voice_rate_limit AS current (rate_key,window_start,attempts)
  SELECT $1,clock.now,1 FROM clock
  ON CONFLICT (rate_key) DO UPDATE SET
    window_start = CASE WHEN current.window_start <= (SELECT now FROM clock)-$2*interval '1 second'
      THEN (SELECT now FROM clock) ELSE current.window_start END,
    attempts = CASE WHEN current.window_start <= (SELECT now FROM clock)-$2*interval '1 second'
      THEN 1 ELSE LEAST(current.attempts+1,$3+1) END
  RETURNING attempts <= $3 AS allowed`;

/** DB-backed fixed-window limit. Table/grants are provisioned separately.
 * One atomic statement per attempt; only SHA-256 identities are persisted.
 * Invalid requests or infrastructure failures deny without leaking SQL/IDs.
 */
export function createCourtVoiceRateLimit({ pool, windowSeconds = 60, issueLimit = 5, exchangeLimit = 30 } = {}) {
  if (typeof pool?.query !== 'function' || !positive(windowSeconds) || windowSeconds > 3600 ||
      !positive(issueLimit) || issueLimit > 100 || !positive(exchangeLimit) || exchangeLimit > 1000) {
    throw new TypeError('PostgreSQL and bounded court voice rate limits required');
  }
  return async function rateLimit(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    let identity, limit;
    if (input.action === 'issue' && bounded(input.principalId, 200) && positive(input.sedeId) && positive(input.cancha)) {
      identity = ['court-voice-limit-v1','issue',input.principalId,input.sedeId,input.cancha]; limit = issueLimit;
    } else if (input.action === 'exchange' && bounded(input.clientId, 200)) {
      identity = ['court-voice-limit-v1','exchange',input.clientId]; limit = exchangeLimit;
    } else return false;
    const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    try {
      const { rows } = await pool.query(SQL, [key, windowSeconds, limit]);
      return rows?.length === 1 && rows[0].allowed === true;
    } catch { return false; }
  };
}
