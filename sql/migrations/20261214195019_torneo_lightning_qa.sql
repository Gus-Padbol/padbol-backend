BEGIN;
DO $$ BEGIN IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') THEN RAISE EXCEPTION 'QA_REQUESTS_PREREQUISITE_REQUIRED';END IF;END $$;
CREATE TABLE IF NOT EXISTS public.qa_torneo_relampago (
 torneo_id bigint PRIMARY KEY REFERENCES public.torneos(id),sede_id bigint NOT NULL REFERENCES public.sedes(id),
 modo text NOT NULL DEFAULT 'relampago' CHECK(modo='relampago'),equipos_count integer NOT NULL CHECK(equipos_count BETWEEN 2 AND 32),
 created_by uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.qa_torneo_relampago_claims (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),torneo_id bigint NOT NULL REFERENCES public.qa_torneo_relampago(torneo_id),
 participante_id uuid NOT NULL REFERENCES public.torneo_participantes(id),user_id uuid NOT NULL REFERENCES auth.users(id),
 request_id uuid NOT NULL,estado text NOT NULL DEFAULT 'pendiente' CHECK(estado IN('pendiente','aprobado','rechazado')),
 resolved_by uuid REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now(),resolved_at timestamptz,
 UNIQUE(torneo_id,user_id,request_id),UNIQUE(participante_id,user_id)
);
ALTER TABLE public.qa_torneo_relampago ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qa_torneo_relampago_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.qa_torneo_relampago,public.qa_torneo_relampago_claims FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.qa_torneo_relampago,public.qa_torneo_relampago_claims TO service_role;
CREATE TABLE IF NOT EXISTS public.qa_torneo_relampago_fixture (torneo_id bigint PRIMARY KEY REFERENCES public.torneos(id),plan jsonb NOT NULL,knockout_created_at timestamptz);
ALTER TABLE public.qa_torneo_relampago_fixture ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.qa_torneo_relampago_fixture FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.qa_torneo_relampago_fixture TO service_role;
COMMIT;
