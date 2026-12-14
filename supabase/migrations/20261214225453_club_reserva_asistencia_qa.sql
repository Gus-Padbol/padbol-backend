-- ROOT attests exact QA vxikhdulhuvghfqeutnp. No new grants, columns or services.
BEGIN;
DO $$ BEGIN IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') THEN RAISE EXCEPTION 'QA_PREREQUISITE_REQUIRED';END IF;END $$;
ALTER TABLE public.club_reserva_operaciones_qa DROP CONSTRAINT club_reserva_operaciones_qa_action_check;
ALTER TABLE public.club_reserva_operaciones_qa ADD CONSTRAINT club_reserva_operaciones_qa_action_check CHECK(action IN('crear','cobrar','mover','cancelar','asistencia')) NOT VALID;
ALTER TABLE public.club_reserva_operaciones_qa VALIDATE CONSTRAINT club_reserva_operaciones_qa_action_check;
COMMIT;
