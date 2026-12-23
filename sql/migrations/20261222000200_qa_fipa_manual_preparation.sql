-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261214184634_qa_fipa_manual_preparation.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
-- QA only via existing strict runtime/client attested installer. No public bypass or GUC.
BEGIN;

DO $$ BEGIN IF to_regprocedure('public.qa_fipa_enrollment_guard()') IS NULL THEN RAISE EXCEPTION 'QA_FIPA_BASE_GUARD_REQUIRED';END IF;END $$;
CREATE TABLE public.qa_fipa_manual_preparation_tx(tx_id bigint not null,torneo_id bigint not null references public.torneos(id),actor_id uuid not null,primary key(tx_id,torneo_id));
ALTER TABLE public.qa_fipa_manual_preparation_tx ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.qa_fipa_manual_preparation_tx FROM PUBLIC,anon,authenticated,service_role;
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
 -- Only the guarded server transaction may insert this unexposed marker.
 IF lower(coalesce(tstate,'')) IN ('planificacion','proximo') AND EXISTS(
  SELECT 1 FROM public.qa_fipa_manual_preparation_tx m JOIN public.user_roles r ON r.user_id=m.actor_id
  WHERE m.tx_id=txid_current() AND m.torneo_id=tid AND (r.role='super_admin' OR (r.role='admin_club' AND r.sede_id=sede))
 ) THEN RETURN NEW; END IF;
 SELECT estado INTO approval FROM public.crm_competition_requests_qa WHERE tipo='fipa' AND torneo_id=tid AND sede_id=sede ORDER BY created_at DESC,id DESC LIMIT 1;
 IF approval IS DISTINCT FROM 'aprobada' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='FIPA_APPROVAL_REQUIRED'; END IF;
 IF lower(coalesce(tstate,'')) NOT IN ('abierto','inscripcion','inscripcion_abierta') THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='FIPA_REGISTRATION_NOT_OPEN'; END IF;
 RETURN NEW;
END $$;
COMMIT;
