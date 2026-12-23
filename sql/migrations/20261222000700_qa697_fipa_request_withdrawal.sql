-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261217162801_qa697_fipa_request_withdrawal.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
-- QA697: existing QA only, preserve all requests and audit history.
SET lock_timeout='5s';
SET statement_timeout='30s';
-- QA candidate only. Do not apply outside the authorized QA migration window.
-- Player withdrawal is distinct from an operator rejection: state 'cancelled',
-- audit action 'cancelled', actor_id = the owning player. History rows stay.
alter table public.fipa_ranking_requests drop constraint if exists fipa_ranking_requests_state_check;
alter table public.fipa_ranking_requests add constraint fipa_ranking_requests_state_check
  check (state in ('pending','approved','rejected','cancelled'));

-- The old pair-wide unique constraint prevented a fresh request after withdrawal.
-- Keep at most one active (pending/approved) request per pair; cancelled history remains.
alter table public.fipa_ranking_requests drop constraint if exists fipa_ranking_requests_source_key_user_id_key;
create unique index if not exists fipa_ranking_requests_one_active_pair
  on public.fipa_ranking_requests(source_key,user_id)
  where state in ('pending','approved');
