-- ============================================================================
-- EMAIL-GRACE-7D — LOCAL CANDIDATE (INACTIVE by default, NOT for production yet)
-- ============================================================================
-- Supabase Custom Access Token Postgres Hook + protected email-proof ledger.
--
-- Assigned path: sql/candidates/email_grace_7d/up.sql
-- Do NOT apply to production or live QA. This candidate is INACTIVE until ROOT
-- independently reviews, renders the exact rollout cutoff, and enables the hook
-- (see render.sql and manifest.json). ROOT_ENV_EVIDENCE.json records the
-- read-only production facts that gate this design.
--
-- Trust model (the whole point of the native-hook design):
--   * Reads ONLY auth.users (created_at, email, phone, phone_confirmed_at,
--     is_anonymous) and auth.identities (provider, identity_data, id,
--     last_sign_in_at). These are server-side and cannot be spoofed by a client.
--   * NEVER trusts: user_metadata, client clock, client role claim, or
--     email_confirmed_at. Production mailer_autoconfirm = TRUE, so
--     email_confirmed_at is NOT evidence of real email ownership.
--   * Writes ONLY the new ledger email_grace_7d.email_proof. It NEVER writes
--     auth.users (potential Auth transaction lock conflicts).
--   * Deadline is immutable: expires_at = auth.users.created_at + 7 days.
--
-- Security:
--   * SECURITY INVOKER (runs as supabase_auth_admin, not postgres).
--   * Locked search_path (pg_catalog only); every reference is qualified.
--   * Ledger is RLS-protected: only supabase_auth_admin (+ table owner).
--   * Only supabase_auth_admin may execute the hook; PUBLIC/anon/authenticated
--     are revoked. No new roles, no business permissions.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Schema (new, bounded)
-- ---------------------------------------------------------------------------
create schema if not exists email_grace_7d;

-- ---------------------------------------------------------------------------
-- Ledger: one row per in-scope user.
--
-- Soft-keyed by auth user id (no FK, no cascade) so proof history survives
-- account lifecycle, account deletion is never blocked, and the ledger can
-- never mutate the auth schema. normalized email drives change detection (RLS-protected).
-- ---------------------------------------------------------------------------
create table email_grace_7d.email_proof (
  user_id            uuid primary key,
  email              text not null,          -- lower(email) at proof time (audit)
  started_at         timestamptz not null,   -- = auth.users.created_at (trusted)
  expires_at         timestamptz not null,   -- = started_at + 7 days (immutable)
  email_verified     boolean not null default false,
  email_verified_at  timestamptz,
  phase              text not null default 'provisional'
                     check (phase in ('provisional', 'verified')),
  proof_method       text,                   -- 'magiclink' | 'email_otp' | 'oauth_google' | 'oauth_facebook'
  proof_identity_id  text,                   -- auth.identities.id that proved ownership
  version            integer not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint email_proof_deadline_invariant
    check (expires_at = started_at + interval '604800 seconds')
);

-- Deadline is immutable: started_at / expires_at never change after insert.
create function email_grace_7d.email_proof_no_deadline_change()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.started_at is distinct from old.started_at
     or new.expires_at is distinct from old.expires_at then
    raise exception 'email grace deadline is immutable';
  end if;
  return new;
end
$$;

create trigger email_proof_no_deadline_change
before update on email_grace_7d.email_proof
for each row execute function email_grace_7d.email_proof_no_deadline_change();

-- ---------------------------------------------------------------------------
-- Rollout gate. Candidate INACTIVE until ROOT renders the cutoff + enables.
-- otp_email_proof_enabled must stay false unless/until ROOT confirms the phone
-- (SMS) provider is disabled, because authentication_method 'otp' is ambiguous
-- between email and phone. ROOT_ENV_EVIDENCE.json already records
-- phone_provider_enabled = false for the production project.
-- ---------------------------------------------------------------------------
create table email_grace_7d.rollout (
  singleton               boolean primary key default true check (singleton),
  cutoff_at               timestamptz,
  -- users with auth.users.created_at >= cutoff_at are in scope; NULL = inactive
  enabled                 boolean not null default false,
  otp_email_proof_enabled boolean not null default false
);

insert into email_grace_7d.rollout (singleton, cutoff_at, enabled, otp_email_proof_enabled)
values (true, null, false, false)
on conflict (singleton) do nothing;

-- ---------------------------------------------------------------------------
-- RLS: only the hook's invoker (supabase_auth_admin) may read/write the ledger.
-- ---------------------------------------------------------------------------
alter table email_grace_7d.email_proof enable row level security;
alter table email_grace_7d.rollout enable row level security;

