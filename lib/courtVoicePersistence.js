import { randomUUID } from 'node:crypto';

const fail = (status, message) => Object.assign(new Error(message), { status });
function court(sedeId, cancha) {
  if (!Number.isSafeInteger(sedeId) || sedeId < 1 || !Number.isSafeInteger(cancha) || cancha < 1) throw fail(400, 'Invalid court');
  return [sedeId, cancha];
}
function principalId(value) {
  const id = typeof value === 'string' ? value : value?.id || value?.sub;
  if (typeof id !== 'string' || !id.trim() || id.length > 200 || /[\x00-\x1f]/.test(id)) throw fail(403, 'Voice principal required');
  return id;
}
function ttl(value) { if (!Number.isInteger(value) || value < 5 || value > 30) throw fail(400, 'Invalid lease TTL'); return value; }
function fence(value) { if (!Number.isSafeInteger(value) || value < 1) throw fail(400, 'Invalid lease fence'); return value; }
function speaker(principal) {
  const id = principalId(principal);
  const role = principal?.principalRole || principal?.role;
  if (!['tv_speaker', 'admin_sede', 'admin_club', 'super_admin'].includes(role)) throw fail(403, 'Speaker principal role required');
  const sessionExpiresAt = principal.sessionExpiresAt == null ? null : new Date(principal.sessionExpiresAt);
  if (role === 'tv_speaker' && (!sessionExpiresAt || !Number.isFinite(sessionExpiresAt.getTime()))) throw fail(403,'TV session expiry required');
  return { id, role: role === 'admin_club' ? 'admin_sede' : role, sessionExpiresAt: sessionExpiresAt?.toISOString() || null };
}
function grantPayload(row, principal, sedeId, cancha) {
  const identity = speaker(principal);
  const epoch = Number(row.fence);
  const date = value => { const time = new Date(value); if (value == null || !Number.isFinite(time.getTime())) throw fail(503,'Invalid stored lease'); return time.toISOString(); };
  const serverTime = date(row.server_time), expiresAt = date(row.expires_at);
  const remaining = new Date(expiresAt) - new Date(serverTime);
  if (!Number.isSafeInteger(epoch) || epoch < 1 || row.principal_id !== identity.id || typeof row.token !== 'string' || remaining < 4000) throw fail(409,'Court speaker lease unavailable');
  if (identity.sessionExpiresAt && (new Date(expiresAt) > new Date(identity.sessionExpiresAt) ||
      new Date(date(row.max_expires_at)) > new Date(identity.sessionExpiresAt))) throw fail(409,'Lease exceeds TV session');
  return { ok: true, lease: { sedeId, cancha, token: row.token, fence: epoch,
    principalId: identity.id, principalRole: identity.role, serverTime, expiresAt,
    issuedAt: date(row.issued_at), maxExpiresAt: date(row.max_expires_at),
    renewAfterSeconds: Math.max(2,Math.floor((remaining - 2000)/2000)) } };
}
const returningLease = 'token,expires_at,principal_id,fence,issued_at,max_expires_at,clock_timestamp() AS server_time';
function configuration(value) {
  const { activo, idioma, voz, tanteo, avisos } = value || {};
  if (![activo, tanteo, avisos].every(x => typeof x === 'boolean') || !['es-AR', 'en'].includes(idioma) || !['tomasa', 'tomas', 'heart', 'guy'].includes(voz)) throw fail(400, 'Invalid voice configuration');
  return { activo, idioma, voz, tanteo, avisos };
}

/** Uses the existing server pg pool. No connection, schema creation or endpoint
 * is performed at import time. All lease decisions use database time and a
 * single conditional statement, including acquisition under contention.
 */
