-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261214171358_qa_fipa_enrollment_guard.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
-- Install only through the existing strict QA runtime/client attestation, never as loose SQL in production.
BEGIN;

CREATE OR REPLACE FUNCTION public.qa_fipa_roster_adds(p_new jsonb,p_old jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public AS $$
DECLARE item jsonb; previous jsonb; entry_key text; pos bigint; n jsonb:=coalesce(p_new,'[]'::jsonb); o jsonb:=coalesce(p_old,'[]'::jsonb);
BEGIN
 IF n=o THEN RETURN false; END IF;
 IF jsonb_typeof(n)<>'array' OR jsonb_typeof(o)<>'array' THEN RETURN true; END IF;
 FOR item,pos IN SELECT value,ordinality FROM jsonb_array_elements(n) WITH ORDINALITY LOOP
  entry_key:=coalesce(item->>'participante_id',item->>'user_id',item->>'id',lower(item->>'email'));
  IF entry_key IS NULL THEN previous:=o->((pos-1)::integer);
  ELSE SELECT value INTO previous FROM jsonb_array_elements(o) WHERE coalesce(value->>'participante_id',value->>'user_id',value->>'id',lower(value->>'email'))=entry_key LIMIT 1; END IF;
  IF previous IS NULL THEN RETURN true; END IF;
  IF lower(coalesce(item->>'estado','')) IN ('pendiente','pending','solicitado') AND lower(coalesce(previous->>'estado','')) IN ('rechazado','rejected','cancelado','vencido','declined') THEN RETURN true; END IF;
  IF lower(coalesce(item->>'estado','confirmado')) IN ('aceptado','accepted','confirmado','confirmada','confirmed','activo') AND lower(coalesce(previous->>'estado','confirmado')) NOT IN ('aceptado','accepted','confirmado','confirmada','confirmed','activo') THEN RETURN true; END IF;
 END LOOP;
 RETURN false;
END $$;
CREATE OR REPLACE FUNCTION public.qa_fipa_enrollment_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE n jsonb:=to_jsonb(NEW);o jsonb;tid bigint;sede bigint;level text;tstate text;approval text;needs_guard boolean:=TG_OP='INSERT';
BEGIN
 IF TG_OP='UPDATE' THEN o:=to_jsonb(OLD); END IF;
 tid:=nullif(n->>'torneo_id','')::bigint;
 IF tid IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  needs_guard:=(n->>'torneo_id') IS DISTINCT FROM (o->>'torneo_id');
  IF TG_TABLE_NAME='equipos' THEN
   needs_guard:=needs_guard OR public.qa_fipa_roster_adds(n->'jugadores',o->'jugadores') OR public.qa_fipa_roster_adds(n->'solicitudes',o->'solicitudes') OR (lower(coalesce(n->>'inscripcion_estado','')) IN ('confirmado','confirmada','confirmed') AND lower(coalesce(o->>'inscripcion_estado','')) NOT IN ('confirmado','confirmada','confirmed'));
  ELSIF TG_TABLE_NAME='torneo_participante_equipos' THEN
   needs_guard:=needs_guard OR (n->>'equipo_id') IS DISTINCT FROM (o->>'equipo_id') OR (n->>'participante_id') IS DISTINCT FROM (o->>'participante_id');
  ELSIF TG_TABLE_NAME='jugadores_torneo' THEN
   needs_guard:=needs_guard OR (n->>'user_id') IS DISTINCT FROM (o->>'user_id');
  END IF;
 END IF;
 IF NOT needs_guard THEN RETURN NEW; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('qa-fipa-tournament:'||tid::text,0)) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='FIPA_GATE_RETRY'; END IF;
 BEGIN SELECT sede_id,nivel_torneo,estado INTO sede,level,tstate FROM public.torneos WHERE id=tid FOR SHARE NOWAIT;
 EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='FIPA_GATE_RETRY'; END;
 IF NOT FOUND THEN RETURN NEW; END IF; -- FK/ordinary handlers retain their original missing-row semantics.
 IF lower(coalesce(level,''))<>'club_oficial' THEN RETURN NEW; END IF;
 SELECT estado INTO approval FROM public.crm_competition_requests_qa WHERE tipo='fipa' AND torneo_id=tid AND sede_id=sede ORDER BY created_at DESC,id DESC LIMIT 1;
 IF approval IS DISTINCT FROM 'aprobada' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='FIPA_APPROVAL_REQUIRED'; END IF;
 IF lower(coalesce(tstate,'')) NOT IN ('abierto','inscripcion','inscripcion_abierta') THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='FIPA_REGISTRATION_NOT_OPEN'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.qa_fipa_roster_adds(jsonb,jsonb) OWNER TO postgres;
ALTER FUNCTION public.qa_fipa_enrollment_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.qa_fipa_roster_adds(jsonb,jsonb),public.qa_fipa_enrollment_guard() FROM PUBLIC,anon,authenticated,service_role;
DO $$ DECLARE tab text; BEGIN
 FOREACH tab IN ARRAY ARRAY['equipos','jugadores_torneo','torneo_participante_equipos'] LOOP
  IF to_regclass('public.'||tab) IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.'||tab) AND tgname='qa_fipa_enrollment_guard') THEN EXECUTE format('CREATE TRIGGER qa_fipa_enrollment_guard BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.qa_fipa_enrollment_guard()',tab); END IF;
  END IF;
 END LOOP;
END $$;
COMMIT;
