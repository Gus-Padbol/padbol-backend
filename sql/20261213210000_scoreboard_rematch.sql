-- QA candidate. Preserve completed score/history; rematch creates a distinct marker.
BEGIN;
ALTER TABLE public.scoreboard_match_config ALTER COLUMN reserva_id DROP NOT NULL;
ALTER TABLE public.scoreboard_match_config ADD COLUMN IF NOT EXISTS source_partido_id uuid UNIQUE REFERENCES public.scoreboard_partidos(id) ON DELETE RESTRICT;
create or replace function public.scoreboard_assert_casual_policy(p_id uuid,p_policy_expected jsonb)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare b public.scoreboard_partidos%rowtype; s public.scoreboard_match_config%rowtype; tracked boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
 select * into b from public.scoreboard_partidos where id=p_id for update;
 if not found then raise exception using errcode='40001',message='CASUAL_POLICY_MARKER_MISSING'; end if;
 if b.torneo_id is not null or b.partido_torneo_id is not null then raise exception using errcode='40001',message='CASUAL_POLICY_SCOPE_MISMATCH'; end if;
 if to_regclass('nations_marker_private.nations_marker_match') is not null then
  execute 'select exists(select 1 from nations_marker_private.nations_marker_match where match_id=$1::text)' into tracked using p_id;
  if tracked then raise exception using errcode='40001',message='CASUAL_POLICY_NATIONS_FORBIDDEN'; end if;
 end if;

 if p_policy_expected->'policy'->>'id'='casual_free_v1' then
  select * into s from public.scoreboard_match_config where partido_id=p_id for share;
  if not found or b.reserva_id is not null or s.reserva_id is not null
   or p_policy_expected->>'reserva_id' is not null
   or p_policy_expected->>'revision' is distinct from s.revision::text
   or p_policy_expected->'policy' is distinct from s.casual_scoring_policy
   or s.casual_scoring_policy->>'partido_id' is distinct from p_id::text
   or s.casual_scoring_policy->'rules' is distinct from s.rules
  then raise exception using errcode='40001',message='FREE_POLICY_SNAPSHOT_CHANGED'; end if;
  return;
 end if;
 if b.reserva_id is null then raise exception using errcode='40001',message='CASUAL_POLICY_SCOPE_MISMATCH'; end if;
 select * into s from public.scoreboard_match_config where partido_id=p_id for share;
 if not found or s.reserva_id is distinct from b.reserva_id
  or p_policy_expected->>'reserva_id' is distinct from b.reserva_id::text
  or p_policy_expected->>'revision' is distinct from s.revision::text
  or p_policy_expected->'policy' is distinct from s.casual_scoring_policy
  or s.casual_scoring_policy->>'id' is distinct from 'casual_reserva_v1'
  or s.casual_scoring_policy->>'reserva_id' is distinct from b.reserva_id::text
  or s.casual_scoring_policy->'rules' is distinct from s.rules
 then raise exception using errcode='40001',message='CASUAL_POLICY_SNAPSHOT_CHANGED'; end if;
end $$;
create or replace function public.scoreboard_casual_partial_valid(p_policy jsonb,p_score jsonb)
returns boolean language plpgsql immutable set search_path=pg_catalog,public as $$
declare r jsonb:=p_policy->'rules'; x jsonb; k text; a bigint; b bigint; hi bigint; lo bigint;
 aw integer:=0; bw integer:=0; i integer:=0; maxsets integer; bytwo boolean; tb boolean; third text;
 ga bigint; gb bigint; pa bigint; pb bigint; istb boolean; stb boolean;