export function createCourtVoiceRepository(pool) {
  return {
    async getConfig(sedeId, cancha) {
      const { rows } = await pool.query('SELECT config, revision FROM court_voice_state WHERE sede_id=$1 AND cancha=$2', court(sedeId, cancha));
      return rows[0] || null;
    },
    async saveConfig(sedeId, cancha, value, revision) {
      const key = court(sedeId, cancha); const config = configuration(value);
      if (!Number.isSafeInteger(revision) || revision < 0) throw fail(400, 'Invalid revision');
      // Revision zero is creation only; stale clients cannot overwrite changes.
      const result = revision === 0
        ? await pool.query(`INSERT INTO court_voice_state(sede_id,cancha,config,revision)
            VALUES($1,$2,$3::jsonb,1) ON CONFLICT(sede_id,cancha) DO NOTHING
            RETURNING config,revision`, [...key, JSON.stringify(config)])
        : await pool.query(`UPDATE court_voice_state SET config=$3::jsonb,revision=revision+1
            WHERE sede_id=$1 AND cancha=$2 AND revision=$4 RETURNING config,revision`, [...key, JSON.stringify(config), revision]);
      if (result.rows[0]) return result.rows[0];
      throw fail(409, 'Voice configuration changed; refresh');
    },
    async acquire(sedeId, cancha, ttlSeconds, principal, sessionExpiresAt = null) {
      const key = court(sedeId, cancha); const token = randomUUID();
      const { rows } = await pool.query(`INSERT INTO court_voice_lease
        (sede_id,cancha,token,expires_at,principal_id,fence,issued_at,max_expires_at)
        SELECT $1,$2,$3,LEAST(clock_timestamp()+$4*interval '1 second',COALESCE($6::timestamptz,clock_timestamp()+interval '15 minutes')),$5,1,clock_timestamp(),LEAST(clock_timestamp()+interval '15 minutes',COALESCE($6::timestamptz,clock_timestamp()+interval '15 minutes'))
        WHERE $6::timestamptz IS NULL OR $6::timestamptz>clock_timestamp()+interval '4 seconds'
        ON CONFLICT(sede_id,cancha) DO UPDATE SET token=EXCLUDED.token,expires_at=EXCLUDED.expires_at,
          principal_id=EXCLUDED.principal_id,fence=court_voice_lease.fence+1,
          issued_at=EXCLUDED.issued_at,max_expires_at=EXCLUDED.max_expires_at
        WHERE court_voice_lease.expires_at<=clock_timestamp()
        RETURNING ${returningLease}`, [...key, token, ttl(ttlSeconds), principalId(principal), sessionExpiresAt]);
      return rows[0] || null;
    },
    async renew(sedeId, cancha, token, ttlSeconds, principal, leaseFence) {
      const { rows } = await pool.query(`UPDATE court_voice_lease SET expires_at=LEAST(
          clock_timestamp()+$4*interval '1 second',max_expires_at)
        WHERE sede_id=$1 AND cancha=$2 AND token=$3 AND expires_at>clock_timestamp()
          AND principal_id=$5 AND fence=$6 AND max_expires_at>clock_timestamp()
        RETURNING ${returningLease}`, [...court(sedeId, cancha), token, ttl(ttlSeconds), principalId(principal), fence(leaseFence)]);
      return rows[0] || null;
    },
    async release(sedeId, cancha, token, principal, leaseFence) {
      // Retain the row: deleting it would reset the fence on the next acquire.
      const { rowCount } = await pool.query(`UPDATE court_voice_lease SET expires_at=clock_timestamp(),fence=fence+1
        WHERE sede_id=$1 AND cancha=$2 AND token=$3 AND principal_id=$4 AND fence=$5
          AND expires_at>clock_timestamp()`, [...court(sedeId, cancha), token, principalId(principal), fence(leaseFence)]);
      return rowCount === 1;
    },
  };
}

/** authorize is mandatory and must validate current server-side venue access.
 * Never bind a public display URL to this port without authenticated pairing.
 */
export function createCourtVoiceControlService({ repository, authorize, ttlSeconds = 15 }) {
  if (!repository || typeof authorize !== 'function' || !Number.isInteger(ttlSeconds) || ttlSeconds < 5 || ttlSeconds > 30) throw new TypeError('Repository, authorization and bounded TTL required');
  async function guard(principal, sedeId, cancha, action) {
    court(sedeId, cancha);
    if (!principal || await authorize(principal, { sedeId, cancha, action }) !== true) throw fail(403, 'Voice access denied');
  }
  function token(value) { if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) throw fail(400, 'Invalid lease token'); return value; }
  return {
    async getConfig(p, s, c) { await guard(p,s,c,'read'); return repository.getConfig(s,c); },
    async saveConfig(p,s,c,v,r) { await guard(p,s,c,'configure'); return repository.saveConfig(s,c,configuration(v),r); },
    async acquire(p,s,c) { await guard(p,s,c,'speaker'); const owner=speaker(p); const lease=await repository.acquire(s,c,ttlSeconds,owner.id,owner.sessionExpiresAt); if (!lease) throw fail(409,'Court speaker already leased'); return grantPayload(lease,p,s,c); },
    async renew(p,s,c,t,f) { await guard(p,s,c,'speaker'); speaker(p); const lease=await repository.renew(s,c,token(t),ttlSeconds,principalId(p),fence(f)); if (!lease) throw fail(409,'Court speaker lease expired or replaced'); return grantPayload(lease,p,s,c); },
    async release(p,s,c,t,f) { await guard(p,s,c,'speaker'); const released = await repository.release(s,c,token(t),principalId(p),fence(f)); if (!released) throw fail(409,'Court speaker lease expired or replaced'); return true; },
  };
}
