-- QA697 rollback proposal. Destructive: drops cancellation history columns.
-- It reverses the exact RPC body patch (preserving the currently deployed
-- definition) before dropping the cancellation fields; it does not restore
-- memberships released by cancellation. Do not apply remotely from candidate.
BEGIN;

DO $qa697_rpc_unpatch$
DECLARE
  sig regprocedure;
  def text;
  patched text;
  baseline text;
BEGIN
  sig := to_regprocedure('public.gestionar_participantes_torneo(bigint,uuid,text,jsonb)');
  IF sig IS NULL THEN RAISE EXCEPTION 'QA697_RPC_MISSING'; END IF;
  SELECT pg_get_functiondef(sig) INTO def;

  patched := $patched$SELECT coalesce(jsonb_agg(to_jsonb(eq) ORDER BY eq.id),'[]'::jsonb) INTO teams FROM public.equipos eq WHERE eq.torneo_id=t.id AND eq.cancelado_at IS NULL AND
   (manage$patched$;
  baseline := $baseline$SELECT coalesce(jsonb_agg(to_jsonb(eq) ORDER BY eq.id),'[]'::jsonb) INTO teams FROM public.equipos eq WHERE eq.torneo_id=t.id AND
   (manage$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$'inscrito',EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe JOIN public.equipos eq ON eq.id=pe.equipo_id AND eq.torneo_id=pe.torneo_id WHERE pe.torneo_id=t.id AND pe.participante_id=x.id AND eq.cancelado_at IS NULL),$patched$;
  baseline := $baseline$'inscrito',EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe WHERE pe.torneo_id=t.id AND pe.participante_id=x.id),$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$AND NOT EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=x.id AND eq_cancel.cancelado_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM public.torneo_participantes self WHERE self.torneo_id=t.id AND self.linked_user_id=p_actor_id) AND NOT EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND old.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text)) ORDER BY x.created_at,x.id)$patched$;
  baseline := $baseline$AND NOT EXISTS(SELECT 1 FROM public.torneo_participantes self WHERE self.torneo_id=t.id AND self.linked_user_id=p_actor_id) AND NOT EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text)) ORDER BY x.created_at,x.id)$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$    SELECT * INTO p FROM public.torneo_participantes WHERE id=participant AND torneo_id=t.id;
    IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND p.linked_user_id IS DISTINCT FROM p_actor_id) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant scope denied';END IF;
    IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=p.id AND eq_cancel.cancelado_at IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Participant belongs to cancelled team';END IF;$patched$;
  baseline := $baseline$    SELECT * INTO p FROM public.torneo_participantes WHERE id=participant AND torneo_id=t.id;
    IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND p.linked_user_id IS DISTINCT FROM p_actor_id) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant scope denied';END IF;$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$  IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe JOIN public.equipos eq ON eq.id=pe.equipo_id AND eq.torneo_id=pe.torneo_id WHERE pe.torneo_id=t.id AND pe.participante_id=ANY(selected) AND eq.cancelado_at IS NULL) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Participant already enrolled';END IF;$patched$;
  baseline := $baseline$  IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos WHERE torneo_id=t.id AND participante_id=ANY(selected)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Participant already enrolled';END IF;$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$IF EXISTS(SELECT 1 FROM public.equipos eq CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(eq.jugadores)='array' THEN eq.jugadores ELSE '[]'::jsonb END) j
   WHERE eq.torneo_id=t.id AND eq.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id')) IN(SELECT linked_user_id::text FROM public.torneo_participantes WHERE id=ANY(selected) AND linked_user_id IS NOT NULL)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already enrolled';END IF;$patched$;
  baseline := $baseline$IF EXISTS(SELECT 1 FROM public.equipos eq CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(eq.jugadores)='array' THEN eq.jugadores ELSE '[]'::jsonb END) j
   WHERE eq.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id')) IN(SELECT linked_user_id::text FROM public.torneo_participantes WHERE id=ANY(selected) AND linked_user_id IS NOT NULL)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already enrolled';END IF;$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$  SELECT * INTO p FROM public.torneo_participantes WHERE id=(p_payload->>'participante_id')::uuid AND torneo_id=t.id FOR UPDATE;
  IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND NOT EXISTS(SELECT 1 FROM public.torneo_participante_equipos own WHERE own.participante_id=p.id AND own.torneo_id=t.id)) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant claim scope denied';END IF;
  IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=p.id AND eq_cancel.cancelado_at IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Participant belongs to cancelled team';END IF;$patched$;
  baseline := $baseline$  SELECT * INTO p FROM public.torneo_participantes WHERE id=(p_payload->>'participante_id')::uuid AND torneo_id=t.id FOR UPDATE;
  IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND NOT EXISTS(SELECT 1 FROM public.torneo_participante_equipos own WHERE own.participante_id=p.id AND own.torneo_id=t.id)) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant claim scope denied';END IF;$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND old.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$patched$;
  baseline := $baseline$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$   IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=p.id AND eq_cancel.cancelado_at IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Participant belongs to cancelled team';END IF;
   IF p.tipo_identidad<>'generico' OR p.linked_user_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Identity already linked';END IF;$patched$;
  baseline := $baseline$   IF p.tipo_identidad<>'generico' OR p.linked_user_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Identity already linked';END IF;$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;

  patched := $patched$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND old.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id'))=v.user_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$patched$;
  baseline := $baseline$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id'))=v.user_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$baseline$;
  IF position(patched IN def) > 0 THEN
    def := replace(def, patched, baseline);
  END IF;


  IF position('cancelado_at' IN def) > 0 OR position('Participant belongs to cancelled team' IN def) > 0 THEN
    RAISE EXCEPTION 'QA697_RPC_UNPATCH_UNVERIFIED';
  END IF;
  EXECUTE def;
END $qa697_rpc_unpatch$;

DROP TRIGGER IF EXISTS qa697_equipos_cancelacion_writer_guard ON public.equipos;
DROP FUNCTION IF EXISTS public.qa697_guard_equipo_cancelacion();
DROP POLICY IF EXISTS qa697_equipos_cancelacion_select_guard ON public.equipos;
DROP POLICY IF EXISTS qa697_equipos_cancelacion_insert_guard ON public.equipos;
DROP POLICY IF EXISTS qa697_equipos_cancelacion_update_guard ON public.equipos;
DROP INDEX IF EXISTS public.qa697_equipos_cancelado_activo_idx;
ALTER TABLE public.equipos DROP CONSTRAINT IF EXISTS qa697_equipos_cancelacion_consistente;
ALTER TABLE public.equipos
  DROP COLUMN IF EXISTS cancelacion_motivo,
  DROP COLUMN IF EXISTS cancelado_por,
  DROP COLUMN IF EXISTS cancelado_at;
COMMIT;
