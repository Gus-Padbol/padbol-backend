-- Rollback candidate. Never delete cancelled history just to fit the old constraint.
do $$
begin
  if exists (select 1 from public.fipa_ranking_requests where state='cancelled') then
    raise exception 'ROLLBACK_BLOCKED_CANCELLED_HISTORY';
  end if;
end $$;
alter table public.fipa_ranking_requests drop constraint if exists fipa_ranking_requests_state_check;
alter table public.fipa_ranking_requests add constraint fipa_ranking_requests_state_check
  check (state in ('pending','approved','rejected'));
drop index if exists public.fipa_ranking_requests_one_active_pair;
alter table public.fipa_ranking_requests drop constraint if exists fipa_ranking_requests_source_key_user_id_key;
alter table public.fipa_ranking_requests add constraint fipa_ranking_requests_source_key_user_id_key unique(source_key,user_id);
