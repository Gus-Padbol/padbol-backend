-- Audited set-order amendment for a finalized Nations 57 act.
--
-- Scope is deliberately narrow: a pure permutation of the very same completed sets,
-- optionally with the canonical 1..n index corrected. Winner, set/game totals,
-- standings, placements, participation, recovery evidence, rankings and awards are
-- never touched. The previous frozen result is copied verbatim into an append-only
-- audit row before the current row changes.
--
-- Authorization is the existing real operator grant (or super_admin) bound to the
-- authenticated session actor: the caller can never supply its own actor UUID.
-- The change is version/CAS guarded on the match and idempotent per request id.
BEGIN;

CREATE TABLE IF NOT EXISTS public.nations_official_result_amendments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partido_id bigint NOT NULL REFERENCES public.partidos(id),
  torneo_id bigint NOT NULL CHECK (torneo_id = 57),
  version integer NOT NULL CHECK (version > 0),
  previous_resultado jsonb NOT NULL,
  resultado jsonb NOT NULL,
  previous_ganador_equipo_id bigint,
  ganador_equipo_id bigint,
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 500),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  consumed_at timestamptz,
  CONSTRAINT nations_result_amendments_version_unique UNIQUE (partido_id, version),
  CONSTRAINT nations_result_amendments_request_unique UNIQUE (partido_id, request_id),
  CONSTRAINT nations_result_amendments_order_only CHECK (previous_resultado IS DISTINCT FROM resultado),
  CONSTRAINT nations_result_amendments_winner_kept CHECK (previous_ganador_equipo_id IS NOT DISTINCT FROM ganador_equipo_id)
);
ALTER TABLE public.nations_official_result_amendments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.nations_official_result_amendments FROM PUBLIC, anon, authenticated;
-- Append-only and writable only by the SECURITY DEFINER RPC below (owned by the
-- migration role). service_role may read the audited versions but can never INSERT,
-- UPDATE or DELETE the row that unlocks the frozen-result guard.
GRANT SELECT ON TABLE public.nations_official_result_amendments TO service_role;

