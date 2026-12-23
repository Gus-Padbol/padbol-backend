-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261214195156_torneo_registration_window_qa.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
-- QA only. No cron, jobs, outbound delivery or client-set clock.
BEGIN;

DO $$ BEGIN IF to_regclass('public.qa_fipa_manual_preparation_tx') IS NULL OR to_regclass('public.crm_competition_requests_qa') IS NULL THEN RAISE EXCEPTION 'QA_FIPA_PREREQUISITE_REQUIRED';END IF;END $$;
CREATE TABLE public.torneo_registration_window_qa (
 torneo_id bigint primary key references public.torneos(id),modo text not null check(modo in('abierta','relampago')),
 cierre date,apertura_fecha date,apertura_hora time,opens_at timestamptz,closes_at timestamptz,timezone text not null,created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 check((modo='relampago' and cierre is null and opens_at is null and closes_at is null and apertura_fecha is null and apertura_hora is null) or (modo='abierta' and cierre is not null and closes_at is not null)),
 check((apertura_fecha is null and apertura_hora is null and opens_at is null) or (apertura_fecha is not null and apertura_hora is not null and opens_at is not null)),
 check(opens_at is null or opens_at<closes_at)
);
ALTER TABLE public.torneo_registration_window_qa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.torneo_registration_window_qa FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.qa_refresh_registration_window(p_tid bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE w public.torneo_registration_window_qa;t public.torneos;clock timestamptz;approval text;state text;allowed boolean:=false;approved boolean:=true;
BEGIN
 SELECT * INTO w FROM public.torneo_registration_window_qa WHERE torneo_id=p_tid;
 IF NOT FOUND THEN RETURN NULL;END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('qa-fipa-tournament:'||p_tid::text,0)) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='REGISTRATION_WINDOW_RETRY';END IF;
 SELECT * INTO t FROM public.torneos WHERE id=p_tid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='TOURNAMENT_NOT_FOUND';END IF;
 clock:=clock_timestamp();
 IF lower(coalesce(t.nivel_torneo,''))='club_oficial' THEN
  SELECT estado INTO approval FROM public.crm_competition_requests_qa WHERE tipo='fipa' AND torneo_id=t.id AND sede_id=t.sede_id ORDER BY created_at DESC,id DESC LIMIT 1;
  approved:=coalesce(approval='aprobada',false);
 END IF;
 IF w.modo='relampago' THEN state:='sin_inscripcion';
 ELSIF t.estado NOT IN('planificacion','proximo','abierto','inscripcion','inscripcion_abierta') THEN state:='cerrada';
 ELSIF clock>=w.closes_at THEN state:='cerrada';
 ELSIF NOT approved THEN state:='pendiente_fipa';
 ELSIF w.opens_at IS NOT NULL AND clock<w.opens_at THEN state:='programada';
 ELSIF t.estado IN('abierto','inscripcion','inscripcion_abierta') THEN state:='abierta';allowed:=true;
 ELSIF w.opens_at IS NOT NULL AND clock>=w.opens_at THEN
  UPDATE public.torneos SET estado='inscripcion' WHERE id=t.id; t.estado:='inscripcion';state:='abierta';allowed:=true;
 ELSE state:='pendiente_apertura';END IF;
 RETURN jsonb_build_object('modo',w.modo,'estado',state,'estado_torneo',t.estado,'permite_inscripcion',allowed,'permite_preparacion_manual',w.modo='abierta' AND clock<w.closes_at AND t.estado IN('planificacion','proximo'),'cierre',w.cierre,'apertura_auto',CASE WHEN w.opens_at IS NULL THEN NULL ELSE jsonb_build_object('fecha',w.apertura_fecha,'hora',to_char(w.apertura_hora,'HH24:MI')) END,'opens_at',w.opens_at,'closes_at',w.closes_at,'timezone',w.timezone,'server_now',clock,'autorizacion_fipa',CASE WHEN lower(coalesce(t.nivel_torneo,''))='club_oficial' THEN coalesce(approval,'sin_solicitud') ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.qa_refresh_registration_window(bigint) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.qa_registration_open_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE w public.torneo_registration_window_qa;approval text;
BEGIN
 IF NEW.fecha_apertura_inscripcion IS DISTINCT FROM OLD.fecha_apertura_inscripcion AND EXISTS(SELECT 1 FROM public.torneo_registration_window_qa x WHERE x.torneo_id=NEW.id AND x.opens_at IS DISTINCT FROM NEW.fecha_apertura_inscripcion) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='REGISTRATION_WINDOW_CONFIGURED';END IF;
 IF lower(coalesce(NEW.estado,'')) NOT IN('abierto','inscripcion','inscripcion_abierta') OR lower(coalesce(OLD.estado,'')) IN('abierto','inscripcion','inscripcion_abierta') THEN RETURN NEW;END IF;
 SELECT * INTO w FROM public.torneo_registration_window_qa WHERE torneo_id=NEW.id;IF NOT FOUND THEN RETURN NEW;END IF;
 IF OLD.estado NOT IN('planificacion','proximo') THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='REGISTRATION_NOT_OPEN';END IF;
 IF w.modo='relampago' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='LIGHTNING_HAS_NO_REGISTRATION';END IF;
 IF clock_timestamp()>=w.closes_at THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='REGISTRATION_CLOSED';END IF;
 IF w.opens_at IS NOT NULL AND clock_timestamp()<w.opens_at THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='REGISTRATION_NOT_OPEN';END IF;
 IF lower(coalesce(NEW.nivel_torneo,''))='club_oficial' THEN
  SELECT estado INTO approval FROM public.crm_competition_requests_qa WHERE tipo='fipa' AND torneo_id=NEW.id AND sede_id=NEW.sede_id ORDER BY created_at DESC,id DESC LIMIT 1;
  IF approval IS DISTINCT FROM 'aprobada' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='FIPA_APPROVAL_REQUIRED';END IF;
 END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.qa_registration_open_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER qa_registration_open_guard BEFORE UPDATE ON public.torneos FOR EACH ROW EXECUTE FUNCTION public.qa_registration_open_guard();
CREATE FUNCTION public.qa_registration_new_entry_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE tid bigint;n jsonb:=to_jsonb(NEW);state jsonb;phase text;sede bigint;
BEGIN
 tid:=nullif(n->>'torneo_id','')::bigint;IF tid IS NULL THEN RETURN NEW;END IF;
 -- Updates completing the same team/roster/name/claim stay under existing
 -- consent, identity, fixture and readiness guards. This gate only prevents new entry.
 IF TG_OP='UPDATE' AND (to_jsonb(OLD)->>'torneo_id') IS NOT DISTINCT FROM (n->>'torneo_id') THEN RETURN NEW;END IF;
 IF NOT EXISTS(SELECT 1 FROM public.torneo_registration_window_qa WHERE torneo_id=tid) THEN RETURN NEW;END IF;
 SELECT sede_id,estado INTO sede,phase FROM public.torneos WHERE id=tid;
 IF phase IN('planificacion','proximo') AND EXISTS(SELECT 1 FROM public.torneo_registration_window_qa WHERE torneo_id=tid AND modo='abierta' AND clock_timestamp()<closes_at) AND EXISTS(SELECT 1 FROM public.qa_fipa_manual_preparation_tx m JOIN public.user_roles r ON r.user_id=m.actor_id WHERE m.tx_id=txid_current() AND m.torneo_id=tid AND (r.role='super_admin' OR r.role='admin_club' AND r.sede_id=sede)) THEN RETURN NEW;END IF;
 state:=public.qa_refresh_registration_window(tid);
 IF coalesce((state->>'permite_inscripcion')::boolean,false) IS DISTINCT FROM true THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE=CASE WHEN state->>'modo'='relampago' THEN 'LIGHTNING_HAS_NO_REGISTRATION' WHEN state->>'estado'='pendiente_fipa' THEN 'FIPA_APPROVAL_REQUIRED' WHEN state->>'estado'='cerrada' THEN 'REGISTRATION_CLOSED' ELSE 'REGISTRATION_NOT_OPEN' END;
 END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.qa_registration_new_entry_guard() FROM PUBLIC,anon,authenticated,service_role;
DO $$ DECLARE tab text;BEGIN FOREACH tab IN ARRAY ARRAY['equipos','jugadores_torneo'] LOOP IF to_regclass('public.'||tab) IS NOT NULL THEN EXECUTE format('CREATE TRIGGER qa_0_registration_new_entry_guard BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.qa_registration_new_entry_guard()',tab);END IF;END LOOP;END $$;
COMMIT;
