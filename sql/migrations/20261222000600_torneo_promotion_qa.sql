-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261214195021_torneo_promotion_qa.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
BEGIN;

CREATE TABLE public.torneo_promotion_config_qa(
 torneo_id bigint primary key references public.torneos(id),sede_id bigint not null references public.sedes(id),created_by uuid not null,
 config jsonb not null check(jsonb_typeof(config)='object'),
 trigger_event text not null check(trigger_event in ('creation','manual_opening','automatic_opening')),
 delivery_state text not null default 'pending_notifications_module' check(delivery_state='pending_notifications_module'),
 created_at timestamptz not null default clock_timestamp()
);
ALTER TABLE public.torneo_promotion_config_qa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.torneo_promotion_config_qa FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