begin
 if coalesce(p_policy->>'id','') not in ('casual_reserva_v1','casual_free_v1') or jsonb_typeof(r) is distinct from 'object' then return false; end if;
 if exists(select 1 from jsonb_object_keys(r) v where v not in ('sets','games','dif2','tb','third')) then return false; end if;
 if jsonb_typeof(r->'sets') is distinct from 'number' or r->>'sets' not in ('1','3') or r->>'games' is distinct from '6'
  or jsonb_typeof(r->'dif2') is distinct from 'boolean' or jsonb_typeof(r->'tb') is distinct from 'boolean'
  or r->>'third' is null or r->>'third' not in ('stb','set') then return false; end if;
 maxsets:=(r->>'sets')::integer; bytwo:=(r->>'dif2')::boolean; tb:=(r->>'tb')::boolean; third:=r->>'third';
 if not bytwo and tb then return false; end if;
 if jsonb_typeof(p_score) is distinct from 'object' or exists(select 1 from jsonb_object_keys(p_score) v where v not in
  ('historial_sets','sets_a','sets_b','games_a','games_b','score_a','score_b','saque_actual','es_tiebreak')) then return false; end if;
 if jsonb_typeof(p_score->'historial_sets') is distinct from 'array' or jsonb_array_length(p_score->'historial_sets')>2 then return false; end if;
 foreach k in array array['sets_a','sets_b','games_a','games_b','score_a','score_b'] loop
  if jsonb_typeof(p_score->k) is distinct from 'number' or (p_score->>k)!~'^[0-9]+$' or (p_score->>k)::numeric>2147483647 then return false; end if;
 end loop;
 if jsonb_typeof(p_score->'es_tiebreak') is distinct from 'boolean' or p_score->>'saque_actual' is null or p_score->>'saque_actual' not in ('A','B') then return false; end if;
 for x in select value from jsonb_array_elements(p_score->'historial_sets') loop
  i:=i+1;
  if jsonb_typeof(x) is distinct from 'object' or exists(select 1 from jsonb_object_keys(x) v where v not in ('set','a','b'))
   or x->>'set' is distinct from i::text then return false; end if;
  foreach k in array array['a','b'] loop
   if jsonb_typeof(x->k) is distinct from 'number' or (x->>k)!~'^[0-9]+$' or (x->>k)::numeric>2147483647 then return false; end if;
  end loop;
  a:=(x->>'a')::bigint;b:=(x->>'b')::bigint;hi:=greatest(a,b);lo:=least(a,b);
  if not bytwo then if not(hi=6 and lo<6) then return false; end if;
  elsif not((hi=6 and lo<=4)or(tb and hi=7 and lo in(5,6))or(not tb and lo>=5 and hi-lo=2)) then return false; end if;
  if a>b then aw:=aw+1; else bw:=bw+1; end if;
  -- Partial only: do not finish or reopen a match through this endpoint.
  if aw>=(case when maxsets=1 then 1 else 2 end) or bw>=(case when maxsets=1 then 1 else 2 end) then return false; end if;
 end loop;
 if (p_score->>'sets_a')::integer<>aw or (p_score->>'sets_b')::integer<>bw then return false; end if;
 ga:=(p_score->>'games_a')::bigint;gb:=(p_score->>'games_b')::bigint;
 pa:=(p_score->>'score_a')::bigint;pb:=(p_score->>'score_b')::bigint;istb:=(p_score->>'es_tiebreak')::boolean;
 stb:=maxsets=3 and third='stb' and i=2 and aw=1 and bw=1;
 if stb then
  if ga<>0 or gb<>0 or not istb or(greatest(pa,pb)>=10 and abs(pa-pb)>=2)then return false;end if;
 else
  if greatest(ga,gb)>=6 and(not bytwo or abs(ga-gb)>=2)then return false;end if;
  if istb is distinct from(tb and ga=6 and gb=6)or(tb and greatest(ga,gb)>6)then return false;end if;
  if istb then
   if greatest(pa,pb)>=7 and abs(pa-pb)>=2 then return false;end if;
  elsif pa not in(0,15,30,40,45)or pb not in(0,15,30,40,45)or(pa=45 and pb<>40)or(pb=45 and pa<>40)then return false;end if;
 end if;
 return true;
