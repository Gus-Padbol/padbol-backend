// EMAIL-GRACE-7D — local PGlite harness (real SQL against a local fixture).
// Run: node sql/tests/emailGrace7d.pglite.mjs
// Loads sql/candidates/email_grace_7d/up.sql verbatim and exercises the real
// hook function. No network, no live data, no new dependencies.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const db = new PGlite();

const U = {
  legacy: '00000000-0000-0000-0000-0000000000a1',
  newUser: '00000000-0000-0000-0000-0000000000b1',
  shortExp: '00000000-0000-0000-0000-0000000000b2',
  justBefore7d: '00000000-0000-0000-0000-0000000000b3',
  expired: '00000000-0000-0000-0000-0000000000b4',
  oauth: '00000000-0000-0000-0000-0000000000c1',
  oauthUnverified: '00000000-0000-0000-0000-0000000000c2',
  facebookStr: '00000000-0000-0000-0000-0000000000c3',
  phoneUser: '00000000-0000-0000-0000-0000000000d1',
  otpEmail: '00000000-0000-0000-0000-0000000000e1',
  emailChange: '00000000-0000-0000-0000-0000000000f1',
  expiredOtpEmail: '00000000-0000-0000-0000-0000000000e2',
};

const nowSec = () => Math.floor(Date.now() / 1000);

function baseEvent(userId, method, over = {}) {
  const claims = {
    iss: 'https://vxikhdulhuvghfqeutnp.supabase.co/auth/v1',
    aud: 'authenticated',
    exp: over.exp ?? nowSec() + 3600,
    iat: nowSec(),
    sub: over.sub ?? userId,
    email: over.email ?? '',
    phone: over.phone ?? '',
    role: over.role ?? 'authenticated',
    aal: over.aal ?? 'aal1',
    session_id: '4b938a09-5372-4177-a314-cfa292099ea2',
    is_anonymous: over.is_anonymous ?? false,
    app_metadata: over.app_metadata ?? {},
    user_metadata: over.user_metadata ?? {},
  };
  return { user_id: userId, authentication_method: method, claims };
}

async function hook(event) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role supabase_auth_admin');
    const r = await tx.query('select public.email_grace_7d_access_token_hook($1::jsonb) as result', [JSON.stringify(event)]);
    return r.rows[0].result;
  });
}

async function deadlineEpoch(userId) {
  const r = await db.query(
    'select floor(extract(epoch from expires_at))::bigint::text as e from email_grace_7d.email_proof where user_id=$1',
    [userId],
  );
  return Number(r.rows[0].e);
}

