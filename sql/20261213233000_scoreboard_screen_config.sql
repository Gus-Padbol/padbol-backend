BEGIN;
ALTER TABLE public.sedes ADD COLUMN IF NOT EXISTS scoreboard_screen_config jsonb;
CREATE OR REPLACE FUNCTION public.guard_scoreboard_screen_config_write()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.scoreboard_screen_config IS DISTINCT FROM OLD.scoreboard_screen_config AND current_user NOT IN('postgres','service_role','supabase_admin') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Use the authorized screen configuration endpoint';END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_scoreboard_screen_config_write ON public.sedes;
CREATE TRIGGER guard_scoreboard_screen_config_write BEFORE UPDATE OF scoreboard_screen_config ON public.sedes FOR EACH ROW EXECUTE FUNCTION public.guard_scoreboard_screen_config_write();
CREATE OR REPLACE FUNCTION public.scoreboard_screen_config_save(p_sede bigint,p_actor uuid,p_expected integer,p_config jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor public.user_roles; current_config jsonb;revision integer;stored jsonb;
BEGIN
 SELECT * INTO actor FROM public.user_roles WHERE user_id=p_actor FOR SHARE;
 IF NOT FOUND OR actor.role NOT IN('super_admin','admin_club','admin_sede') OR(actor.role<>'super_admin' AND actor.sede_id IS DISTINCT FROM p_sede)THEN RETURN jsonb_build_object('status','forbidden');END IF;
 SELECT scoreboard_screen_config INTO current_config FROM public.sedes WHERE id=p_sede FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','forbidden');END IF;
 revision:=coalesce((current_config->>'revision')::integer,0);
 IF p_expected IS NULL OR p_expected<>revision THEN RETURN jsonb_build_object('status','conflict');END IF;
 IF jsonb_typeof(p_config)<>'object' OR jsonb_typeof(p_config->'lista')<>'array' OR octet_length(p_config::text)>800000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid screen config';END IF;
 stored:=p_config||jsonb_build_object('revision',revision+1);
 UPDATE public.sedes SET scoreboard_screen_config=stored WHERE id=p_sede;
 RETURN jsonb_build_object('status','saved','sede_id',p_sede,'revision',revision+1,'config',stored);
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_screen_config_save(bigint,uuid,integer,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.scoreboard_screen_config_save(bigint,uuid,integer,jsonb) TO service_role;
ALTER TABLE public.scoreboard_partidos ADD COLUMN IF NOT EXISTS tv_pause_started_at timestamptz;
CREATE OR REPLACE FUNCTION public.scoreboard_pause_presentation_time()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $pause$
BEGIN
 IF NEW.cronometro_pausado IS TRUE AND OLD.cronometro_pausado IS DISTINCT FROM TRUE THEN NEW.tv_pause_started_at:=clock_timestamp();
 ELSIF NEW.cronometro_pausado IS FALSE THEN NEW.tv_pause_started_at:=NULL;
 ELSE NEW.tv_pause_started_at:=OLD.tv_pause_started_at;
 END IF;
 RETURN NEW;
END $pause$;
DROP TRIGGER IF EXISTS scoreboard_pause_presentation_time ON public.scoreboard_partidos;
CREATE TRIGGER scoreboard_pause_presentation_time BEFORE UPDATE ON public.scoreboard_partidos FOR EACH ROW EXECUTE FUNCTION public.scoreboard_pause_presentation_time();
NOTIFY pgrst,'reload schema';
COMMIT;
