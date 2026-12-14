-- QA project only. ROOT must attest exact project before applying. No roles or actors changed.
-- Patch the INSTALLED definition, preserving all later enrollment/privacy/idempotency guards.
BEGIN;
DO $$ BEGIN IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') THEN RAISE EXCEPTION 'QA_REQUESTS_PREREQUISITE_REQUIRED';END IF;END $$;
DO $patch$
DECLARE signature regprocedure; definition text; old text; replacement text;
BEGIN
 signature:=to_regprocedure('public.gestionar_participantes_torneo(bigint,uuid,text,jsonb)');
 IF signature IS NULL THEN RAISE EXCEPTION 'QA_MULTISPORT_RPC_MISSING'; END IF;
 SELECT pg_get_functiondef(signature) INTO definition;
 IF position('qa_multisport_allowed' IN definition)>0 THEN RAISE EXCEPTION 'QA_MULTISPORT_ALREADY_APPLIED'; END IF;
 old:=$old$lim_min integer; lim_max integer;$old$;
 replacement:=$new$lim_min integer; lim_max integer; qa_multisport_allowed boolean:=false;$new$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'QA_MULTISPORT_DECLARATION_DRIFT'; END IF;
 definition:=replace(definition,old,replacement);
 old:=$old$lim_max:=CASE WHEN mode='selecciones' THEN 8 ELSE lim_min END;$old$;
 replacement:=$new$lim_max:=CASE WHEN mode='selecciones' THEN 8 ELSE lim_min END;
 -- Only the already authorized QA non-official workflow is extended. Padbol's existing semantics remain intact.
 qa_multisport_allowed:=coalesce(t.es_prueba IS TRUE AND coalesce(to_jsonb(t)->>'nivel_torneo','')='club_no_oficial' AND (
  (t.deporte='padel' AND t.formato_equipo='dobles' AND mode='dobles') OR
  (t.deporte IN('tenis','pickleball') AND (
    (t.formato_equipo='singles' AND mode IN('dobles','singles')) OR
    (t.formato_equipo='dobles' AND mode='dobles')))
 ),false);$new$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'QA_MULTISPORT_LIMITS_DRIFT'; END IF;
 definition:=replace(definition,old,replacement);
 old:=$old$open_registration AND coalesce(t.deporte='padbol',false)$old$;
 replacement:=$new$open_registration AND (coalesce(t.deporte='padbol',false) OR qa_multisport_allowed)$new$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'QA_MULTISPORT_CAPABILITY_DRIFT'; END IF;
 definition:=replace(definition,old,replacement);
 old:=$old$IF t.deporte IS DISTINCT FROM 'padbol' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported sport';END IF;$old$;
 replacement:=$new$IF t.deporte IS DISTINCT FROM 'padbol' AND NOT coalesce(qa_multisport_allowed,false) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported sport';END IF;$new$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'QA_MULTISPORT_SPORT_GUARD_DRIFT'; END IF;
 definition:=replace(definition,old,replacement);
 EXECUTE definition;
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