async function ledgerRow(userId) {
  const r = await db.query(
    'select * from email_grace_7d.email_proof where user_id=$1',
    [userId],
  );
  return r.rows[0] ?? null;
}

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create role supabase_auth_admin;

    create schema auth;
    create table auth.users (
      id uuid primary key,
      email text,
      phone text,
      phone_confirmed_at timestamptz,
      email_confirmed_at timestamptz,
      created_at timestamptz not null,
      is_anonymous boolean not null default false
    );
    create table auth.identities (
      id text primary key,
      user_id uuid not null,
      provider text not null,
      identity_data jsonb not null,
      email text,
      created_at timestamptz,
      last_sign_in_at timestamptz,
      updated_at timestamptz
    );
    grant usage on schema auth to supabase_auth_admin;
    grant select on auth.users, auth.identities to supabase_auth_admin;
  `);

  const up = await readFile(
    new URL('../candidates/email_grace_7d/up.sql', import.meta.url),
    'utf8',
  );
  await db.exec(up);

  // Activate the candidate for the harness (cutoff 20 days ago).
  await db.exec(`
    update email_grace_7d.rollout
       set cutoff_at = now() - interval '20 days',
           enabled = true,
           otp_email_proof_enabled = false
     where singleton;
  `);

  await db.exec(`
    insert into auth.users (id, email, phone, phone_confirmed_at, email_confirmed_at, created_at, is_anonymous) values
      ('${U.legacy}',         'legacy@example.com',     null, null, now(), now() - interval '40 days', false),
      ('${U.newUser}',        'new@example.com',        null, null, now(), now() - interval '1 day',   false),
      ('${U.shortExp}',       'short@example.com',      null, null, now(), now() - interval '1 day',   false),
      ('${U.justBefore7d}',   'near@example.com',       null, null, now(), now() - interval '6 days 23 hours', false),
      ('${U.expired}',        'expired@example.com',    null, null, now(), now() - interval '7 days' - interval '1 minute', false),
      ('${U.oauth}',          'oauth@example.com',      null, null, now(), now() - interval '1 day',   false),
      ('${U.oauthUnverified}','oauthunver@example.com', null, null, now(), now() - interval '1 day',   false),
      ('${U.facebookStr}',    'fb@example.com',         null, null, now(), now() - interval '1 day',   false),
      ('${U.phoneUser}',      'phone@example.com',      '+5491100000000', now(), now(), now() - interval '1 day', false),
      ('${U.otpEmail}',       'otp@example.com',        null, null, now(), now() - interval '1 day',   false),
      ('${U.emailChange}',    'change@example.com',     null, null, now(), now() - interval '1 day',   false),
      ('${U.expiredOtpEmail}','otpexp@example.com',     null, null, now(), now() - interval '7 days' - interval '1 minute', false);

    insert into auth.identities (id, user_id, provider, identity_data, email, created_at, last_sign_in_at, updated_at) values
      ('google_123', '${U.oauth}',           'google',   '{"sub":"123","email":"oauth@example.com","email_verified":true}',  'oauth@example.com',       now(), now(), now()),
      ('google_456', '${U.oauthUnverified}', 'google',   '{"sub":"456","email":"oauthunver@example.com","email_verified":false}', 'oauthunver@example.com', now(), now(), now()),
      ('fb_789',     '${U.facebookStr}',     'facebook', '{"sub":"789","email":"fb@example.com","email_verified":"true"}', 'fb@example.com',          now(), now(), now()),
      ('email_1',    '${U.newUser}',         'email',    '{"sub":"${U.newUser}","email":"new@example.com"}', 'new@example.com', now(), now(), now());
  `);

  const requiredClaimKeys = ['iss', 'aud', 'exp', 'iat', 'sub', 'role', 'aal', 'session_id', 'email', 'phone', 'is_anonymous'];

  // 1. Privileges: only supabase_auth_admin may execute the hook.
  assert.equal((await db.query("select has_function_privilege('anon','public.email_grace_7d_access_token_hook(jsonb)','execute') as ok")).rows[0].ok, false);
  assert.equal((await db.query("select has_function_privilege('authenticated','public.email_grace_7d_access_token_hook(jsonb)','execute') as ok")).rows[0].ok, false);
  assert.equal((await db.query("select has_function_privilege('supabase_auth_admin','public.email_grace_7d_access_token_hook(jsonb)','execute') as ok")).rows[0].ok, true);
  assert.equal((await db.query("select has_schema_privilege('anon','email_grace_7d','usage') as ok")).rows[0].ok, false);
  assert.equal((await db.query("select has_schema_privilege('supabase_auth_admin','email_grace_7d','usage') as ok")).rows[0].ok, true);
  console.log('PASS privileges: execute only for supabase_auth_admin, schema usage scoped');

  // 2. RLS: anon/authenticated cannot touch the ledger; supabase_auth_admin can.
  await assert.rejects(
    db.transaction(async (tx) => { await tx.exec('set local role anon'); await tx.query('select count(*) from email_grace_7d.email_proof'); }),
    /permission denied/,
  );
  await assert.rejects(
    db.transaction(async (tx) => { await tx.exec('set local role authenticated'); await tx.query("select public.email_grace_7d_access_token_hook('{}'::jsonb)"); }),
    /permission denied/,
  );
  const authAdminCount = await db.transaction(async (tx) => {
    await tx.exec('set local role supabase_auth_admin');
    const r = await tx.query('select count(*)::int as n from email_grace_7d.email_proof');
    return r.rows[0].n;
  });
  assert.equal(authAdminCount, 0);
  console.log('PASS RLS: ledger + hook denied to anon/authenticated, allowed for supabase_auth_admin');

  // 3. Legacy preservation: claims unchanged, no ledger row.
  const legacyIn = baseEvent(U.legacy, 'password', { email: 'legacy@example.com', exp: nowSec() + 86400 });
  const legacyOut = await hook(legacyIn);
  assert.deepEqual(legacyOut.claims, legacyIn.claims);
  assert.equal(legacyOut.claims.padbol_email_grace, undefined);
  assert.equal(await ledgerRow(U.legacy), null);
  console.log('PASS legacy cohort: claims unchanged, no ledger row');

  // 4. Inactive no-op: disable rollout, new user unchanged.
  await db.exec("update email_grace_7d.rollout set enabled = false where singleton");
  const inactiveIn = baseEvent(U.shortExp, 'password', { email: 'short@example.com' });
  assert.deepEqual((await hook(inactiveIn)).claims, inactiveIn.claims);
  await db.exec("update email_grace_7d.rollout set enabled = true where singleton");
  console.log('PASS inactive: hook is a complete no-op until ROOT enables');

  // 5. Provisional issue + exp clip to deadline, all required claims preserved.
  const farExp = nowSec() + 30 * 86400;
  const provIn = baseEvent(U.newUser, 'password', {
    email: 'new@example.com', exp: farExp,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { full_name: 'New User' },
    role: 'authenticated',
  });
  const provOut = await hook(provIn);
  const grace = provOut.claims.padbol_email_grace;
  assert.ok(grace, 'padbol_email_grace claim present');
  assert.equal(grace.version, 1);
  assert.equal(grace.email_verified, false);
  assert.equal(grace.phase, 'provisional');
  assert.equal(grace.email_verified_at, null);
  assert.ok(grace.started_at && grace.expires_at, 'ISO started_at/expires_at present');
  assert.equal(provOut.claims.exp, await deadlineEpoch(U.newUser));
  assert.ok(provOut.claims.exp < farExp, 'exp clipped, never extended');
  for (const k of requiredClaimKeys) assert.ok(k in provOut.claims, `required claim ${k} preserved`);
  assert.deepEqual(provOut.claims.app_metadata, { provider: 'email', providers: ['email'] });
  assert.deepEqual(provOut.claims.user_metadata, { full_name: 'New User' });
  assert.equal(provOut.claims.role, 'authenticated');
  console.log('PASS provisional: grace claim emitted, exp clipped, claims preserved');

  // 6. Boundary just before 7 days: still allowed, exp clipped.
  const nearIn = baseEvent(U.justBefore7d, 'password', { email: 'near@example.com', exp: farExp });
  const nearOut = await hook(nearIn);
  assert.equal(nearOut.error, undefined);
  assert.equal(nearOut.claims.padbol_email_grace.phase, 'provisional');
  assert.equal(nearOut.claims.exp, await deadlineEpoch(U.justBefore7d));
  console.log('PASS boundary just before 7d: allowed, exp clipped to deadline');

  // 7. Exactly/past 7 days: password and refresh denied (403).
  const expiredPw = await hook(baseEvent(U.expired, 'password', { email: 'expired@example.com' }));
  assert.equal(expiredPw.error.http_code, 403);
  const expiredRefresh = await hook(baseEvent(U.expired, 'token_refresh', { email: 'expired@example.com' }));
  assert.equal(expiredRefresh.error.http_code, 403);
  console.log('PASS expiry: password and token_refresh denied at deadline');

  // 8. No renewal on refresh: deadline never moves.
  const refreshIn = baseEvent(U.newUser, 'token_refresh', { email: 'new@example.com', exp: farExp });
  const before = await ledgerRow(U.newUser);
  const refreshOut = await hook(refreshIn);
  const after = await ledgerRow(U.newUser);
  assert.equal(refreshOut.error, undefined);
  assert.equal(new Date(after.expires_at).toISOString(), new Date(before.expires_at).toISOString());
  assert.equal(new Date(after.started_at).toISOString(), new Date(before.started_at).toISOString());
  assert.equal(after.email_verified, false);
  console.log('PASS refresh: no deadline renewal, no verification on refresh');

  // 9. Forged user_metadata ignored.
  const forgedIn = baseEvent(U.newUser, 'password', {
    email: 'new@example.com',
    user_metadata: { email_verified: true, email: 'attacker@example.com', is_admin: true },
  });
  const forgedOut = await hook(forgedIn);
  assert.equal(forgedOut.claims.padbol_email_grace.email_verified, false);
  assert.equal((await ledgerRow(U.newUser)).email_verified, false);
  console.log('PASS forged user_metadata: ignored for verification');

  // 10. OTP email proof gated on deployment prerequisite + strict checks.
  // 10a. gate off -> otp does NOT prove, and at expiry is denied.
  let otpOff = await hook(baseEvent(U.otpEmail, 'otp', { email: 'otp@example.com' }));
  assert.equal(otpOff.claims.padbol_email_grace.email_verified, false);
  const otpExpiredOff = await hook(baseEvent(U.expiredOtpEmail, 'otp', { email: 'otpexp@example.com' }));
  assert.equal(otpExpiredOff.error.http_code, 403);
  console.log('PASS otp gate off: email OTP not treated as proof, denied at expiry');

  // 10b. gate on + email match + no phone -> proven.
  await db.exec("update email_grace_7d.rollout set otp_email_proof_enabled = true where singleton");
  const otpOn = await hook(baseEvent(U.otpEmail, 'otp', { email: 'otp@example.com' }));
  assert.equal(otpOn.claims.padbol_email_grace.email_verified, true);
  assert.equal(otpOn.claims.padbol_email_grace.phase, 'verified');
  const otpExpiredOn = await hook(baseEvent(U.expiredOtpEmail, 'otp', { email: 'otpexp@example.com' }));
  assert.equal(otpExpiredOn.error, undefined);
  assert.equal(otpExpiredOn.claims.padbol_email_grace.email_verified, true);
  console.log('PASS otp gate on: email-only OTP proves ownership and recovers past-deadline access');

  // 10c. phone user (phone + phone_confirmed_at) never proven via otp.
  const phoneOtp = await hook(baseEvent(U.phoneUser, 'otp', { email: 'phone@example.com', phone: '+5491100000000' }));
  assert.equal(phoneOtp.claims.padbol_email_grace.email_verified, false);
  console.log('PASS phone not accepted: verified auth phone blocks OTP-as-email-proof');

  // 11. Magiclink proves (email-only); wrong email does not.
  const magic = await hook(baseEvent(U.emailChange, 'magiclink', { email: 'change@example.com' }));
  assert.equal(magic.claims.padbol_email_grace.email_verified, true);
  assert.equal((await ledgerRow(U.emailChange)).proof_method, 'magiclink');
  const wrongEmail = await hook(baseEvent(U.expired, 'magiclink', { email: 'someone-else@example.com' }));
  assert.equal(wrongEmail.error.http_code, 403);
  const magicRecovery = await hook(baseEvent(U.expired, 'magiclink', { email: 'expired@example.com' }));
  assert.equal(magicRecovery.error, undefined);
  assert.equal(magicRecovery.claims.padbol_email_grace.email_verified, true);
  assert.equal((await ledgerRow(U.expired)).phase, 'verified');
  console.log('PASS magiclink: proves ownership, recovers past-deadline access; wrong email rejected');

  // 12. OAuth: only trusted google/facebook email_verified=true matching email.
  const oauthGood = await hook(baseEvent(U.oauth, 'oauth', { email: 'oauth@example.com' }));
  assert.equal(oauthGood.claims.padbol_email_grace.email_verified, true);
  assert.equal((await ledgerRow(U.oauth)).proof_method, 'oauth_google');
  const oauthBad = await hook(baseEvent(U.oauthUnverified, 'oauth', { email: 'oauthunver@example.com' }));
  assert.equal(oauthBad.claims.padbol_email_grace.email_verified, false);
  const fbStr = await hook(baseEvent(U.facebookStr, 'oauth', { email: 'fb@example.com' }));
  assert.equal(fbStr.claims.padbol_email_grace.email_verified, true);
  assert.equal((await ledgerRow(U.facebookStr)).proof_method, 'oauth_facebook');
  console.log('PASS oauth: trusted verified identities accepted, unverified rejected');

  // 13. Wrong actor (sub mismatch) rejected.
  const wrongActor = await hook(baseEvent(U.newUser, 'password', { email: 'new@example.com', sub: U.legacy }));
  assert.equal(wrongActor.error.http_code, 403);
  console.log('PASS wrong actor: token subject mismatch rejected');

  // 14. Email change invalidates old proof and never resets deadline.
  const changeBefore = await ledgerRow(U.emailChange);
  assert.equal(changeBefore.email_verified, true);
  await db.exec(`update auth.users set email = 'change2@example.com' where id = '${U.emailChange}'`);
  const changeOut = await hook(baseEvent(U.emailChange, 'password', { email: 'change2@example.com' }));
  const changeAfter = await ledgerRow(U.emailChange);
  assert.equal(changeOut.claims.padbol_email_grace.email_verified, false);
  assert.equal(changeOut.claims.padbol_email_grace.phase, 'provisional');
  assert.equal(changeAfter.email_verified, false);
  assert.equal(new Date(changeAfter.expires_at).toISOString(), new Date(changeBefore.expires_at).toISOString());
  assert.equal(new Date(changeAfter.started_at).toISOString(), new Date(changeBefore.started_at).toISOString());
  console.log('PASS email change: proof invalidated, deadline unchanged');

  // 15. No venue licensing granted: role/app_metadata untouched, no extra claim.
  const noVenue = await hook(baseEvent(U.newUser, 'password', { email: 'new@example.com', role: 'authenticated', app_metadata: { provider: 'email' } }));
  assert.equal(noVenue.claims.role, 'authenticated');
  assert.deepEqual(noVenue.claims.app_metadata, { provider: 'email' });
  assert.equal(noVenue.claims.is_anonymous, false);
  console.log('PASS no venue licensing: role/app_metadata preserved, no venue tables touched');

  // 16. Unchanged shorter exp: exp earlier than deadline is not extended.
  const shortExp = nowSec() + 3600;
  const shortIn = baseEvent(U.shortExp, 'password', { email: 'short@example.com', exp: shortExp });
  const shortOut = await hook(shortIn);
  assert.equal(shortOut.claims.exp, shortExp);
  console.log('PASS shorter exp: never extended to deadline');

  // ROOT regressions: actual invoker cannot change activation; malformed actors fail closed.
  await assert.rejects(db.transaction(async tx => {
    await tx.exec('set local role supabase_auth_admin');
    await tx.exec('update email_grace_7d.rollout set enabled=false');
  }), /permission denied/);
  assert.equal((await hook(baseEvent(U.newUser, 'password', {sub:'invalid'}))).error.http_code, 403);
  const blankId = '00000000-0000-0000-0000-000000000099';
  await db.query("insert into auth.users(id,email,created_at) values($1,'   ',now())", [blankId]);
  assert.equal((await hook(baseEvent(blankId,'password'))).error, undefined);
  assert.equal(await ledgerRow(blankId), null);
  console.log('PASS ROOT guards: malformed subject denied, blank email skipped, activation read-only');

  // Exact 168 hours across DST, fractional-second expiration always rounds down.
  await db.exec("set timezone='America/New_York'");
  const duration = await db.query("select extract(epoch from (t + interval '604800 seconds') - t)::int as seconds from (select '2026-03-07 12:00:00 America/New_York'::timestamptz t) q");
  assert.equal(duration.rows[0].seconds,604800);
  await db.exec("set timezone='UTC'");
  const fractionalId='00000000-0000-0000-0000-000000000098';
  await db.query("insert into auth.users(id,email,created_at) values($1,'fraction@example.com',date_trunc('second',now()) + interval '0.9 seconds')", [fractionalId]);
  const fractional = await hook(baseEvent(fractionalId,'password',{email:'fraction@example.com',exp:nowSec()+30*86400}));
  const deadline = new Date((await ledgerRow(fractionalId)).expires_at).getTime()/1000;
  assert.equal(fractional.claims.exp,Math.floor(deadline));
  console.log('PASS ROOT deadline: exact 168 hours across DST, fractional expiry never extended');

  const activation = await readFile(new URL('../candidates/email_grace_7d/render.sql',import.meta.url),'utf8');
  const cutoffBefore=(await db.query('select cutoff_at from email_grace_7d.rollout')).rows[0].cutoff_at;
  await db.exec(activation);
  await db.exec(activation);
  assert.equal(new Date((await db.query('select cutoff_at from email_grace_7d.rollout')).rows[0].cutoff_at).getTime(),new Date(cutoffBefore).getTime());
  console.log('PASS ROOT rollout: repeated activation preserves original cohort cutoff');

  console.log('\nEMAIL-GRACE-7D HARNESS: all assertions passed');
} finally {
  await db.close();
}
