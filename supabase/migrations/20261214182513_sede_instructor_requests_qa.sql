-- QA ONLY: execute only after independent project/runtime verification. No outbound delivery.
BEGIN;
DO $$ BEGIN
 IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') THEN RAISE EXCEPTION 'EXISTING_QA_PROJECT_PREREQUISITE_REQUIRED'; END IF;
END $$;

CREATE TABLE public.sede_instructor_requests_qa (
 id bigint generated always as identity primary key,
 sede_id bigint not null references public.sedes(id),created_by uuid not null,
 nombre text not null check(length(nombre) between 2 and 120),email text not null check(email=lower(email) and length(email)<=254),
 estado text not null default 'pendiente_no_enviada' check(estado in('pendiente_no_enviada','retirada')),
 version integer not null default 1 check(version>0),idempotency_key text not null,payload_hash text not null,
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(sede_id,created_by,idempotency_key)
);
CREATE UNIQUE INDEX sede_instructor_request_pending_email_qa ON public.sede_instructor_requests_qa(sede_id,email) WHERE estado='pendiente_no_enviada';
CREATE TABLE public.sede_instructor_request_history_qa (
 id bigint generated always as identity primary key, request_id bigint not null references public.sede_instructor_requests_qa(id),actor_id uuid not null,estado text not null check(estado in('pendiente_no_enviada','retirada')),created_at timestamptz not null default clock_timestamp()
);
ALTER TABLE public.sede_instructor_requests_qa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sede_instructor_request_history_qa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sede_instructor_requests_qa,public.sede_instructor_request_history_qa FROM PUBLIC,anon,authenticated;
REVOKE ALL ON SEQUENCE public.sede_instructor_requests_qa_id_seq,public.sede_instructor_request_history_qa_id_seq FROM PUBLIC,anon,authenticated;
COMMIT;
