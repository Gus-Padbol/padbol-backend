-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261214195014_torneo_calendar_qa.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
-- QA only; ROOT attests exact QA runtime/client before applying.
BEGIN;

CREATE TABLE public.torneo_calendar_qa(torneo_id bigint primary key references public.torneos(id),cancha_ids bigint[] not null,hora_primer_partido time not null,bloquear_agenda boolean not null,modo text not null default 'abierta' check(modo in('abierta','relampago')),revision integer not null default 1,created_by uuid not null,reservas_existentes integer not null default 0,created_at timestamptz not null default clock_timestamp());
CREATE TABLE public.torneo_court_holds_qa(torneo_id bigint not null references public.torneos(id),sede_id bigint not null references public.sedes(id),court_id bigint not null references public.canchas(id),court_number integer not null,desde date not null,hasta date not null,bloquear_agenda boolean not null,primary key(torneo_id,court_id),check(desde<=hasta));
CREATE INDEX torneo_court_holds_qa_lookup ON public.torneo_court_holds_qa(sede_id,desde,hasta);
CREATE TABLE public.torneo_calendar_operations_qa(sede_id bigint not null,actor_id uuid not null,idempotency_key text not null,payload_hash text not null,torneo_id bigint not null references public.torneos(id),primary key(sede_id,actor_id,idempotency_key));
ALTER TABLE public.torneo_calendar_qa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.torneo_court_holds_qa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.torneo_calendar_operations_qa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.torneo_calendar_qa,public.torneo_court_holds_qa,public.torneo_calendar_operations_qa FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.torneo_court_holds_qa TO service_role;
-- Only new/reassigned/reactivated reservations are checked. Existing confirmed
-- reservations are retained, including payment/notes updates in the same slot.
CREATE FUNCTION public.proteger_reserva_torneo_calendario_qa() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE venue bigint; court bigint; zone text; start_at timestamptz; finish_at timestamptz; n jsonb:=to_jsonb(NEW);
BEGIN
 IF lower(coalesce(NEW.estado,'')) IN('cancelada','cancelado') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.sede_id IS NOT DISTINCT FROM OLD.sede_id AND NEW.sede IS NOT DISTINCT FROM OLD.sede AND NEW.cancha IS NOT DISTINCT FROM OLD.cancha AND (to_jsonb(NEW)->>'cancha_id') IS NOT DISTINCT FROM (to_jsonb(OLD)->>'cancha_id') AND NEW.fecha IS NOT DISTINCT FROM OLD.fecha AND NEW.hora IS NOT DISTINCT FROM OLD.hora AND NEW.duracion_minutos IS NOT DISTINCT FROM OLD.duracion_minutos AND lower(coalesce(OLD.estado,'')) NOT IN('cancelada','cancelado') THEN RETURN NEW; END IF;
 venue:=NEW.sede_id;
 IF venue IS NULL THEN
  IF (SELECT count(*) FROM public.sedes WHERE nombre=NEW.sede)<>1 THEN
   IF EXISTS(SELECT 1 FROM public.torneo_court_holds_qa h JOIN public.sedes s ON s.id=h.sede_id WHERE s.nombre=NEW.sede) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ACTUAL_VENUE_ID_REQUIRED'; END IF;
   RETURN NEW;
  END IF;
  SELECT id INTO venue FROM public.sedes WHERE nombre=NEW.sede;
 END IF;
 -- Same full ordered court locks as existing fixture/reservation guards.
 PERFORM id FROM public.canchas WHERE sede_id=venue ORDER BY id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM public.torneo_court_holds_qa WHERE sede_id=venue) THEN RETURN NEW;END IF;
 SELECT coalesce(nullif(timezone,''),'America/Argentina/Buenos_Aires') INTO zone FROM public.sedes WHERE id=venue;
 start_at:=(NEW.fecha::date+coalesce(nullif(n->>'hora_inicio',''),substring(NEW.hora,1,5))::time) AT TIME ZONE zone;
 finish_at:=start_at+coalesce(NEW.duracion_minutos,90)*interval '1 minute';
 IF EXISTS(SELECT 1 FROM public.torneo_court_holds_qa h JOIN public.torneos t ON t.id=h.torneo_id WHERE h.sede_id=venue AND ((nullif(n->>'cancha_id','') IS NOT NULL AND h.court_id=(n->>'cancha_id')::bigint) OR (nullif(n->>'cancha_id','') IS NULL AND h.court_number=NEW.cancha)) AND start_at<((h.hasta+1)::timestamp AT TIME ZONE zone) AND (h.desde::timestamp AT TIME ZONE zone)<finish_at AND h.bloquear_agenda AND t.estado NOT IN('cancelado','finalizado')) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='COURT_RESERVED_FOR_TOURNAMENT';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.proteger_reserva_torneo_calendario_qa() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER proteger_reserva_torneo_calendario_qa BEFORE INSERT OR UPDATE ON public.reservas FOR EACH ROW EXECUTE FUNCTION public.proteger_reserva_torneo_calendario_qa();
