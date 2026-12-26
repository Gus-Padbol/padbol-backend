-- ============================================================================
-- EMAIL-GRACE-7D — reversible teardown
-- ============================================================================
-- ROOT MUST detach the hook FIRST (Supabase: Authentication > Hooks >
-- Custom Access Token > disable/remove), or set
--   [auth.hook.custom_access_token] enabled = false
-- BEFORE running this file. Dropping the function while the hook is still
-- wired would make every token issuance fail.
--
-- This down preserves proof history: it removes the function, policies, trigger
-- and grants, but KEEPS email_grace_7d.email_proof (and the rollout table) so
-- no evidence is lost. A full DROP SCHEMA ... CASCADE is deliberately NOT used.
-- ============================================================================

begin;

-- 1) Disable enforcement (defense in depth, even if the hook is still wired).
update email_grace_7d.rollout set enabled = false where singleton;

-- 2) Remove the hook function and its grants.
drop function if exists public.email_grace_7d_access_token_hook(jsonb);

-- 3) Remove RLS policies, trigger and guard function.
drop policy if exists email_proof_hook_access on email_grace_7d.email_proof;
drop policy if exists rollout_hook_access on email_grace_7d.rollout;
drop trigger if exists email_proof_no_deadline_change on email_grace_7d.email_proof;
drop function if exists email_grace_7d.email_proof_no_deadline_change();

-- 4) Revoke the new-object grants.
revoke select, insert, update on email_grace_7d.email_proof from supabase_auth_admin;
revoke select on email_grace_7d.rollout from supabase_auth_admin;
revoke usage on schema email_grace_7d from supabase_auth_admin;

commit;

-- ---------------------------------------------------------------------------
-- Proof history remains preserved; no account or proof records are deleted.
