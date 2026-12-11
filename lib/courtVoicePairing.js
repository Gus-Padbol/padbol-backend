import { createHash, randomBytes, randomUUID } from 'node:crypto';

const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = value => createHash('sha256').update(value).digest('hex');
function court(sedeId, cancha) {
  if (![sedeId, cancha].every(x => Number.isSafeInteger(x) && x > 0)) throw fail(400, 'Invalid court');
}
function secret(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(value)) throw fail(400, 'Invalid pairing credential');
  return value;
}
function identity(principal) {
  if (!principal || typeof principal.id !== 'string' || !principal.id.trim() || principal.id.length > 200) throw fail(403, 'Principal required');
  return principal.id;
}

/** Not mounted. Host must provide its existing admin authorization and a
 * bounded rate limiter. Pairing codes and TV tokens are stored only as hashes.
 * No administrator credentials are returned to a display.
 */
export function createCourtVoicePairingService({ repository, authorize, rateLimit, sessionSeconds = 3600 }) {
  if (!repository || typeof authorize !== 'function' || typeof rateLimit !== 'function' ||
      !Number.isInteger(sessionSeconds) || sessionSeconds < 60 || sessionSeconds > 28800) {
    throw new TypeError('Repository, authorization, rate limiter and bounded session lifetime required');
  }
  async function admin(principal, sedeId, cancha) {
    court(sedeId, cancha);
    const owner = identity(principal);
    if (await authorize(principal, { sedeId, cancha, action: 'pair' }) !== true) throw fail(403, 'TV pairing denied');
    return owner;
  }
  return {
    async issue(principal, sedeId, cancha) {
      const owner = await admin(principal, sedeId, cancha);
      if (await rateLimit({ action: 'issue', principalId: owner, sedeId, cancha }) !== true) throw fail(429, 'Pairing rate limit');
      const code = randomBytes(12).toString('base64url');
      const row = await repository.issue({ codeHash: hash(code), sedeId, cancha, owner, ttlSeconds: 60 });
      return { pairingCode: code, expiresAt: row.expires_at, serverTime: row.server_time };
    },
    async exchange({ pairingCode, displayId } = {}, trustedClientId) {
      // This identifier must come from the host's trusted request metadata.
      if (typeof trustedClientId !== 'string' || !trustedClientId || trustedClientId.length > 200) throw fail(400, 'Trusted client identifier required');
      if (await rateLimit({ action: 'exchange', clientId: trustedClientId }) !== true) throw fail(429, 'Pairing rate limit');
      secret(pairingCode);
      if (typeof displayId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(displayId)) throw fail(400, 'Invalid display identifier');
      const tvToken = randomBytes(32).toString('base64url');
      const sessionId = randomUUID();
      const row = await repository.consume({ codeHash: hash(pairingCode), tokenHash: hash(tvToken), sessionId, displayId, ttlSeconds: sessionSeconds });
      if (!row) throw fail(409, 'Pairing expired or already used');
      return { tvToken, tokenType: 'Bearer', sedeId: Number(row.sede_id), cancha: Number(row.cancha),
        displayId, sessionId, principalId: `tv:${sessionId}`, principalRole: 'tv_speaker',
        scopes: ['read', 'speaker'], expiresAt: row.expires_at, serverTime: row.server_time };
    },
    async authenticate(tvToken) {
      secret(tvToken);
      const row = await repository.session(hash(tvToken));
      if (!row) throw fail(401, 'TV session expired or revoked');
      return { id: `tv:${row.id}`, role: 'tv_speaker', displayId: row.display_id,
        sedeId: Number(row.sede_id), cancha: Number(row.cancha), sessionId: row.id, sessionExpiresAt: row.expires_at };
    },
    async revoke(principal, sedeId, cancha, sessionId) {
      await admin(principal, sedeId, cancha);
      if (typeof sessionId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(sessionId)) throw fail(400, 'Invalid TV session');
      return { revoked: await repository.revoke({ sedeId, cancha, sessionId }) };
    },
  };
}

export function authorizePairedTv(principal, { sedeId, cancha, action }) {
  return principal?.role === 'tv_speaker' && principal.sedeId === sedeId && principal.cancha === cancha &&
    ['read', 'speaker'].includes(action);
}

/** Uses one DB statement to consume a code and create its TV session. A failed
 * INSERT rolls the consumption back. Revocation fences existing audio leases.
 * Tables are a proposal only; this module never creates them at runtime.
 */
export function createCourtVoicePairingRepository(pool) {
  return {
    async issue({ codeHash, sedeId, cancha, owner, ttlSeconds }) {
      const { rows } = await pool.query(`INSERT INTO court_voice_pairing(code_hash,sede_id,cancha,issued_by,expires_at)
        VALUES($1,$2,$3,$4,clock_timestamp()+$5*interval '1 second')
        RETURNING expires_at,clock_timestamp() AS server_time`, [codeHash, sedeId, cancha, owner, ttlSeconds]);
      return rows[0];
    },
    async consume({ codeHash, tokenHash, sessionId, displayId, ttlSeconds }) {
      const { rows } = await pool.query(`WITH consumed AS (
        UPDATE court_voice_pairing SET consumed_at=clock_timestamp()
        WHERE code_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()
        RETURNING sede_id,cancha
      ) INSERT INTO court_voice_tv_session(id,token_hash,sede_id,cancha,display_id,expires_at)
        SELECT $2,$3,sede_id,cancha,$4,clock_timestamp()+$5*interval '1 second' FROM consumed
        RETURNING sede_id,cancha,expires_at,clock_timestamp() AS server_time`, [codeHash, sessionId, tokenHash, displayId, ttlSeconds]);
      return rows[0] || null;
    },
    async session(tokenHash) {
      const { rows } = await pool.query(`SELECT id,sede_id,cancha,display_id,expires_at FROM court_voice_tv_session
        WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()`, [tokenHash]);
      return rows[0] || null;
    },
    async revoke({ sedeId, cancha, sessionId }) {
      const { rows } = await pool.query(`WITH revoked AS (
        UPDATE court_voice_tv_session SET revoked_at=clock_timestamp()
        WHERE id=$1 AND sede_id=$2 AND cancha=$3 AND revoked_at IS NULL RETURNING id
      ), fenced AS (
        UPDATE court_voice_lease SET expires_at=clock_timestamp(),fence=fence+1
        WHERE sede_id=$2 AND cancha=$3 AND principal_id IN (SELECT 'tv:' || id::text FROM revoked)
        RETURNING sede_id
      ) SELECT id,(SELECT count(*) FROM fenced) AS fenced_leases FROM revoked`, [sessionId, sedeId, cancha]);
      return rows.length === 1;
    },
  };
}
