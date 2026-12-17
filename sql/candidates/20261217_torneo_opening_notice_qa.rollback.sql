-- Local rollback candidate. Do not remove subscription/notification history silently.
DO $$ BEGIN
  IF to_regclass('public.torneo_opening_subscription_qa') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.torneo_opening_subscription_qa) THEN
      RAISE EXCEPTION 'ROLLBACK_BLOCKED_OPENING_NOTICE_HISTORY';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.notificaciones WHERE tipo='torneo_apertura_qa') THEN
    RAISE EXCEPTION 'ROLLBACK_BLOCKED_OPENING_NOTICE_HISTORY';
  END IF;
END $$;
DROP TRIGGER IF EXISTS qa_registration_opening_notice ON public.torneos;
DROP FUNCTION IF EXISTS padbol_qa_opening_notice_private.registration_opening_notice();
DROP TABLE IF EXISTS public.torneo_opening_subscription_qa;
ALTER TABLE public.torneo_registration_window_qa DROP COLUMN IF EXISTS open_revision;
