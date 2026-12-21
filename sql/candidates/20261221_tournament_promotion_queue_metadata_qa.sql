-- DRAFT / NOT APPLIED. Exact existing QA project vxikhdulhuvghfqeutnp only.
-- Requires the canonical exact-QA connection attestation before execution.
-- No delivery function/route, timers, flag changes or provider calls are enabled.
-- Adds metadata to existing tables. No new table, service, grant or consent.
-- Existing configs remain version0 and cannot acquire delivery automatically.
begin;
set local lock_timeout='3s';
set local statement_timeout='5s';
do $$
declare definition text;
begin
 if current_database()<>'postgres' or current_user<>'postgres'
  or to_regclass('public.torneo_promotion_config_qa') is null
  or to_regclass('public.torneo_calendar_operations_qa') is null then
  raise exception 'QA_SCHEMA_ATTESTATION_REQUIRED';
 end if;
 select pg_get_constraintdef(oid) into definition from pg_constraint
 where conrelid='public.torneo_promotion_config_qa'::regclass and conname='torneo_promotion_config_qa_qa_only_check';
 if definition is distinct from 'CHECK ((qa_only = true))' then
  raise exception 'QA_ONLY_CONSTRAINT_UNVERIFIED';
 end if;
 if exists(select 1 from information_schema.columns where table_schema='public'
  and ((table_name='push_notification_preferences' and column_name='time_zone')
    or (table_name='torneo_promotion_config_qa' and column_name in('delivery_contract_version','delivery_summary')))) then
  raise exception 'EXISTING_COLUMN_REQUIRES_REVIEW_BEFORE_RETRY';
 end if;
 select pg_get_constraintdef(oid) into definition from pg_constraint
 where conrelid='public.torneo_promotion_config_qa'::regclass and conname='torneo_promotion_config_qa_delivery_state_check';
 if definition is distinct from 'CHECK ((delivery_state = ''pending_notifications_module''::text))' then
  raise exception 'DELIVERY_STATE_CONSTRAINT_CHANGED';
 end if;
end $$;
alter table public.push_notification_preferences add column time_zone text null
 constraint push_notification_preferences_time_zone_shape_check
 check(time_zone is null or (char_length(time_zone) between 1 and 100 and time_zone ~ '^[A-Za-z_+.-]+(/[A-Za-z0-9_+.-]+)*$'));
alter table public.torneo_promotion_config_qa add column delivery_contract_version integer not null default 0
 constraint torneo_promotion_config_qa_delivery_contract_check check(delivery_contract_version in(0,1));
alter table public.torneo_promotion_config_qa add column delivery_summary jsonb not null default '{}'::jsonb
 constraint torneo_promotion_config_qa_delivery_summary_object_check check(jsonb_typeof(delivery_summary)='object');
alter table public.torneo_promotion_config_qa drop constraint torneo_promotion_config_qa_delivery_state_check;
alter table public.torneo_promotion_config_qa add constraint torneo_promotion_config_qa_delivery_state_check
 check(delivery_state in('pending_notifications_module','not_requested','waiting_opening','queued','completed','partial','failed','transport_disabled'));
notify pgrst,'reload schema';
commit;
-- Safe application rollback is to keep delivery code/version opt-in disabled.
-- Retain these additive fields; never delete metadata/history to roll back code.
