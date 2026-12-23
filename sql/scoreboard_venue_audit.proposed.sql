-- LOCAL PROPOSAL — NOT APPLIED. Never run this against any live database.
--
-- Scoreboard clock START/PAUSE venue audit (REV3). PostgreSQL cannot call a Node
-- helper, so the audit is added as SQL wrappers that forward to the ORIGINAL
-- public.scoreboard_commit_mutation / scoreboard_commit_casual_mutation in the
-- SAME transaction, then append a static row before returning. Old signatures
-- remain intact; new names resolve uniquely.
--
-- Lock order (both wrappers): global occupancy advisory lock FIRST, then role
-- rows (share), then venue (no key update), then board (update), revalidating
-- the locked board still matches the venue.
--
-- After any eventual pgrst schema cache reload: NOTIFY pgrst, 'reload schema';
-- (do NOT run this here).

-- ---------------------------------------------------------------------------
-- 1) Audited standard wrapper (clock start/pause only: p_kind='update').
--    Required p_audit_context is placed BEFORE the old optional defaults.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.scoreboard_commit_mutation_audited(
  p_id uuid, p_expected_updated_at timestamptz, p_next jsonb, p_kind text,
  p_audit_context jsonb,
  p_history jsonb DEFAULT NULL, p_history_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor_id   uuid;
  v_actor_name text;
  v_accion     text;
  v_role       text;
  v_grant_sede bigint;
  v_grants     integer;
  v_board_sede bigint;
  v_result     jsonb;
  v_summary    text;
  v_current    public.scoreboard_partidos%ROWTYPE;
  v_next       public.scoreboard_partidos%ROWTYPE;
  v_grant      record;
  v_is_clock   boolean := false;
BEGIN
  IF p_audit_context IS NULL OR jsonb_typeof(p_audit_context) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
  END IF;
  v_actor_id   := (p_audit_context->>'actor_id')::uuid;
  v_actor_name := left(p_audit_context->>'actor_name', 200);
  v_accion     := p_audit_context->>'accion';
  IF v_actor_id IS NULL OR v_accion IS NULL OR v_accion NOT IN (
       'scoreboard:clock:start','scoreboard:clock:pause','scoreboard:point','scoreboard:undo','scoreboard:tiebreak','scoreboard:reset') THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit action';
  END IF;

  -- Accion -> original kind + history invariants (point/undo carry history; tiebreak/reset/clock are 'update').
  IF v_accion IN ('scoreboard:clock:start','scoreboard:clock:pause') THEN
    IF p_kind IS DISTINCT FROM 'update' OR p_history IS NOT NULL OR p_history_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_UPDATE_ONLY';
    END IF;
    v_is_clock := true;
  ELSIF v_accion = 'scoreboard:point' THEN
    IF p_kind IS DISTINCT FROM 'point' OR jsonb_typeof(p_history) IS DISTINCT FROM 'object' OR p_history_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_POINT_REQUIRES_HISTORY';
    END IF;
  ELSIF v_accion = 'scoreboard:undo' THEN
    IF (p_kind IS DISTINCT FROM 'undo' OR p_history_id IS NULL OR p_history IS NOT NULL) AND
       (p_kind IS DISTINCT FROM 'update' OR p_history_id IS NOT NULL OR p_history IS NOT NULL) THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_UNDO_REQUIRES_HISTORY_ID';
    END IF;
  ELSIF v_accion IN ('scoreboard:tiebreak','scoreboard:reset') THEN
    IF p_kind IS DISTINCT FROM 'update' OR p_history IS NOT NULL OR p_history_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_UPDATE_ONLY';
    END IF;
  END IF;

  -- Global occupancy advisory lock FIRST (same key as the existing manual/scoreboard order guards).
  PERFORM pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));

  SELECT sede_id INTO v_board_sede FROM public.scoreboard_partidos WHERE id = p_id;
  IF v_board_sede IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='SCOREBOARD_NOT_FOUND'; END IF;

  v_grants := 0;
  FOR v_grant IN SELECT role,sede_id FROM public.user_roles WHERE user_id=v_actor_id FOR SHARE LOOP
    v_grants := v_grants + 1; v_role := v_grant.role; v_grant_sede := v_grant.sede_id;
  END LOOP;
  IF v_grants <> 1 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_ROLE_AMBIGUOUS'; END IF;
  IF (v_role = 'super_admin' OR (v_role = 'admin_club' AND v_grant_sede = v_board_sede)) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_ROLE_FORBIDDEN';
  END IF;

  PERFORM 1 FROM public.sedes WHERE id = v_board_sede FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='SEDE_NOT_FOUND'; END IF;

  SELECT * INTO v_current FROM public.scoreboard_partidos WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='SCOREBOARD_NOT_FOUND'; END IF;
  IF v_current.sede_id IS DISTINCT FROM v_board_sede THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_ROLE_FORBIDDEN';
  END IF;
  IF v_current.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN NULL; END IF;

  IF jsonb_typeof(p_next) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_UPDATE_ONLY';
  END IF;
  v_next := jsonb_populate_record(v_current, p_next);
  -- Preserve the existing legacy embedded-history undo when there is no
  -- external history row. It remains an original update, never a new point.
  IF v_accion='scoreboard:undo' AND p_kind='update' AND
     (jsonb_typeof(v_current.historial_puntos) IS DISTINCT FROM 'array' OR jsonb_array_length(v_current.historial_puntos)=0) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_UNDO_REQUIRES_HISTORY_ID';
  END IF;
  IF NOT v_is_clock AND p_kind='update' AND (to_jsonb(v_next)-'updated_at') IS NOT DISTINCT FROM (to_jsonb(v_current)-'updated_at') THEN
    RETURN to_jsonb(v_current)-'control_token_hash'-'control_token_created_at'-'control_token_revoked_at';
  END IF;

  -- Clock-only validation + exact no-op (only for clock actions).
  IF v_is_clock THEN
    IF (to_jsonb(v_next) - ARRAY['estado','cronometro_inicio','cronometro_pausado','cronometro_segundos','updated_at'])
       IS DISTINCT FROM (to_jsonb(v_current) - ARRAY['estado','cronometro_inicio','cronometro_pausado','cronometro_segundos','updated_at']) THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_CLOCK_ONLY';
    END IF;
    IF (v_accion='scoreboard:clock:start' AND (v_next.cronometro_pausado IS DISTINCT FROM false OR v_next.cronometro_inicio IS NULL))
       OR (v_accion='scoreboard:clock:pause' AND (v_next.cronometro_pausado IS DISTINCT FROM true OR v_next.cronometro_inicio IS NOT NULL)) THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='SCOREBOARD_AUDIT_ACTION_MISMATCH';
    END IF;
    IF v_next.estado IS NOT DISTINCT FROM v_current.estado
       AND v_next.cronometro_inicio IS NOT DISTINCT FROM v_current.cronometro_inicio
       AND v_next.cronometro_pausado IS NOT DISTINCT FROM v_current.cronometro_pausado
       AND v_next.cronometro_segundos IS NOT DISTINCT FROM v_current.cronometro_segundos THEN
      RETURN to_jsonb(v_current) - 'control_token_hash' - 'control_token_created_at' - 'control_token_revoked_at';
    END IF;
  END IF;

  -- Forward to the ORIGINAL mutation in this same transaction (CAS/revision/history preserved).
  v_result := public.scoreboard_commit_mutation(p_id, p_expected_updated_at, p_next, p_kind, p_history, p_history_id);
  IF v_result IS NULL THEN RETURN NULL; END IF; -- stale CAS: no audit, no state change

  v_summary := CASE v_accion
    WHEN 'scoreboard:clock:start' THEN 'Cronómetro del marcador iniciado'
    WHEN 'scoreboard:clock:pause' THEN 'Cronómetro del marcador pausado'
    WHEN 'scoreboard:point' THEN 'Punto registrado en el marcador'
    WHEN 'scoreboard:undo' THEN 'Punto deshecho en el marcador'
    WHEN 'scoreboard:tiebreak' THEN 'Tie-break iniciado en el marcador'
    ELSE 'Marcador reiniciado' END;
  INSERT INTO public.sedes_operacion_auditoria (sede_id, actor_user_id, actor_name, actor_role, accion, resumen)
  VALUES (v_board_sede, v_actor_id, v_actor_name, v_role, v_accion, v_summary);
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_commit_mutation_audited(uuid,timestamptz,jsonb,text,jsonb,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scoreboard_commit_mutation_audited(uuid,timestamptz,jsonb,text,jsonb,jsonb,uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2) Audited casual wrapper: assert casual policy (which acquires the same
--    advisory lock + board lock), then forward to the audited standard wrapper.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.scoreboard_commit_casual_mutation_audited(
  p_id uuid, p_expected_updated_at timestamptz, p_next jsonb, p_kind text,
  p_audit_context jsonb,
  p_history jsonb, p_history_id uuid, p_policy_expected jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
 v_actor uuid; v_role text; v_sede bigint; v_grant_sede bigint; v_count integer:=0; v_grant record;
BEGIN
 IF p_audit_context IS NULL OR jsonb_typeof(p_audit_context) IS DISTINCT FROM 'object' THEN
  RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
 END IF;
 v_actor := (p_audit_context->>'actor_id')::uuid;
 IF v_actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
 SELECT sede_id INTO v_sede FROM public.scoreboard_partidos WHERE id=p_id;
 IF v_sede IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='SCOREBOARD_NOT_FOUND'; END IF;
 FOR v_grant IN SELECT role,sede_id FROM public.user_roles WHERE user_id=v_actor FOR SHARE LOOP
  v_count:=v_count+1; v_role:=v_grant.role; v_grant_sede:=v_grant.sede_id;
 END LOOP;
 IF v_count<>1 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_ROLE_AMBIGUOUS'; END IF;
 IF (v_role='super_admin' OR (v_role='admin_club' AND v_grant_sede=v_sede)) IS NOT TRUE THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_ROLE_FORBIDDEN';
 END IF;
 PERFORM 1 FROM public.sedes WHERE id=v_sede FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='SEDE_NOT_FOUND'; END IF;
 PERFORM 1 FROM public.scoreboard_partidos WHERE id=p_id AND sede_id=v_sede FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_ROLE_FORBIDDEN'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
  PERFORM public.scoreboard_assert_casual_policy(p_id, p_policy_expected);
  RETURN public.scoreboard_commit_mutation_audited(
    p_id, p_expected_updated_at,
    p_next - 'casual_scoring_policy' - '_casual_policy_proof',
    p_kind, p_audit_context, p_history, p_history_id);
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_commit_casual_mutation_audited(uuid,timestamptz,jsonb,text,jsonb,jsonb,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scoreboard_commit_casual_mutation_audited(uuid,timestamptz,jsonb,text,jsonb,jsonb,uuid,jsonb) TO service_role;
