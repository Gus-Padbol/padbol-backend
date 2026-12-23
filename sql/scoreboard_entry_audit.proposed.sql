-- LOCAL PROPOSAL — NOT APPLIED. Never run this against any live database.
--
-- Scoreboard entry writes audit wrappers (A9 final three): free-match create,
-- screen/sponsors config save, and reservation->scoreboard open. Each wrapper
-- calls the ORIGINAL RPC in the SAME transaction, then appends a static row only
-- when a REAL write happened. PostgreSQL cannot call a Node helper, so the role
-- lock + audit append live here. Old signatures remain intact; new names resolve
-- uniquely. service_role only (REVOKE PUBLIC/anon/authenticated).
--
-- After any eventual pgrst schema cache reload: NOTIFY pgrst, 'reload schema';
-- (do NOT run this here).

CREATE OR REPLACE FUNCTION public.scoreboard_entry_audit_append(
  p_sede bigint, p_actor uuid, p_actor_name text, p_role text, p_accion text
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE v_summary text;
BEGIN
  v_summary := CASE p_accion
    WHEN 'scoreboard:free:create' THEN 'Partido libre creado'
    WHEN 'scoreboard:screen_config:save' THEN 'Configuración de pantalla actualizada'
    WHEN 'scoreboard:reserva:open' THEN 'Marcador de reserva abierto'
    ELSE NULL END;
  IF v_summary IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit action'; END IF;
  INSERT INTO public.sedes_operacion_auditoria (sede_id, actor_user_id, actor_name, actor_role, accion, resumen)
  VALUES (p_sede, p_actor, nullif(left(btrim(p_actor_name),200),''), p_role, p_accion, v_summary);
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_entry_audit_append(bigint,uuid,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- ---------------------------------------------------------------------------
-- 1) Free-match create: advisory lock FIRST (matches original), then role/venue,
--    then original (re-acquires advisory + board/court reentrantly). Audit only 'created'.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.scoreboard_free_create_audited(
  p_id uuid, p_actor uuid, p_sede bigint, p_cancha text, p_config jsonb, p_serve text,
  p_audit_context jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  v_actor_id uuid; v_actor_name text; v_accion text;
  v_role text; v_grant_sede bigint; v_count integer := 0; v_g record; v_result jsonb;
BEGIN
  IF p_audit_context IS NULL OR jsonb_typeof(p_audit_context) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
  END IF;
  v_actor_id := (p_audit_context->>'actor_id')::uuid;
  v_actor_name := p_audit_context->>'actor_name';
  v_accion := p_audit_context->>'accion';
  IF v_actor_id IS NULL OR v_actor_id IS DISTINCT FROM p_actor OR v_accion IS DISTINCT FROM 'scoreboard:free:create' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
  FOR v_g IN SELECT role,sede_id FROM public.user_roles WHERE user_id=p_actor FOR SHARE LOOP
    v_count := v_count + 1; v_role := v_g.role; v_grant_sede := v_g.sede_id;
  END LOOP;
  IF v_count <> 1 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_AUDIT_ROLE_AMBIGUOUS'; END IF;
  IF (v_role = 'super_admin' OR (v_role = 'admin_club' AND v_grant_sede = p_sede)) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_AUDIT_ROLE_FORBIDDEN';
  END IF;
  PERFORM 1 FROM public.sedes WHERE id = p_sede FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='SEDE_NOT_FOUND'; END IF;
  v_result := public.scoreboard_free_create(p_id, p_actor, p_sede, p_cancha, p_config, p_serve);
  IF v_result->>'status' = 'created' THEN
    PERFORM public.scoreboard_entry_audit_append(p_sede, p_actor, v_actor_name, v_role, v_accion);
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_free_create_audited(uuid,uuid,bigint,text,jsonb,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.scoreboard_free_create_audited(uuid,uuid,bigint,text,jsonb,text,jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 2) Screen config save: role -> venue (original has no advisory). Audit only 'saved'.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.scoreboard_screen_config_save_audited(
  p_sede bigint, p_actor uuid, p_expected integer, p_config jsonb,
  p_audit_context jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  v_actor_id uuid; v_actor_name text; v_accion text;
  v_role text; v_grant_sede bigint; v_count integer := 0; v_g record; v_result jsonb;
BEGIN
  IF p_audit_context IS NULL OR jsonb_typeof(p_audit_context) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
  END IF;
  v_actor_id := (p_audit_context->>'actor_id')::uuid;
  v_actor_name := p_audit_context->>'actor_name';
  v_accion := p_audit_context->>'accion';
  IF v_actor_id IS NULL OR v_actor_id IS DISTINCT FROM p_actor OR v_accion IS DISTINCT FROM 'scoreboard:screen_config:save' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
  END IF;
  FOR v_g IN SELECT role,sede_id FROM public.user_roles WHERE user_id=p_actor FOR SHARE LOOP
    v_count := v_count + 1; v_role := v_g.role; v_grant_sede := v_g.sede_id;
  END LOOP;
  IF v_count <> 1 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_AUDIT_ROLE_AMBIGUOUS'; END IF;
  IF (v_role = 'super_admin' OR (v_role = 'admin_club' AND v_grant_sede = p_sede)) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_AUDIT_ROLE_FORBIDDEN';
  END IF;
  PERFORM 1 FROM public.sedes WHERE id = p_sede FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='SEDE_NOT_FOUND'; END IF;
  v_result := public.scoreboard_screen_config_save(p_sede, p_actor, p_expected, p_config);
  IF v_result->>'status' = 'saved' THEN
    PERFORM public.scoreboard_entry_audit_append(p_sede, p_actor, v_actor_name, v_role, v_accion);
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_screen_config_save_audited(bigint,uuid,integer,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.scoreboard_screen_config_save_audited(bigint,uuid,integer,jsonb,jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 3) Reservation->scoreboard open: lock fresh actor rows FIRST, read reservation
--    venue WITHOUT locking for scope, then call the ORIGINAL (which locks the
--    reservation BEFORE its own advisory, revalidating persisted role). Do NOT
--    pre-lock venue/advisory (avoids reservation->advisory inversion vs the
--    flag-false original). Audit 'opened' and 'legacy_frozen' (both are real writes).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reserva_scoreboard_open_audited(
  p_reserva_id bigint, p_actor_user_id uuid, p_expected_revision bigint,
  p_audit_context jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  v_actor_id uuid; v_actor_name text; v_accion text;
  v_role text; v_grant_sede bigint; v_count integer := 0; v_g record;
  v_reserva_sede bigint; v_result jsonb;
BEGIN
  IF p_audit_context IS NULL OR jsonb_typeof(p_audit_context) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
  END IF;
  v_actor_id := (p_audit_context->>'actor_id')::uuid;
  v_actor_name := p_audit_context->>'actor_name';
  v_accion := p_audit_context->>'accion';
  IF v_actor_id IS NULL OR v_actor_id IS DISTINCT FROM p_actor_user_id OR v_accion IS DISTINCT FROM 'scoreboard:reserva:open' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid scoreboard audit context';
  END IF;
  FOR v_g IN SELECT role,sede_id FROM public.user_roles WHERE user_id=p_actor_user_id FOR SHARE LOOP
    v_count := v_count + 1; v_role := v_g.role; v_grant_sede := v_g.sede_id;
  END LOOP;
  IF v_count <> 1 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_AUDIT_ROLE_AMBIGUOUS'; END IF;
  -- Read reservation venue WITHOUT locking (original locks it in its own order).
  SELECT sede_id INTO v_reserva_sede FROM public.reservas WHERE id = p_reserva_id;
  IF v_reserva_sede IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='RESERVA_NOT_FOUND'; END IF;
  IF (v_role = 'super_admin' OR (v_role = 'admin_club' AND v_grant_sede = v_reserva_sede)) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SCOREBOARD_AUDIT_ROLE_FORBIDDEN';
  END IF;
  v_result := public.reserva_scoreboard_open(p_reserva_id, p_actor_user_id, p_expected_revision);
  IF v_result->>'status' IN ('opened','legacy_frozen') THEN
    -- Read the locked reservation venue for the record (same value; original revalidates scope).
    SELECT sede_id INTO v_reserva_sede FROM public.reservas WHERE id = p_reserva_id;
    PERFORM public.scoreboard_entry_audit_append(v_reserva_sede, p_actor_user_id, v_actor_name, v_role, v_accion);
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.reserva_scoreboard_open_audited(bigint,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserva_scoreboard_open_audited(bigint,uuid,bigint,jsonb) TO service_role;