-- Existing generic PATCH cannot silently leave persisted court dates stale.
CREATE FUNCTION public.proteger_fechas_torneo_calendario_qa() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF (NEW.sede_id IS DISTINCT FROM OLD.sede_id OR NEW.fecha_inicio IS DISTINCT FROM OLD.fecha_inicio OR NEW.fecha_fin IS DISTINCT FROM OLD.fecha_fin OR NEW.deporte IS DISTINCT FROM OLD.deporte) AND EXISTS(SELECT 1 FROM public.torneo_calendar_qa WHERE torneo_id=OLD.id) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='TOURNAMENT_CALENDAR_CONFIGURED';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.proteger_fechas_torneo_calendario_qa() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER proteger_fechas_torneo_calendario_qa BEFORE UPDATE ON public.torneos FOR EACH ROW EXECUTE FUNCTION public.proteger_fechas_torneo_calendario_qa();
CREATE FUNCTION public.proteger_fixture_torneo_calendario_qa() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE zone text;venue bigint;
BEGIN
 SELECT sede_id INTO venue FROM public.canchas WHERE id=NEW.court_id;
 PERFORM id FROM public.canchas WHERE sede_id=venue ORDER BY id FOR UPDATE;
 SELECT coalesce(nullif(timezone,''),'America/Argentina/Buenos_Aires') INTO zone FROM public.sedes WHERE id=venue;
 IF EXISTS(SELECT 1 FROM public.torneo_calendar_qa WHERE torneo_id=NEW.torneo_id) AND NOT EXISTS(SELECT 1 FROM public.torneo_court_holds_qa WHERE torneo_id=NEW.torneo_id AND court_id=NEW.court_id) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='CALENDAR_COURT_NOT_SELECTED';END IF;
 IF EXISTS(SELECT 1 FROM public.torneo_court_holds_qa h JOIN public.torneos t ON t.id=h.torneo_id WHERE h.court_id=NEW.court_id AND h.bloquear_agenda AND h.torneo_id<>NEW.torneo_id AND t.estado NOT IN('cancelado','finalizado') AND NEW.inicio<((h.hasta+1)::timestamp AT TIME ZONE zone) AND (h.desde::timestamp AT TIME ZONE zone)<NEW.inicio+NEW.duration_minutes*interval '1 minute') THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='FIXTURE_CONFLICTS_WITH_TOURNAMENT_CALENDAR';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.proteger_fixture_torneo_calendario_qa() FROM PUBLIC,anon,authenticated,service_role;
DO $$ DECLARE tab text;BEGIN FOREACH tab IN ARRAY ARRAY['torneo_partidos_programacion','torneo_nations_programacion'] LOOP IF to_regclass('public.'||tab) IS NOT NULL THEN EXECUTE format('CREATE TRIGGER proteger_fixture_torneo_calendario_qa BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.proteger_fixture_torneo_calendario_qa()',tab);END IF;END LOOP;END $$;
COMMIT;
