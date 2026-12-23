BEGIN;
CREATE OR REPLACE FUNCTION public.scoreboard_free_create(p_id uuid,p_actor uuid,p_sede bigint,p_cancha text,p_config jsonb,p_serve text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor_role text;actor_sede bigint;existing public.scoreboard_partidos%rowtype;s public.scoreboard_match_config%rowtype;court_id bigint;rules jsonb;policy jsonb;players_a jsonb;players_b jsonb;
BEGIN
 SELECT role,sede_id INTO actor_role,actor_sede FROM public.user_roles WHERE user_id=p_actor LIMIT 1;
 IF NOT FOUND OR actor_role NOT IN ('super_admin','admin_club','admin_sede') OR (actor_role<>'super_admin' AND actor_sede IS DISTINCT FROM p_sede) THEN RETURN jsonb_build_object('status','forbidden');END IF;
 IF p_id IS NULL OR p_cancha!~'^[1-9][0-9]*$' OR p_serve IS NULL OR p_serve NOT IN ('A','B') OR p_config->>'version' IS DISTINCT FROM '1' OR jsonb_typeof(p_config->'equipos') IS DISTINCT FROM 'array' OR jsonb_array_length(p_config->'equipos')<>2 THEN RETURN jsonb_build_object('status','invalid','code','FREE_CONFIG_INVALID');END IF;
 rules:=p_config->'reglas';policy:=jsonb_build_object('id','casual_free_v1','partido_id',p_id,'rules',rules);
 IF NOT public.scoreboard_casual_partial_valid(policy,'{"historial_sets":[],"sets_a":0,"sets_b":0,"games_a":0,"games_b":0,"score_a":0,"score_b":0,"saque_actual":"A","es_tiebreak":false}'::jsonb) THEN RETURN jsonb_build_object('status','invalid','code','FREE_RULES_INVALID');END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
 SELECT * INTO existing FROM public.scoreboard_partidos WHERE id=p_id FOR UPDATE;
 IF FOUND THEN
  SELECT * INTO s FROM public.scoreboard_match_config WHERE partido_id=p_id FOR SHARE;
  IF FOUND AND existing.sede_id=p_sede AND existing.cancha=p_cancha AND existing.reserva_id IS NULL AND existing.torneo_id IS NULL AND existing.partido_torneo_id IS NULL AND s.source_partido_id IS NULL AND s.copied_by=p_actor AND s.config=(p_config||jsonb_build_object('saque_actual',p_serve)) AND s.rules=rules AND s.casual_scoring_policy=policy THEN RETURN jsonb_build_object('status','existing','scoreboard_id',p_id);END IF;
  RETURN jsonb_build_object('status','conflict','code','FREE_REQUEST_ID_CONFLICT');
 END IF;
 SELECT id INTO court_id FROM public.canchas WHERE sede_id=p_sede AND orden::text=p_cancha FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','blocked','code','FREE_COURT_NOT_FOUND');END IF;
 IF EXISTS(SELECT 1 FROM public.scoreboard_partidos b WHERE b.sede_id=p_sede AND b.cancha=p_cancha AND b.estado IN ('pendiente','en_curso'))THEN RETURN jsonb_build_object('status','blocked','code','FREE_COURT_OCCUPIED');END IF;
 players_a:=jsonb_build_array(jsonb_build_object('nombre',p_config->'equipos'->0->'jugadores'->>0,'numero',1,'jersey',1),jsonb_build_object('nombre',p_config->'equipos'->0->'jugadores'->>1,'numero',2,'jersey',2));
 players_b:=jsonb_build_array(jsonb_build_object('nombre',p_config->'equipos'->1->'jugadores'->>0,'numero',1,'jersey',1),jsonb_build_object('nombre',p_config->'equipos'->1->'jugadores'->>1,'numero',2,'jersey',2));
 INSERT INTO public.scoreboard_partidos(id,sede_id,cancha,equipo_a_nombre,equipo_b_nombre,equipo_a_jugadores,equipo_b_jugadores,color_a,color_b,saque_actual,estado)
 VALUES(p_id,p_sede,p_cancha,p_config->'equipos'->0->>'nombre',p_config->'equipos'->1->>'nombre',players_a,players_b,p_config->'equipos'->0->>'color',p_config->'equipos'->1->>'color',p_serve,'pendiente');
 INSERT INTO public.scoreboard_match_config(partido_id,reserva_id,config,rules,casual_scoring_policy,revision,fallback_ab,copied_by)
 VALUES(p_id,NULL,p_config||jsonb_build_object('saque_actual',p_serve),rules,policy,1,coalesce((p_config->>'fallback_ab')::boolean,false),p_actor);
 RETURN jsonb_build_object('status','created','scoreboard_id',p_id);
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_free_create(uuid,uuid,bigint,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.scoreboard_free_create(uuid,uuid,bigint,text,jsonb,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