-- The frozen-result guard keeps rejecting every unauthorized rewrite. It only learns
-- one data-backed exception: an existing audited amendment row that matches OLD/NEW
-- exactly. There is no session flag, trigger disable or manual bypass involved.
CREATE OR REPLACE FUNCTION public.proteger_resultado_seleccion()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE mode text; amended boolean := false;
BEGIN
 SELECT modalidad_plantel INTO mode FROM public.torneos WHERE id=NEW.torneo_id;
 IF mode='selecciones' OR (TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM public.torneos WHERE id=OLD.torneo_id AND modalidad_plantel='selecciones')) THEN
  IF current_user NOT IN('service_role','postgres','supabase_admin') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Use national result API'; END IF;
  IF EXISTS(SELECT 1 FROM public.equipos WHERE id IN(NEW.equipo_a_id,NEW.equipo_b_id) AND (torneo_id IS DISTINCT FROM NEW.torneo_id OR inscripcion_estado IS DISTINCT FROM 'confirmado' OR jsonb_array_length(jugadores)<2)) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='National competition requires confirmed teams'; END IF;
  IF TG_OP='UPDATE' THEN
   SELECT EXISTS(
     SELECT 1 FROM public.nations_official_result_amendments a
      WHERE a.partido_id=OLD.id AND a.torneo_id=OLD.torneo_id
        AND OLD.estado IS NOT DISTINCT FROM 'finalizado' AND NEW.estado IS NOT DISTINCT FROM 'finalizado'
        AND a.version=(SELECT max(v.version) FROM public.nations_official_result_amendments v WHERE v.partido_id=OLD.id)
        AND a.consumed_at IS NULL
        AND a.previous_resultado=OLD.resultado AND a.resultado=NEW.resultado
        AND a.previous_ganador_equipo_id IS NOT DISTINCT FROM OLD.ganador_equipo_id
        AND a.ganador_equipo_id IS NOT DISTINCT FROM NEW.ganador_equipo_id
   ) INTO amended;
  END IF;
  IF TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM public.torneo_partido_participacion WHERE partido_id=OLD.id) AND (NEW.estado IS DISTINCT FROM OLD.estado OR NEW.ganador_equipo_id IS DISTINCT FROM OLD.ganador_equipo_id OR NEW.torneo_id IS DISTINCT FROM OLD.torneo_id OR NEW.equipo_a_id IS DISTINCT FROM OLD.equipo_a_id OR NEW.equipo_b_id IS DISTINCT FROM OLD.equipo_b_id) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='National result history is frozen'; END IF;
  IF TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM public.torneo_partido_participacion WHERE partido_id=OLD.id) AND NEW.resultado IS DISTINCT FROM OLD.resultado AND NOT amended THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='National result history is frozen'; END IF;
  IF TG_OP='UPDATE' AND (NEW.torneo_id IS DISTINCT FROM OLD.torneo_id OR NEW.equipo_a_id IS DISTINCT FROM OLD.equipo_a_id OR NEW.equipo_b_id IS DISTINCT FROM OLD.equipo_b_id) AND EXISTS(SELECT 1 FROM public.torneo_partido_alineaciones WHERE partido_id=OLD.id) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Declared match context is frozen'; END IF;
  IF NEW.estado='finalizado' AND (TG_OP='INSERT' OR OLD.estado IS DISTINCT FROM NEW.estado OR OLD.resultado IS DISTINCT FROM NEW.resultado OR OLD.ganador_equipo_id IS DISTINCT FROM NEW.ganador_equipo_id) AND current_setting('padbol.national_final_rpc',true) IS DISTINCT FROM '1' AND NOT amended THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Atomic national result evidence required'; END IF;
  IF NEW.estado='en_curso' AND (SELECT count(*) FROM public.torneo_partido_alineaciones WHERE partido_id=NEW.id AND equipo_id IN(NEW.equipo_a_id,NEW.equipo_b_id))<>2 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Both lineups required before play'; END IF;
 END IF;
 RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.enmendar_orden_sets_nations(
  p_partido_id bigint,
  p_resultado jsonb,
  p_actor_id uuid,
  p_reason text,
  p_source_sha256 text,
  p_expected_version integer,
  p_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  m public.partidos;
  t public.torneos;
  replay public.nations_official_result_amendments;
  saved public.nations_official_result_amendments;
  old_result jsonb;
  new_result jsonb;
  old_sets jsonb;
  new_sets jsonb;
  reordered jsonb := '[]'::jsonb;
  set_count integer;
  current_version integer;
  i integer;
  sa integer := 0;
  sb integer := 0;
  games_a integer;
  games_b integer;
  winner bigint;
BEGIN
  IF p_actor_id IS NULL OR p_request_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 0 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Actor, request id and expected version are required';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 10 OR length(btrim(p_reason)) > 500 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='A reason of 10 to 500 characters is required';
  END IF;
  IF p_source_sha256 IS NULL OR p_source_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='A lowercase sha256 source hash is required';
  END IF;
  SELECT * INTO t FROM public.torneos WHERE id=57 FOR UPDATE;
  IF t.id IS NULL OR t.modalidad_plantel IS DISTINCT FROM 'selecciones' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Nations event is not configured';
  END IF;
  IF t.estado IS DISTINCT FROM 'finalizado' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Only a finalized Nations event can be amended';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('nations-official-result-amendment',0));
  -- Current, verified, unexpired real actor (grant or super_admin). Never a body value.
  PERFORM 1
    FROM nations_operator.grants g
    JOIN auth.users u ON u.id=g.user_id
   WHERE g.user_id=p_actor_id AND g.torneo_id=57 AND g.revoked_at IS NULL
     AND g.expires_at>clock_timestamp()
     AND u.email_confirmed_at IS NOT NULL
     AND to_jsonb(u)->>'deleted_at' IS NULL
     AND NOT coalesce(nullif(to_jsonb(u)->>'banned_until','')::timestamptz>clock_timestamp(),false)
   FOR SHARE OF g,u;
  IF NOT FOUND THEN
    PERFORM 1
      FROM public.user_roles r
      JOIN auth.users u ON u.id=r.user_id
     WHERE r.user_id=p_actor_id AND r.role='super_admin'
       AND u.email_confirmed_at IS NOT NULL
       AND to_jsonb(u)->>'deleted_at' IS NULL
       AND NOT coalesce(nullif(to_jsonb(u)->>'banned_until','')::timestamptz>clock_timestamp(),false)
     FOR SHARE OF r,u;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Operator grant required for amendment';
    END IF;
  END IF;
  SELECT * INTO m FROM public.partidos WHERE id=p_partido_id FOR UPDATE;
  IF m.id IS NULL OR m.torneo_id IS DISTINCT FROM 57 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Match is not part of Nations 57';
  END IF;
  IF m.estado IS DISTINCT FROM 'finalizado' OR m.resultado IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Only a finalized match can be amended';
  END IF;
  IF EXISTS (SELECT 1 FROM public.scoreboard_partidos WHERE partido_torneo_id=m.id) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Amendment refused: match has a scoreboard';
  END IF;
  SELECT coalesce(max(version),0) INTO current_version
    FROM public.nations_official_result_amendments WHERE partido_id=m.id;
  SELECT * INTO replay FROM public.nations_official_result_amendments
   WHERE partido_id=m.id AND request_id=p_request_id;
  IF replay.id IS NOT NULL THEN
    IF replay.actor_id IS DISTINCT FROM p_actor_id
       OR replay.reason IS DISTINCT FROM btrim(p_reason)
       OR replay.source_sha256 IS DISTINCT FROM p_source_sha256 THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Amendment replay does not match the original actor, reason and source';
    END IF;
    -- A replay is the exact original request: same CAS version and same payload.
    IF p_expected_version IS DISTINCT FROM replay.version-1 THEN
      RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='Amendment replay version does not match the original request';
    END IF;
    IF p_resultado IS NULL OR jsonb_typeof(p_resultado) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_resultado->'goles_a') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_resultado->'goles_b') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_resultado->'historial_sets') IS DISTINCT FROM 'array'
       OR (p_resultado->>'goles_a')::integer IS DISTINCT FROM (replay.resultado->>'goles_a')::integer
       OR (p_resultado->>'goles_b')::integer IS DISTINCT FROM (replay.resultado->>'goles_b')::integer
       OR (SELECT jsonb_agg(x - 'set' ORDER BY ord) FROM jsonb_array_elements(p_resultado->'historial_sets') WITH ORDINALITY AS e(x,ord))
          IS DISTINCT FROM
          (SELECT jsonb_agg(x - 'set' ORDER BY ord) FROM jsonb_array_elements(replay.resultado->'historial_sets') WITH ORDINALITY AS e(x,ord)) THEN
      RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='Amendment replay payload does not match the original request';
    END IF;
    IF current_version IS DISTINCT FROM replay.version THEN
      RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='Amendment request was superseded by a newer version';
    END IF;
    IF m.resultado IS DISTINCT FROM replay.resultado THEN
      RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='Amendment request was superseded by a newer version';
    END IF;
    RETURN jsonb_build_object('ok',true,'status','idempotent','partido_id',m.id,
      'version',replay.version,'current_version',current_version,
      'amendment_id',replay.id,'ganador_equipo_id',m.ganador_equipo_id,'resultado',replay.resultado);
  END IF;
  IF current_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='Amendment version changed';
  END IF;
  IF p_resultado IS NULL OR jsonb_typeof(p_resultado) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Amendment result is required';
  END IF;
  IF jsonb_typeof(p_resultado->'goles_a') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_resultado->'goles_b') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_resultado->'historial_sets') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Set totals and games are required';
  END IF;
  old_result := m.resultado;
  games_a := (old_result->>'goles_a')::integer;
  games_b := (old_result->>'goles_b')::integer;
  IF (p_resultado->>'goles_a')::integer IS DISTINCT FROM games_a
     OR (p_resultado->>'goles_b')::integer IS DISTINCT FROM games_b THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Amendment must preserve set totals';
  END IF;
  old_sets := old_result->'historial_sets';
  new_sets := p_resultado->'historial_sets';
  IF jsonb_typeof(old_sets) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Stored result has no games';
  END IF;
  set_count := jsonb_array_length(old_sets);
  IF set_count NOT IN (2,3) OR jsonb_array_length(new_sets) IS DISTINCT FROM set_count THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Amendment must keep the same completed sets';
  END IF;
  -- Only the sequence may differ: the multiset of set contents (index aside) is identical.
  IF (SELECT jsonb_agg(e.x - 'set' ORDER BY (e.x - 'set')::text) FROM jsonb_array_elements(new_sets) AS e(x))
     IS DISTINCT FROM
     (SELECT jsonb_agg(e.x - 'set' ORDER BY (e.x - 'set')::text) FROM jsonb_array_elements(old_sets) AS e(x)) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Amendment must only reorder the same sets';
  END IF;
  -- A no-op is not an amendment (replays are handled by the request id above).
  IF (SELECT jsonb_agg(x - 'set' ORDER BY ord) FROM jsonb_array_elements(new_sets) WITH ORDINALITY AS e(x,ord))
     = (SELECT jsonb_agg(x - 'set' ORDER BY ord) FROM jsonb_array_elements(old_sets) WITH ORDINALITY AS e(x,ord)) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Amendment does not change the stored order';
  END IF;
  FOR i IN 0..set_count-1 LOOP
    IF jsonb_typeof(new_sets->i->'a') IS DISTINCT FROM 'number'
       OR jsonb_typeof(new_sets->i->'b') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Each set needs numeric games';
    END IF;
    IF (new_sets->i->>'a')::integer < 0 OR (new_sets->i->>'b')::integer < 0
       OR (new_sets->i->>'a')::integer = (new_sets->i->>'b')::integer THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid or tied set';
    END IF;
    -- Rebuild from the old evidence verbatim; only the canonical index is re-assigned.
    reordered := reordered || jsonb_build_array(((new_sets->i) - 'set') || jsonb_build_object('set', i+1));
    IF (new_sets->i->>'a')::integer > (new_sets->i->>'b')::integer THEN sa := sa+1; ELSE sb := sb+1; END IF;
  END LOOP;
  IF sa IS DISTINCT FROM games_a OR sb IS DISTINCT FROM games_b THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Set totals do not match games';
  END IF;
  winner := CASE WHEN sa>sb THEN m.equipo_a_id ELSE m.equipo_b_id END;
  IF winner IS DISTINCT FROM m.ganador_equipo_id THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Amendment must preserve the winner';
  END IF;
  new_result := old_result || jsonb_build_object('historial_sets', reordered);
  INSERT INTO public.nations_official_result_amendments(
    partido_id,torneo_id,version,previous_resultado,resultado,
    previous_ganador_equipo_id,ganador_equipo_id,actor_id,reason,source_sha256,request_id)
  VALUES(m.id,57,current_version+1,old_result,new_result,
    m.ganador_equipo_id,winner,p_actor_id,btrim(p_reason),p_source_sha256,p_request_id)
  RETURNING * INTO saved;
  UPDATE public.partidos SET resultado=new_result
   WHERE id=m.id AND resultado=old_result;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='Amendment result changed concurrently';
  END IF;
  -- The audited row is single-use: after this point it can never unlock another write.
  UPDATE public.nations_official_result_amendments SET consumed_at=clock_timestamp() WHERE id=saved.id;
  RETURN jsonb_build_object('ok',true,'status','amended','partido_id',m.id,
    'version',saved.version,'current_version',saved.version,'amendment_id',saved.id,
    'ganador_equipo_id',winner,'resultado',new_result);
END $$;
REVOKE ALL ON FUNCTION public.enmendar_orden_sets_nations(bigint,jsonb,uuid,text,text,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.enmendar_orden_sets_nations(bigint,jsonb,uuid,text,text,integer,uuid) TO service_role;

COMMIT;
