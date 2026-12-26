-- ============================================================================
-- EMAIL-GRACE-7D — activation renderer (ROOT only, after independent review)
-- ============================================================================
-- This file is NOT run by default and does NOT activate anything on its own.
-- It is a template: ROOT renders the exact rollout cutoff, wires the hook, and
-- applies the one unavoidable service grant. Until then the candidate is a
-- no-op (rollout.enabled = false, cutoff_at = null).
--
-- Preconditions (see ROOT_ENV_EVIDENCE.json and manifest.json):
--   * No existing custom_access_token hook is active (verified read-only:
--     "NONE_READONLY_DASHBOARD_VERIFIED").
--   * Phone (SMS) provider is disabled (phone_provider_enabled = false), which
--     is the prerequisite to enable OTP-as-email-proof.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- STEP 0 — wire the hook (dashboard or supabase/config.toml), AFTER confirming
-- no other hook is active. Do not run this in SQL:
--
--   [auth.hook.custom_access_token]
--   enabled = true
--   uri = "pg-functions://postgres/public/email_grace_7d_access_token_hook"
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- STEP 1 — one unavoidable service grant (touches the EXISTING public schema).
-- Required so supabase_auth_admin can execute the hook located in public.
-- ROOT review + apply explicitly; skip only if it is already present.
-- ---------------------------------------------------------------------------
-- grant usage on schema public to supabase_auth_admin;

-- ---------------------------------------------------------------------------
-- STEP 2 — activate with a server cutoff set only once. Users created before
-- that first activation retain their existing behavior; retries retain cutoff.
--
-- Set otp_email_proof_enabled = true ONLY because ROOT verified the phone
-- provider is disabled; leave false otherwise.
-- ---------------------------------------------------------------------------
begin;
update email_grace_7d.rollout
   set cutoff_at = coalesce(cutoff_at, clock_timestamp()), -- set once; retries never reset cohort
       enabled = true,
       otp_email_proof_enabled = true
 where singleton;                   -- phone provider verified disabled
commit;

-- ---------------------------------------------------------------------------
-- REVERSIBLE DEACTIVATION (before running down.sql, detach the hook first):
--
--   begin;
--   update email_grace_7d.rollout set enabled = false where singleton;
--   commit;
-- ---------------------------------------------------------------------------