exception when others then return false;
end $$;
CREATE OR REPLACE FUNCTION public.scoreboard_rematch(p_source uuid,p_actor uuid,p_expected timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.scoreboard_partidos%rowtype; s public.scoreboard_match_config%rowtype;
 actor_role text; actor_sede bigint; next_id uuid; rules jsonb; policy jsonb; cfg jsonb; existing_id uuid; tracked boolean; court_id bigint;
BEGIN
 SELECT role,sede_id INTO actor_role,actor_sede FROM public.user_roles WHERE user_id=p_actor LIMIT 1;
 IF NOT FOUND OR actor_role NOT IN ('super_admin','admin_club','admin_sede') THEN RETURN jsonb_build_object('status','forbidden'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
 SELECT * INTO b FROM public.scoreboard_partidos WHERE id=p_source FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF actor_role<>'super_admin' AND actor_sede IS DISTINCT FROM b.sede_id THEN RETURN jsonb_build_object('status','forbidden'); END IF;
 IF b.torneo_id IS NOT NULL OR b.partido_torneo_id IS NOT NULL OR b.estado NOT IN ('terminado','finalizado') THEN RETURN jsonb_build_object('status','blocked','code','REMATCH_SOURCE_NOT_FINISHED_CASUAL'); END IF;
 IF to_regclass('nations_marker_private.nations_marker_match') IS NOT NULL THEN
  EXECUTE 'select exists(select 1 from nations_marker_private.nations_marker_match where match_id=$1::text)' INTO tracked USING p_source;
  IF tracked THEN RETURN jsonb_build_object('status','blocked','code','REMATCH_NATIONS_FORBIDDEN'); END IF;
 END IF;
 SELECT partido_id INTO existing_id FROM public.scoreboard_match_config WHERE source_partido_id=p_source;
 IF FOUND THEN RETURN jsonb_build_object('status','existing','scoreboard_id',existing_id); END IF;
 IF b.updated_at IS DISTINCT FROM p_expected THEN RETURN jsonb_build_object('status','conflict','code','REMATCH_VERSION_CHANGED'); END IF;
 SELECT id INTO court_id FROM public.canchas WHERE sede_id=b.sede_id AND orden::text=b.cancha FOR UPDATE;
 IF NOT FOUND OR (b.cancha_id IS NOT NULL AND b.cancha_id<>court_id) THEN RETURN jsonb_build_object('status','blocked','code','REMATCH_COURT_SCOPE_INVALID'); END IF;
 IF b.cancha IS NULL OR EXISTS(SELECT 1 FROM public.scoreboard_partidos x WHERE x.sede_id=b.sede_id AND x.cancha=b.cancha AND x.id<>b.id AND x.estado IN ('pendiente','en_curso')) THEN RETURN jsonb_build_object('status','blocked','code','REMATCH_COURT_OCCUPIED'); END IF;
 SELECT * INTO s FROM public.scoreboard_match_config WHERE partido_id=p_source FOR SHARE;
 IF FOUND THEN PERFORM public.scoreboard_assert_casual_policy(p_source,jsonb_build_object('revision',s.revision,'reserva_id',b.reserva_id,'policy',s.casual_scoring_policy)); END IF;
 rules:=coalesce(s.rules,'{"sets":3,"games":6,"dif2":true,"tb":true,"third":"set"}'::jsonb);
 -- A trusted existing policy determines the winner and the losing team's serve.
 IF (b.sets_a < CASE WHEN rules->>'sets'='1' THEN 1 ELSE 2 END AND b.sets_b < CASE WHEN rules->>'sets'='1' THEN 1 ELSE 2 END) OR b.sets_a=b.sets_b THEN RETURN jsonb_build_object('status','blocked','code','REMATCH_WINNER_REQUIRED'); END IF;
 INSERT INTO public.scoreboard_partidos(sede_id,cancha,cancha_id,equipo_a_nombre,equipo_b_nombre,equipo_a_jugadores,equipo_b_jugadores,color_a,color_b,saque_actual,estado)
 VALUES(b.sede_id,b.cancha,court_id,b.equipo_a_nombre,b.equipo_b_nombre,b.equipo_a_jugadores,b.equipo_b_jugadores,b.color_a,b.color_b,CASE WHEN b.sets_a>b.sets_b THEN 'B' ELSE 'A' END,'pendiente') RETURNING id INTO next_id;
 policy:=jsonb_build_object('id','casual_free_v1','partido_id',next_id,'rules',rules);
 cfg:=jsonb_build_object('version',1,'source_partido_id',p_source,'equipo_a_nombre',b.equipo_a_nombre,'equipo_b_nombre',b.equipo_b_nombre,'reglas',rules);
 INSERT INTO public.scoreboard_match_config(partido_id,reserva_id,config,rules,casual_scoring_policy,revision,fallback_ab,copied_by,source_partido_id)
 VALUES(next_id,NULL,cfg,rules,policy,1,false,p_actor,p_source);
 RETURN jsonb_build_object('status','created','scoreboard_id',next_id);
END $$;
REVOKE ALL ON FUNCTION public.scoreboard_rematch(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.scoreboard_rematch(uuid,uuid,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
