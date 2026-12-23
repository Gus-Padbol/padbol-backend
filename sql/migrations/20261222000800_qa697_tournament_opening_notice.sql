-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261217171121_qa697_tournament_opening_notice.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
-- QA candidate only. Apply only after ROOT review. No cron, push, WhatsApp, email or provider delivery.
-- Per-tournament opt-in/opt-out, distinct from torneo_interes (which is sede-scoped).
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.torneos') IS NULL OR to_regclass('public.notificaciones') IS NULL
     OR to_regclass('public.torneo_registration_window_qa') IS NULL OR to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'QA_OPENING_NOTICE_PREREQUISITE_REQUIRED';
  END IF;
END $$;
ALTER TABLE public.torneo_registration_window_qa
  ADD COLUMN IF NOT EXISTS open_revision bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS public.torneo_opening_subscription_qa (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  torneo_id bigint NOT NULL REFERENCES public.torneos(id),
  user_id uuid NOT NULL REFERENCES auth.users(id),
  active boolean NOT NULL DEFAULT false,
  subscription_hash text GENERATED ALWAYS AS (md5(torneo_id::text || ':' || user_id::text)) STORED,
  last_open_revision bigint NOT NULL DEFAULT 0,
  last_notification_id bigint,
  last_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (torneo_id, user_id),
  UNIQUE (subscription_hash)
);
ALTER TABLE public.torneo_opening_subscription_qa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.torneo_opening_subscription_qa FROM PUBLIC,anon,authenticated,service_role;

CREATE SCHEMA IF NOT EXISTS padbol_qa_opening_notice_private;
REVOKE ALL ON SCHEMA padbol_qa_opening_notice_private FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION padbol_qa_opening_notice_private.registration_opening_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  w public.torneo_registration_window_qa;
  v_revision bigint;
  rec record;
  v_notification bigint;
BEGIN
  -- Only the real transition into open registration dispatches. Manual PUT and
  -- automatic qa_refresh_registration_window both update torneos and reach this trigger.
  IF lower(coalesce(NEW.estado,'')) NOT IN ('abierto','inscripcion','inscripcion_abierta') THEN RETURN NEW; END IF;
  IF lower(coalesce(OLD.estado,'')) IN ('abierto','inscripcion','inscripcion_abierta') THEN RETURN NEW; END IF;
  SELECT * INTO w FROM public.torneo_registration_window_qa WHERE torneo_id=NEW.id FOR UPDATE;
  IF NOT FOUND OR w.modo<>'abierta' THEN RETURN NEW; END IF;
  IF w.closes_at IS NULL OR clock_timestamp()>=w.closes_at THEN RETURN NEW; END IF;
  UPDATE public.torneo_registration_window_qa
    SET open_revision=open_revision+1
    WHERE torneo_id=NEW.id
    RETURNING open_revision INTO v_revision;
  FOR rec IN
    SELECT id,user_id,subscription_hash
    FROM public.torneo_opening_subscription_qa
    WHERE torneo_id=NEW.id AND active=true AND last_open_revision<v_revision
    FOR UPDATE
  LOOP
    INSERT INTO public.notificaciones(user_id,tipo,titulo,mensaje,leida,link)
    VALUES (
      rec.user_id,
      'torneo_apertura_qa',
      'Inscripción abierta',
      'La inscripción de '||NEW.nombre||' ya está abierta. Entrá al torneo para ver equipos, cupos y requisitos.',
      false,
      '/competir?torneo='||NEW.id::text||'&apertura='||v_revision::text||'&suscripcion='||rec.subscription_hash
    ) RETURNING id INTO v_notification;
    UPDATE public.torneo_opening_subscription_qa
      SET last_open_revision=v_revision, last_notification_id=v_notification,
          last_notified_at=clock_timestamp(), updated_at=clock_timestamp()
      WHERE id=rec.id;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION padbol_qa_opening_notice_private.registration_opening_notice() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS qa_registration_opening_notice ON public.torneos;
CREATE TRIGGER qa_registration_opening_notice
  AFTER UPDATE OF estado ON public.torneos
  FOR EACH ROW EXECUTE FUNCTION padbol_qa_opening_notice_private.registration_opening_notice();
COMMIT;
