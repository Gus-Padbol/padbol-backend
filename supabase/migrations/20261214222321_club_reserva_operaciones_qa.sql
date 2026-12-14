-- ROOT: attest exact QA vxikhdulhuvghfqeutnp before applying; never production.
BEGIN;
DO $$ BEGIN IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') THEN RAISE EXCEPTION 'QA_PREREQUISITE_REQUIRED';END IF;END $$;
CREATE TABLE public.club_reserva_operaciones_qa(
 operation_id uuid PRIMARY KEY,actor_id uuid NOT NULL,sede_id bigint NOT NULL REFERENCES public.sedes(id),reserva_id bigint NOT NULL REFERENCES public.reservas(id),
 action text NOT NULL CHECK(action IN('crear','cobrar','mover','cancelar')),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=5000),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object' AND octet_length(result::text)<=5000),created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX club_reserva_operaciones_qa_history ON public.club_reserva_operaciones_qa(reserva_id,created_at DESC);
ALTER TABLE public.club_reserva_operaciones_qa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_reserva_operaciones_qa FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_reserva_operaciones_qa FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
