-- QA723: extend the existing service-only correction RPC. Existing ACLs remain unchanged.
-- The final branch validates the locked immutable rules and writes score, clock,
-- undo history and audit in the same transaction. It never finalizes linked results.
CREATE OR REPLACE FUNCTION public.scoreboard_correct_partial(p_id uuid,p_expected timestamptz,p_actor uuid,p_reason text,p_score jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE
 current_row public.scoreboard_partidos%ROWTYPE; new_row public.scoreboard_partidos%ROWTYPE;
 old_score jsonb; snapshot jsonb; final_result boolean; policy jsonb; rules jsonb;
 item jsonb; k text; a bigint; b bigint; hi bigint; lo bigint;
 aw integer:=0; bw integer:=0; i integer:=0; needed integer; maxsets integer;
 bytwo boolean; tb boolean; third text; valid boolean; elapsed bigint;
BEGIN
 IF p_actor IS NULL OR p_expected IS NULL OR length(trim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 500 OR jsonb_typeof(p_score) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid correction'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
 SELECT * INTO current_row FROM public.scoreboard_partidos WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR current_row.updated_at IS DISTINCT FROM p_expected THEN RETURN NULL; END IF;
 IF current_row.estado NOT IN ('pendiente','en_curso') THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Scoreboard is not editable'; END IF;
 final_result:=p_score->>'estado'='terminado';
 IF p_score ? 'estado' AND NOT coalesce(final_result,false) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid final state'; END IF;
 old_score:=jsonb_build_object('historial_sets',current_row.historial_sets,'sets_a',current_row.sets_a,'sets_b',current_row.sets_b,'games_a',current_row.games_a,'games_b',current_row.games_b,'score_a',current_row.score_a,'score_b',current_row.score_b,'saque_actual',current_row.saque_actual,'es_tiebreak',current_row.es_tiebreak,'historial_puntos',current_row.historial_puntos,'ultimo_punto',current_row.ultimo_punto,'estado',current_row.estado,'cronometro_inicio',current_row.cronometro_inicio,'cronometro_pausado',current_row.cronometro_pausado,'cronometro_segundos',current_row.cronometro_segundos);
 IF coalesce(final_result,false) THEN
  IF current_row.reserva_id IS NOT NULL OR current_row.partido_abierto_id IS NOT NULL OR current_row.torneo_id IS NOT NULL OR current_row.partido_torneo_id IS NOT NULL OR current_row.synced_to_torneo_at IS NOT NULL OR lower(trim(coalesce(current_row.sync_torneo_status,'')))='synced' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Linked result requires its finalization workflow'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_score) v WHERE v NOT IN ('estado','historial_sets','sets_a','sets_b','games_a','games_b','score_a','score_b','saque_actual','es_tiebreak')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid final fields'; END IF;
  SELECT casual_scoring_policy INTO policy FROM public.scoreboard_match_config WHERE partido_id=p_id FOR SHARE;
  IF FOUND THEN
   IF policy->>'id' IS DISTINCT FROM 'casual_free_v1' OR policy->>'partido_id' IS DISTINCT FROM p_id::text OR NOT public.scoreboard_casual_partial_valid(policy,'{"historial_sets":[],"sets_a":0,"sets_b":0,"games_a":0,"games_b":0,"score_a":0,"score_b":0,"saque_actual":"A","es_tiebreak":false}'::jsonb) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid final rules'; END IF;
   rules:=policy->'rules';
  ELSE rules:='{"sets":3,"games":6,"dif2":true,"tb":true,"third":"set"}'::jsonb;
  END IF;
  maxsets:=(rules->>'sets')::integer;needed:=CASE WHEN maxsets=1 THEN 1 ELSE 2 END;
  bytwo:=(rules->>'dif2')::boolean;tb:=(rules->>'tb')::boolean;third:=rules->>'third';
  IF jsonb_typeof(p_score->'historial_sets') IS DISTINCT FROM 'array' OR jsonb_array_length(p_score->'historial_sets') NOT BETWEEN 1 AND maxsets OR p_score->'es_tiebreak' IS DISTINCT FROM 'false'::jsonb OR coalesce(p_score->>'saque_actual','') NOT IN ('A','B') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid final score'; END IF;
  FOREACH k IN ARRAY ARRAY['games_a','games_b','score_a','score_b'] LOOP
   IF p_score->k IS DISTINCT FROM '0'::jsonb THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Final score has ongoing points'; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(p_score->'historial_sets') LOOP
   i:=i+1;
   IF aw>=needed OR bw>=needed OR jsonb_typeof(item) IS DISTINCT FROM 'object' OR item->'set' IS DISTINCT FROM to_jsonb(i) OR EXISTS(SELECT 1 FROM jsonb_object_keys(item) v WHERE v NOT IN ('set','a','b')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid final set order'; END IF;
   FOREACH k IN ARRAY ARRAY['a','b'] LOOP
    IF jsonb_typeof(item->k) IS DISTINCT FROM 'number' OR (item->>k)!~'^[0-9]+$' OR (item->>k)::numeric>2147483647 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid final set value'; END IF;
   END LOOP;
   a:=(item->>'a')::bigint;b:=(item->>'b')::bigint;hi:=greatest(a,b);lo:=least(a,b);
   valid:=CASE WHEN i=3 AND third='stb' THEN hi>=10 AND hi-lo>=2 AND (hi=10 OR hi-lo=2)
    WHEN NOT bytwo THEN hi=6 AND lo<6
    ELSE (hi=6 AND lo<=4) OR (tb AND hi=7 AND lo IN (5,6)) OR (NOT tb AND lo>=5 AND hi-lo=2) END;
   IF NOT valid THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid final set'; END IF;
   IF a>b THEN aw:=aw+1;ELSE bw:=bw+1;END IF;
  END LOOP;
  IF greatest(aw,bw)<>needed OR p_score->'sets_a' IS DISTINCT FROM to_jsonb(aw) OR p_score->'sets_b' IS DISTINCT FROM to_jsonb(bw) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Final winner does not match sets'; END IF;
  snapshot:=old_score-'historial_puntos';
  elapsed:=greatest(0,coalesce(current_row.cronometro_segundos,0));
  IF current_row.cronometro_inicio IS NOT NULL AND NOT coalesce(current_row.cronometro_pausado,false) THEN elapsed:=elapsed+greatest(0,floor(extract(epoch FROM clock_timestamp()-current_row.cronometro_inicio))::bigint);END IF;
  new_row:=jsonb_populate_record(current_row,p_score);
  UPDATE public.scoreboard_partidos SET estado='terminado',historial_sets=new_row.historial_sets,sets_a=aw,sets_b=bw,games_a=0,games_b=0,score_a=0,score_b=0,saque_actual=new_row.saque_actual,es_tiebreak=false,historial_puntos=jsonb_build_array(snapshot),ultimo_punto=NULL,cronometro_inicio=NULL,cronometro_pausado=true,cronometro_segundos=least(elapsed,2147483647)::integer WHERE id=p_id RETURNING * INTO new_row;
  INSERT INTO public.scoreboard_historial_puntos(partido_id,equipo,score_a_antes,score_b_antes,set_numero,games_a_antes,games_b_antes,sets_a_antes,sets_b_antes,es_tiebreak_antes,estado_antes,historial_sets_antes,saque_actual_antes,timestamp)
  VALUES(p_id,CASE WHEN aw>bw THEN 'A' ELSE 'B' END,current_row.score_a,current_row.score_b,jsonb_array_length(coalesce(current_row.historial_sets,'[]'::jsonb))+1,current_row.games_a,current_row.games_b,to_jsonb(current_row.sets_a),to_jsonb(current_row.sets_b),current_row.es_tiebreak,current_row.estado,current_row.historial_sets,current_row.saque_actual,clock_timestamp());
 ELSE
  new_row:=jsonb_populate_record(current_row,p_score);
  UPDATE public.scoreboard_partidos SET historial_sets=new_row.historial_sets,sets_a=new_row.sets_a,sets_b=new_row.sets_b,games_a=new_row.games_a,games_b=new_row.games_b,score_a=new_row.score_a,score_b=new_row.score_b,saque_actual=new_row.saque_actual,es_tiebreak=new_row.es_tiebreak,historial_puntos='[]'::jsonb,ultimo_punto=NULL WHERE id=p_id RETURNING * INTO new_row;
 END IF;
 INSERT INTO public.scoreboard_partial_correction_audit(scoreboard_id,actor_id,reason,previous_score,corrected_score) VALUES(p_id,p_actor,trim(p_reason),old_score,p_score);
 RETURN to_jsonb(new_row)-'control_token_hash'-'control_token_created_at'-'control_token_revoked_at';
END $function$;
