-- JEFE27 · MIGRACIÓN ADITIVA INTEGRADA: FIX3 + dehydrate guard + partial correction guard
-- NO APLICAR SIN PREFLIGHT ROOT. Feature OFF. Watch RPC actual metadata: AUSENTE; no se crea wrapper Watch.
begin;
do $$ begin
  if to_regclass('public.sedes') is null then raise exception 'PREFLIGHT: public.sedes missing'; end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='sedes' and column_name='timezone') then
    raise exception 'PREFLIGHT: sedes.timezone missing; abort DDL';
  end if;
end $$;

-- JEFE27 · PROPUESTA · NO APLICAR · QA/source HOLD
-- Nueva persistencia separada de scoreboard. RLS sin policies; service_role only.
create table if not exists public.reserva_scoreboard_config (
  reserva_id bigint primary key references public.reservas(id) on delete cascade,
  owner_user_id uuid,
  config jsonb not null check (jsonb_typeof(config)='object'),
  revision bigint not null default 1 check (revision>0),
  fallback_ab boolean not null default false,
  frozen_at timestamptz,
  opened_scoreboard_id uuid references public.scoreboard_partidos(id),
  updated_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create table if not exists public.scoreboard_match_config (
  partido_id uuid primary key references public.scoreboard_partidos(id) on delete cascade,
  reserva_id bigint not null unique references public.reservas(id) on delete restrict,
  config jsonb not null,
  rules jsonb not null,
  casual_scoring_policy jsonb not null,
  revision bigint not null,
  fallback_ab boolean not null,
  copied_by uuid not null,
  copied_at timestamptz not null default clock_timestamp()
);
alter table public.reserva_scoreboard_config enable row level security;
alter table public.scoreboard_match_config enable row level security;
revoke all on public.reserva_scoreboard_config, public.scoreboard_match_config from public, anon, authenticated;
grant select,insert,update on public.reserva_scoreboard_config to service_role;
grant select,insert on public.scoreboard_match_config to service_role;

-- start timestamp, fail-closed if invalid
create or replace function public.reserva_scoreboard_start_at(p_fecha text,p_hora text,p_timezone text)
returns timestamptz language plpgsql immutable set search_path=pg_catalog as $$
declare v timestamptz; v_hora text;
begin
  if nullif(trim(coalesce(p_timezone,'')),'') is null then return null; end if;
  begin
    v_hora := coalesce(nullif(split_part(coalesce(p_hora,''),' - ',1),''),'00:00');
    v := (p_fecha || ' ' || v_hora)::timestamp at time zone p_timezone;
  exception when others then return null; end;
  return v;
end $$;

create or replace function public.reserva_scoreboard_config_upsert(
  p_reserva_id bigint,p_owner_user_id uuid,p_config jsonb,p_expected_revision bigint
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.reservas%rowtype; c public.reserva_scoreboard_config%rowtype; v_rev bigint; v_start timestamptz; v_has_config boolean := false; v_timezone text;
begin
  select * into r from public.reservas where id=p_reserva_id for update;
  if not found or r.user_id is distinct from p_owner_user_id then return jsonb_build_object('status','not_found'); end if;
  if r.estado in ('cancelada','cancelado','finalizada','finalizado','terminado') then return jsonb_build_object('status','blocked','code','RESERVA_NO_EDITABLE'); end if;
  if r.sede_id is null or r.cancha is null then return jsonb_build_object('status','blocked','code','RESERVA_SCOPE_INVALID'); end if;
  select * into c from public.reserva_scoreboard_config where reserva_id=p_reserva_id for update;
  v_has_config := found;
  if v_has_config and (c.frozen_at is not null or c.opened_scoreboard_id is not null) then return jsonb_build_object('status','blocked','code','RESERVA_SCOREBOARD_CONGELADO'); end if;
  if exists(select 1 from public.scoreboard_partidos where reserva_id=p_reserva_id and estado in ('en_curso','terminado','finalizado')) then return jsonb_build_object('status','blocked','code','RESERVA_SCOREBOARD_INICIADO'); end if;
  select timezone into v_timezone from public.sedes where id=r.sede_id;
  if nullif(trim(coalesce(v_timezone,'')),'') is null then return jsonb_build_object('status','blocked','code','RESERVA_TIMEZONE_INVALIDA'); end if;
  v_start := public.reserva_scoreboard_start_at(r.fecha,coalesce(r.hora_inicio,r.hora),v_timezone);
  if v_start is null then return jsonb_build_object('status','blocked','code','RESERVA_FECHA_INVALIDA'); end if;
  if clock_timestamp() >= v_start then return jsonb_build_object('status','blocked','code','RESERVA_INICIADA_OWNER_READONLY'); end if;
  v_rev := coalesce(c.revision,0);
  if p_expected_revision is distinct from v_rev then return jsonb_build_object('status','conflict','code','REVISION_MISMATCH','revision',v_rev); end if;
  if p_config is null or jsonb_typeof(p_config) is distinct from 'object' then return jsonb_build_object('status','invalid','code','CONFIG_INVALIDA'); end if;
  if p_config ? 'casual_scoring_policy' then return jsonb_build_object('status','invalid','code','POLICY_CLIENTE_PROHIBIDA'); end if;
  if v_has_config then
    update public.reserva_scoreboard_config set config=p_config,revision=v_rev+1,fallback_ab=coalesce((p_config->>'fallback_ab')::boolean,false),updated_by=p_owner_user_id,updated_at=clock_timestamp()
    where reserva_id=p_reserva_id returning * into c;
  else
    insert into public.reserva_scoreboard_config(reserva_id,owner_user_id,config,revision,fallback_ab,updated_by)
    values(p_reserva_id,p_owner_user_id,p_config,1,coalesce((p_config->>'fallback_ab')::boolean,false),p_owner_user_id)
    returning * into c;
  end if;
  return jsonb_build_object('status','ok','config',c.config,'revision',c.revision,'owner_user_id',c.owner_user_id,'fallback_ab',c.fallback_ab);
end $$;

create or replace function public.reserva_scoreboard_open(
  p_reserva_id bigint,p_actor_user_id uuid,p_expected_revision bigint
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.reservas%rowtype; c public.reserva_scoreboard_config%rowtype; v_board public.scoreboard_partidos%rowtype; v_rev bigint; v_cfg jsonb; v_rules jsonb; v_policy jsonb; v_partido uuid; v_active uuid; v_legacy uuid; v_actor_role text; v_actor_sede bigint; v_fallback boolean; v_has_config boolean := false;
begin
  if p_actor_user_id is null then return jsonb_build_object('status','forbidden'); end if;
  select role,sede_id into v_actor_role,v_actor_sede from public.user_roles where user_id=p_actor_user_id limit 1;
  if not found or v_actor_role not in ('super_admin','admin_club','admin_sede') then return jsonb_build_object('status','forbidden'); end if;
  select * into r from public.reservas where id=p_reserva_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if v_actor_role <> 'super_admin' and (v_actor_role not in ('admin_club','admin_sede') or v_actor_sede is distinct from r.sede_id) then return jsonb_build_object('status','forbidden'); end if;
  if r.estado in ('cancelada','cancelado','finalizada','finalizado','terminado') then return jsonb_build_object('status','blocked','code','RESERVA_NO_EDITABLE'); end if;
  if r.sede_id is null or r.cancha is null then return jsonb_build_object('status','blocked','code','RESERVA_SCOPE_INVALID'); end if;
  select * into c from public.reserva_scoreboard_config where reserva_id=p_reserva_id for update;
  v_has_config := found;
  if v_has_config and c.opened_scoreboard_id is not null then return jsonb_build_object('status','already_opened','scoreboard_id',c.opened_scoreboard_id); end if;
  v_rev := coalesce(c.revision,0);
  if p_expected_revision is distinct from v_rev then return jsonb_build_object('status','conflict','code','REVISION_MISMATCH','revision',v_rev); end if;
  if v_has_config then v_cfg := c.config; v_fallback := c.fallback_ab; else
    v_cfg := jsonb_build_object('version',1,'fallback_ab',true,
      'equipos',jsonb_build_array(
        jsonb_build_object('nombre','Equipo A','jugadores',jsonb_build_array('Jugador 1','Jugador 2'),'color','#4f7cff'),
        jsonb_build_object('nombre','Equipo B','jugadores',jsonb_build_array('Jugador 1','Jugador 2'),'color','#ff4d4d')),
      'reglas',jsonb_build_object('sets',3,'games',6,'dif2',true,'tb',true,'third','stb'));
    v_fallback := true;
  end if;
  v_rules := v_cfg->'reglas';
  v_policy := jsonb_build_object('id','casual_reserva_v1','reserva_id',p_reserva_id,'rules',v_rules);
  perform pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));

  -- Legacy marker de la MISMA reserva: snapshot/freeze consistente o 409 explícito.
  select * into v_board from public.scoreboard_partidos
   where reserva_id=p_reserva_id and estado not in ('terminado','finalizado','cancelado')
   order by created_at asc limit 1 for update;
  if found then
    v_legacy := v_board.id;
    -- Sin snapshot: NO adoptar/inventar reglas, no escribir nada.
    if not v_has_config or not exists(select 1 from public.scoreboard_match_config where partido_id=v_legacy) then
      return jsonb_build_object('status','conflict','code','LEGACY_CONFIG_CONFLICT','scoreboard_id',v_legacy);
    end if;
    -- Snapshot existente: reserva/sede/cancha/nombres/players/colores + policy deben coincidir.
    if v_board.sede_id is distinct from r.sede_id
       or v_board.cancha is distinct from r.cancha::text
       or v_board.equipo_a_nombre is distinct from (v_cfg->'equipos'->0->>'nombre')
       or v_board.equipo_b_nombre is distinct from (v_cfg->'equipos'->1->>'nombre')
       or (v_board.equipo_a_jugadores->0->>'nombre') is distinct from (v_cfg->'equipos'->0->'jugadores'->>0)
       or (v_board.equipo_a_jugadores->1->>'nombre') is distinct from (v_cfg->'equipos'->0->'jugadores'->>1)
       or (v_board.equipo_b_jugadores->0->>'nombre') is distinct from (v_cfg->'equipos'->1->'jugadores'->>0)
       or (v_board.equipo_b_jugadores->1->>'nombre') is distinct from (v_cfg->'equipos'->1->'jugadores'->>1)
       or lower(coalesce(v_board.color_a,'')) is distinct from lower(coalesce(v_cfg->'equipos'->0->>'color',''))
       or lower(coalesce(v_board.color_b,'')) is distinct from lower(coalesce(v_cfg->'equipos'->1->>'color',''))
       or not exists(select 1 from public.scoreboard_match_config s
         where s.partido_id=v_legacy and s.reserva_id=p_reserva_id
           and s.config=v_cfg and s.rules=v_rules and s.casual_scoring_policy=v_policy) then
      return jsonb_build_object('status','conflict','code','LEGACY_CONFIG_CONFLICT','scoreboard_id',v_legacy);
    end if;
    update public.reserva_scoreboard_config set frozen_at=clock_timestamp(),opened_scoreboard_id=v_legacy,revision=revision+1,updated_by=p_actor_user_id,updated_at=clock_timestamp() where reserva_id=p_reserva_id;
    return jsonb_build_object('status','legacy_frozen','scoreboard_id',v_legacy,'config_revision',v_rev+1,'rules_snapshot',true,'casual_scoring_policy',v_policy,'fallback_ab',v_fallback);
  end if;

  select id into v_active from public.scoreboard_partidos
   where sede_id=r.sede_id and cancha=r.cancha::text and estado not in ('terminado','finalizado','cancelado') limit 1;
  if v_active is not null then
    if exists(select 1 from public.scoreboard_partidos where id=v_active and reserva_id=p_reserva_id) then
      return jsonb_build_object('status','already_opened','scoreboard_id',v_active);
    end if;
    return jsonb_build_object('status','conflict','code','CANCHA_OCUPADA','scoreboard_id',v_active);
  end if;
  insert into public.scoreboard_partidos(
    sede_id,cancha,reserva_id,equipo_a_nombre,equipo_b_nombre,equipo_a_jugadores,equipo_b_jugadores,color_a,color_b,estado,saque_actual
  ) values (
    r.sede_id,r.cancha::text,p_reserva_id,
    v_cfg->'equipos'->0->>'nombre',v_cfg->'equipos'->1->>'nombre',
    jsonb_build_array(jsonb_build_object('nombre',v_cfg->'equipos'->0->'jugadores'->>0),jsonb_build_object('nombre',v_cfg->'equipos'->0->'jugadores'->>1)),
    jsonb_build_array(jsonb_build_object('nombre',v_cfg->'equipos'->1->'jugadores'->>0),jsonb_build_object('nombre',v_cfg->'equipos'->1->'jugadores'->>1)),
    coalesce(v_cfg->'equipos'->0->>'color','#4f7cff'),coalesce(v_cfg->'equipos'->1->>'color','#ff4d4d'),'pendiente','A'
  ) returning id into v_partido;
  insert into public.scoreboard_match_config(partido_id,reserva_id,config,rules,casual_scoring_policy,revision,fallback_ab,copied_by)
  values(v_partido,p_reserva_id,v_cfg,v_rules,v_policy,v_rev,v_fallback,p_actor_user_id);
  if v_rev > 0 then
    update public.reserva_scoreboard_config set frozen_at=clock_timestamp(),opened_scoreboard_id=v_partido,revision=revision+1,updated_by=p_actor_user_id,updated_at=clock_timestamp() where reserva_id=p_reserva_id;
  else
    insert into public.reserva_scoreboard_config(reserva_id,owner_user_id,config,revision,fallback_ab,frozen_at,opened_scoreboard_id,updated_by)
    values(p_reserva_id,r.user_id,v_cfg,1,true,clock_timestamp(),v_partido,p_actor_user_id);
  end if;
  return jsonb_build_object('status','opened','scoreboard_id',v_partido,'config_revision',v_rev+1,'rules_snapshot',true,'casual_scoring_policy',v_policy,'fallback_ab',v_fallback);
end $$;

-- ACL explícita: definer no debe quedar ejecutable por PUBLIC/anon/authenticated.
alter function public.reserva_scoreboard_config_upsert(bigint,uuid,jsonb,bigint) owner to postgres;
revoke all on function public.reserva_scoreboard_config_upsert(bigint,uuid,jsonb,bigint) from public, anon, authenticated;
grant execute on function public.reserva_scoreboard_config_upsert(bigint,uuid,jsonb,bigint) to service_role;
alter function public.reserva_scoreboard_open(bigint,uuid,bigint) owner to postgres;
revoke all on function public.reserva_scoreboard_open(bigint,uuid,bigint) from public, anon, authenticated;
grant execute on function public.reserva_scoreboard_open(bigint,uuid,bigint) to service_role;
revoke all on function public.reserva_scoreboard_start_at(text,text,text) from public, anon, authenticated;

-- dehydrate guard + optional commit guard; NO Watch wrapper.
create or replace function public.scoreboard_assert_casual_policy(p_id uuid,p_policy_expected jsonb)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare b public.scoreboard_partidos%rowtype; s public.scoreboard_match_config%rowtype; tracked boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0));
 select * into b from public.scoreboard_partidos where id=p_id for update;
 if not found then raise exception using errcode='40001',message='CASUAL_POLICY_MARKER_MISSING'; end if;
 if b.reserva_id is null or b.torneo_id is not null or b.partido_torneo_id is not null then raise exception using errcode='40001',message='CASUAL_POLICY_SCOPE_MISMATCH'; end if;
 if to_regclass('nations_marker_private.nations_marker_match') is not null then
  execute 'select exists(select 1 from nations_marker_private.nations_marker_match where match_id=$1::text)' into tracked using p_id;
  if tracked then raise exception using errcode='40001',message='CASUAL_POLICY_NATIONS_FORBIDDEN'; end if;
 end if;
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
create or replace function public.scoreboard_commit_casual_mutation(
 p_id uuid,p_expected_updated_at timestamptz,p_next jsonb,p_kind text,p_history jsonb,p_history_id uuid,p_policy_expected jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 perform public.scoreboard_assert_casual_policy(p_id,p_policy_expected);
 return public.scoreboard_commit_mutation(p_id,p_expected_updated_at,p_next-'casual_scoring_policy'-'_casual_policy_proof',p_kind,p_history,p_history_id);
end $$;

-- partial correction guard (casual policy) + validation.
create or replace function public.scoreboard_casual_partial_valid(p_policy jsonb,p_score jsonb)
returns boolean language plpgsql immutable set search_path=pg_catalog,public as $$
declare r jsonb:=p_policy->'rules'; x jsonb; k text; a bigint; b bigint; hi bigint; lo bigint;
 aw integer:=0; bw integer:=0; i integer:=0; maxsets integer; bytwo boolean; tb boolean; third text;
 ga bigint; gb bigint; pa bigint; pb bigint; istb boolean; stb boolean;
begin
 if p_policy->>'id' is distinct from 'casual_reserva_v1' or jsonb_typeof(r) is distinct from 'object' then return false; end if;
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
create or replace function public.scoreboard_correct_casual_partial(
 p_id uuid,p_expected timestamptz,p_actor uuid,p_reason text,p_score jsonb,p_policy_expected jsonb
)returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 perform public.scoreboard_assert_casual_policy(p_id,p_policy_expected);
 if not public.scoreboard_casual_partial_valid(p_policy_expected->'policy',p_score)then
  raise exception using errcode='22023',message='Invalid casual partial correction';
 end if;
 return public.scoreboard_correct_partial(p_id,p_expected,p_actor,p_reason,p_score);
end $$;
revoke all on function public.scoreboard_casual_partial_valid(jsonb,jsonb)from public,anon,authenticated,service_role;
revoke all on function public.scoreboard_correct_casual_partial(uuid,timestamptz,uuid,text,jsonb,jsonb)from public,anon,authenticated;
grant execute on function public.scoreboard_correct_casual_partial(uuid,timestamptz,uuid,text,jsonb,jsonb)to service_role;

-- ACL extra
revoke all on function public.scoreboard_assert_casual_policy(uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.scoreboard_commit_casual_mutation(uuid,timestamptz,jsonb,text,jsonb,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.scoreboard_commit_casual_mutation(uuid,timestamptz,jsonb,text,jsonb,uuid,jsonb) to service_role;
commit;
