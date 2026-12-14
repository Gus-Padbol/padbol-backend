-- Install only in attested QA project vxikhdulhuvghfqeutnp. No production migration.
BEGIN;
DO $$ BEGIN IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') OR to_regclass('public.sedes_mi_sede_settings') IS NULL THEN RAISE EXCEPTION 'QA_PREREQUISITE_REQUIRED';END IF;END $$;
CREATE OR REPLACE FUNCTION public.assert_court_date_visible_qa(venue bigint,court bigint,start_at timestamptz,finish_at timestamptz) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE rule jsonb;zone text;state text;
BEGIN
 -- Same ordered court locks as existing reservation/calendar guards. Saving
 -- settings uses these locks too, so admission and rule changes serialize.
 PERFORM id FROM public.canchas WHERE sede_id=venue ORDER BY id FOR UPDATE;
 SELECT estado INTO state FROM public.canchas WHERE id=court AND sede_id=venue;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='COURT_VISIBILITY_SCOPE_INVALID';END IF;
 IF state='inactiva' THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='COURT_NOT_VISIBLE';END IF;
 SELECT settings->'canchas_visibilidad'->court::text INTO rule FROM public.sedes_mi_sede_settings WHERE sede_id=venue;
 IF rule IS NULL THEN RETURN;END IF;
 SELECT coalesce(nullif(timezone,''),'America/Argentina/Buenos_Aires') INTO zone FROM public.sedes WHERE id=venue;
 IF start_at<(((rule->>'hasta')::date+1)::timestamp AT TIME ZONE zone) AND ((rule->>'desde')::date::timestamp AT TIME ZONE zone)<finish_at THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='COURT_HIDDEN_FOR_DATE';END IF;
END $$;
REVOKE ALL ON FUNCTION public.assert_court_date_visible_qa(bigint,bigint,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.guard_booking_court_date_qa() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE venue bigint;court bigint;zone text;start_at timestamptz;n jsonb:=to_jsonb(NEW);o jsonb;
BEGIN
 IF lower(coalesce(n->>'estado','')) IN('cancelada','cancelado') THEN RETURN NEW;END IF;
 IF TG_OP='UPDATE' THEN
  o:=to_jsonb(OLD);
  IF (n->'sede_id') IS NOT DISTINCT FROM(o->'sede_id') AND (n->'sede') IS NOT DISTINCT FROM(o->'sede') AND(n->'cancha_id') IS NOT DISTINCT FROM(o->'cancha_id') AND(n->'cancha') IS NOT DISTINCT FROM(o->'cancha') AND(n->'fecha') IS NOT DISTINCT FROM(o->'fecha') AND(n->'hora') IS NOT DISTINCT FROM(o->'hora') AND(n->'hora_inicio') IS NOT DISTINCT FROM(o->'hora_inicio') AND(n->'duracion_minutos') IS NOT DISTINCT FROM(o->'duracion_minutos') AND lower(coalesce(o->>'estado','')) NOT IN('cancelada','cancelado') THEN RETURN NEW;END IF;
 END IF;
 venue:=nullif(n->>'sede_id','')::bigint;
 IF venue IS NULL THEN
  IF (SELECT count(*) FROM public.sedes WHERE nombre=n->>'sede')<>1 THEN
   IF EXISTS(SELECT 1 FROM public.sedes_mi_sede_settings m JOIN public.sedes s ON s.id=m.sede_id WHERE s.nombre=n->>'sede' AND m.settings ? 'canchas_visibilidad') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ACTUAL_VENUE_ID_REQUIRED';END IF;RETURN NEW;
  END IF;
  SELECT id INTO venue FROM public.sedes WHERE nombre=n->>'sede';
 END IF;
 -- Stable court ordinal, never visible-array index.
 court:=nullif(n->>'cancha_id','')::bigint;
 IF court IS NULL THEN SELECT x.id INTO court FROM (SELECT id,coalesce(orden,row_number() OVER(ORDER BY id)::integer) AS ordinal FROM public.canchas WHERE sede_id=venue) x WHERE x.ordinal=nullif(n->>'cancha','')::integer;END IF;
 IF court IS NULL THEN RETURN NEW;END IF; -- existing legacy resolver owns unknown courts
 SELECT coalesce(nullif(timezone,''),'America/Argentina/Buenos_Aires') INTO zone FROM public.sedes WHERE id=venue;
 start_at:=((n->>'fecha')::date+coalesce(nullif(n->>'hora_inicio',''),substring(n->>'hora',1,5))::time) AT TIME ZONE zone;
 PERFORM public.assert_court_date_visible_qa(venue,court,start_at,start_at+coalesce(nullif(n->>'duracion_minutos','')::integer,90)*interval '1 minute');RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_booking_court_date_qa() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_booking_court_date_qa BEFORE INSERT OR UPDATE ON public.reservas FOR EACH ROW EXECUTE FUNCTION public.guard_booking_court_date_qa();
CREATE OR REPLACE FUNCTION public.guard_fixture_court_date_qa() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE venue bigint;
BEGIN
 IF TG_OP='UPDATE' AND NEW.court_id IS NOT DISTINCT FROM OLD.court_id AND NEW.inicio IS NOT DISTINCT FROM OLD.inicio AND NEW.duration_minutes IS NOT DISTINCT FROM OLD.duration_minutes THEN RETURN NEW;END IF;
 SELECT sede_id INTO venue FROM public.canchas WHERE id=NEW.court_id;
 PERFORM public.assert_court_date_visible_qa(venue,NEW.court_id,NEW.inicio,NEW.inicio+NEW.duration_minutes*interval '1 minute');RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_fixture_court_date_qa() FROM PUBLIC,anon,authenticated,service_role;
DO $$ DECLARE tab text;BEGIN FOREACH tab IN ARRAY ARRAY['torneo_partidos_programacion','torneo_nations_programacion'] LOOP IF to_regclass('public.'||tab) IS NOT NULL THEN EXECUTE format('CREATE TRIGGER guard_fixture_court_date_qa BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.guard_fixture_court_date_qa()',tab);END IF;END LOOP;END $$;
COMMIT;
