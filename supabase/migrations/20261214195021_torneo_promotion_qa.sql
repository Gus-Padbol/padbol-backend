BEGIN;
DO $$ BEGIN IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') THEN RAISE EXCEPTION 'QA_REQUESTS_PREREQUISITE_REQUIRED';END IF;END $$;
CREATE TABLE public.torneo_promotion_config_qa(
 torneo_id bigint primary key references public.torneos(id),sede_id bigint not null references public.sedes(id),created_by uuid not null,
 config jsonb not null check(jsonb_typeof(config)='object'),
 trigger_event text not null check(trigger_event in ('creation','manual_opening','automatic_opening')),
 delivery_state text not null default 'pending_notifications_module' check(delivery_state='pending_notifications_module'),
 qa_only boolean not null default true check(qa_only=true),created_at timestamptz not null default clock_timestamp()
);
ALTER TABLE public.torneo_promotion_config_qa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.torneo_promotion_config_qa FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
