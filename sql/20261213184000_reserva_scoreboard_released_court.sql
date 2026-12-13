-- Suspended markers release their court through the existing atomic suspension.
-- Active marker, reservation identity, own suspended marker and revision checks remain intact.
BEGIN;
CREATE OR REPLACE FUNCTION public.reserva_scoreboard_open(p_reserva_id bigint, p_actor_user_id uuid, p_expected_revision bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
   where sede_id=r.sede_id and cancha=r.cancha::text and estado not in ('terminado','finalizado','cancelado','suspendido') limit 1;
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
end $function$;

REVOKE ALL ON FUNCTION public.reserva_scoreboard_open(bigint,uuid,bigint) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserva_scoreboard_open(bigint,uuid,bigint) TO service_role;
COMMIT;