create policy email_proof_hook_access
  on email_grace_7d.email_proof
  for all to supabase_auth_admin
  using (true) with check (true);

create policy rollout_hook_access
  on email_grace_7d.rollout
  for select to supabase_auth_admin
  using (true);

-- ---------------------------------------------------------------------------
-- The hook function. Lives in public so it can be wired via
-- pg-functions://postgres/public/email_grace_7d_access_token_hook.
--
-- Output contract (verified against official Supabase docs):
--   success -> jsonb_build_object('claims', <claims>)
--   error   -> jsonb_build_object('error', jsonb_build_object('http_code', <n>, 'message', <s>))
-- Required claims (iss, aud, exp, iat, sub, role, aal, session_id, email,
-- phone, is_anonymous) are preserved verbatim; only exp may be clipped and a
-- single custom claim is added.
-- ---------------------------------------------------------------------------
create or replace function public.email_grace_7d_access_token_hook(event jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  v_user_id uuid;
  v_claims jsonb;
  v_method text;
  v_sub text;

  v_cutoff timestamptz;
  v_enabled boolean;
  v_otp_email_proof boolean;

  v_email text;               -- lower(current auth.users.email)
  v_phone text;
  v_phone_confirmed timestamptz;
  v_created_at timestamptz;
  v_is_anonymous boolean;

  v_proof email_grace_7d.email_proof%rowtype;
  v_proves boolean := false;
  v_proof_method text := null;
  v_proof_identity_id text := null;

  v_now timestamptz := clock_timestamp();
  v_exp_num bigint;
  v_deadline_num bigint;
  v_grace jsonb;
  v_claim_email text;
  v_identity_id text;
  v_identity_provider text;
begin
  v_claims := event->'claims';
  begin
    v_user_id := nullif(event->>'user_id', '')::uuid;
  exception when invalid_text_representation then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Invalid token actor'));
  end;
  v_method := btrim(btrim(event->>'authentication_method'), '"');
  v_sub := nullif(btrim(v_claims->>'sub'), '');

  -- Malformed / missing essentials: leave untouched. Supabase Auth validates
  -- required claims after the hook returns.
  if v_user_id is null
     or v_claims is null
     or jsonb_typeof(v_claims) <> 'object'
     or v_method is null
     or v_method = '' then
    return event;
  end if;

  -- Reject malformed or mismatched subjects before any ledger writes.
  begin
    if v_sub is null or v_sub::uuid <> v_user_id then
      return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Token subject mismatch'));
    end if;
  exception when invalid_text_representation then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Invalid token subject'));
  end;

  -- Rollout gate. INACTIVE => complete no-op.
  select r.cutoff_at, r.enabled, r.otp_email_proof_enabled
    into v_cutoff, v_enabled, v_otp_email_proof
    from email_grace_7d.rollout r
   where r.singleton;
  if not v_enabled or v_cutoff is null then
    return event;
  end if;

  -- Trusted user row (auth schema only; never user_metadata / client clock).
  select u.email, u.phone, u.phone_confirmed_at, u.created_at, u.is_anonymous
    into v_email, v_phone, v_phone_confirmed, v_created_at, v_is_anonymous
    from auth.users u
   where u.id = v_user_id;
  if not found then
    return event;
  end if;

  -- Anonymous and unknown/clock-less users are out of scope.
  if v_is_anonymous then
    return event;
  end if;
  if v_created_at is null then
    return event;
  end if;

  -- Legacy cohort (created before cutoff): claims unchanged, no ledger row.
  if v_created_at < v_cutoff then
    return event;
  end if;

  -- Phone-only users have no email to verify: out of scope.
  v_email := lower(nullif(btrim(coalesce(v_email, '')), ''));
  if v_email is null then
    return event;
  end if;

  -- Concurrent issuance shares one immutable deadline and serializes proof updates.
  insert into email_grace_7d.email_proof
    (user_id, email, started_at, expires_at)
  values (v_user_id, v_email, v_created_at, v_created_at + interval '604800 seconds')
  on conflict (user_id) do nothing;
  select * into strict v_proof
    from email_grace_7d.email_proof p
   where p.user_id = v_user_id for update;

  -- Email change invalidates old proof and NEVER resets the deadline.
  if v_proof.email is distinct from v_email then
    update email_grace_7d.email_proof
       set email = v_email,
           email_verified = false,
           email_verified_at = null,
           phase = 'provisional',
           proof_method = null,
           proof_identity_id = null,
           version = version + 1,
           updated_at = v_now
     where user_id = v_user_id
    returning * into v_proof;
  end if;

  v_claim_email := lower(nullif(btrim(coalesce(v_claims->>'email', '')), ''));

  -- Does THIS event prove real email ownership?
  if v_method = 'magiclink' then
    -- Email magic link is email-only and proves ownership.
    if v_claim_email = v_email then
      v_proves := true;
      v_proof_method := 'magiclink';
    end if;
  elsif v_method = 'otp' then
    -- 'otp' is ambiguous (email OR phone). Only accept as email proof when the
    -- deployment prerequisite holds (phone provider disabled, gated by ROOT)
    -- AND the user has no verified phone AND the token email matches.
    if v_otp_email_proof
       and v_claim_email = v_email
       and nullif(btrim(v_phone), '') is null
       and v_phone_confirmed is null then
      v_proves := true;
      v_proof_method := 'email_otp';
    end if;
  elsif v_method = 'oauth' then
    -- Only a trusted Google/Facebook identity with email_verified = true whose
    -- email matches the current email counts. Otherwise require email flow.
    select i.id, i.provider
      into v_identity_id, v_identity_provider
      from auth.identities i
     where i.user_id = v_user_id
       and i.provider in ('google', 'facebook')
       and i.identity_data->>'email_verified' in ('true', '1')
       and lower(nullif(btrim(coalesce(i.identity_data->>'email', '')), '')) = v_email
     order by i.last_sign_in_at desc nulls last, i.created_at desc nulls last
     limit 1;
    if found and v_claim_email = v_email then
      v_proves := true;
      v_proof_method := 'oauth_' || v_identity_provider;
      v_proof_identity_id := v_identity_id;
    end if;
  end if;

  -- Record verification (idempotent; version bumped only on transition).
  if v_proves and not coalesce(v_proof.email_verified, false) then
    update email_grace_7d.email_proof
       set email_verified = true,
           email_verified_at = v_now,
           phase = 'verified',
           proof_method = v_proof_method,
           proof_identity_id = v_proof_identity_id,
           version = version + 1,
           updated_at = v_now
     where user_id = v_user_id
    returning * into v_proof;
  end if;

  -- Enforcement: an unverified user past the immutable deadline is denied,
  -- except via a method that just proved email ownership (handled above).
  if not coalesce(v_proof.email_verified, false) and v_now >= v_proof.expires_at then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403,
      'message', 'Email verification required: verify your email to continue signing in.'
    ));
  end if;

  -- Clip unverified token exp to min(existing exp, deadline); never extend TTL.
  if not coalesce(v_proof.email_verified, false) then
    if v_claims->>'exp' ~ '^[0-9]+$' then
      v_exp_num := (v_claims->>'exp')::bigint;
      v_deadline_num := floor(extract(epoch from v_proof.expires_at))::bigint;
      if v_exp_num > v_deadline_num then
        v_claims := jsonb_set(v_claims, '{exp}', to_jsonb(v_deadline_num));
      end if;
    end if;
  end if;

  -- Attach the UI/verification claim (contract padbol_email_grace v1).
  v_grace := jsonb_build_object(
    'version', 1,
    'started_at', v_proof.started_at,
    'expires_at', v_proof.expires_at,
    'email_verified', coalesce(v_proof.email_verified, false),
    'email_verified_at', v_proof.email_verified_at,
    'phase', coalesce(v_proof.phase, 'provisional')
  );
  v_claims := v_claims || jsonb_build_object('padbol_email_grace', v_grace);

  return jsonb_build_object('claims', v_claims);
end
$$;

-- ---------------------------------------------------------------------------
-- Grants: ONLY the new schema/tables and the new function. No new roles, no
-- business permissions. supabase_auth_admin is the ONLY invoker.
--
-- NOTE: the unavoidable service grant
--        `grant usage on schema public to supabase_auth_admin;`
-- touches the EXISTING public schema and is therefore NOT applied here; it is
-- listed for ROOT approval in manifest.json / render.sql.
-- ---------------------------------------------------------------------------
grant usage on schema email_grace_7d to supabase_auth_admin;
grant select, insert, update on email_grace_7d.email_proof to supabase_auth_admin;
grant select on email_grace_7d.rollout to supabase_auth_admin;

revoke execute on function email_grace_7d.email_proof_no_deadline_change() from public, anon, authenticated;
grant execute on function email_grace_7d.email_proof_no_deadline_change() to supabase_auth_admin;

grant execute on function public.email_grace_7d_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function public.email_grace_7d_access_token_hook(jsonb) from public, anon, authenticated;

commit;
