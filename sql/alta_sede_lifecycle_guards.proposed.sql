-- PROPOSAL ONLY. Review on actual QA schema/triggers before authorized application.
-- No grants or RLS policy expansion. SECURITY INVOKER respects caller privileges.
-- Requires alta_sede_persistence.proposed.sql columns first.
begin;

create or replace function public.pm_guard_sede_alta_lifecycle()
returns trigger language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  if current_user in ('postgres', 'service_role') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.alta_estado is not null or new.provisoria_hasta is not null
       or new.alta_en is not null or new.habilitada_en is not null
       or new.revocada_en is not null
       or new.tipo_sede is distinct from 'reservable' then
      raise exception using errcode = '42501', message = 'ALTA_LIFECYCLE_PRIVILEGED_WRITE_REQUIRED';
    end if;
  elsif row(new.alta_estado,new.provisoria_hasta,new.alta_en,new.habilitada_en,new.revocada_en,new.tipo_sede)
     is distinct from row(old.alta_estado,old.provisoria_hasta,old.alta_en,old.habilitada_en,old.revocada_en,old.tipo_sede) then
    raise exception using errcode = '42501', message = 'ALTA_LIFECYCLE_PRIVILEGED_WRITE_REQUIRED';
  end if;
  if tg_op = 'UPDATE' and old.alta_estado is not null then
    if not coalesce((old.alta_estado = 'provisoria' and old.provisoria_hasta > clock_timestamp())
      or (old.alta_estado = 'habilitada' and old.tipo_sede = 'reservable' and old.licencia_activa is true), false) then
      raise exception using errcode = '42501', message = 'ALTA_LIFECYCLE_CLIENT_UPDATE_UNAVAILABLE';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists pm_sede_alta_lifecycle_guard on public.sedes;
create trigger pm_sede_alta_lifecycle_guard before insert or update on public.sedes
for each row execute function public.pm_guard_sede_alta_lifecycle();

create or replace function public.pm_guard_reserva_sede_alta()
returns trigger language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  venue record;
  candidate record;
  matches integer := 0;
begin
  -- Existing cancellation/refund/payment status changes remain possible after
  -- revocation. Reopening a canceled reservation is a new access decision.
  if tg_op = 'UPDATE' then
    -- Actual occupancy also consumes these aliases. JSONB field access keeps
    -- old reservation schemas without optional aliases compatible.
    if row(new.sede_id,new.sede,new.fecha,new.hora,new.cancha,new.duracion_minutos,
           to_jsonb(new)->'hora_inicio',to_jsonb(new)->'hora_fin',to_jsonb(new)->'cancha_id')
       is not distinct from row(old.sede_id,old.sede,old.fecha,old.hora,old.cancha,old.duracion_minutos,
           to_jsonb(old)->'hora_inicio',to_jsonb(old)->'hora_fin',to_jsonb(old)->'cancha_id')
       and not (lower(coalesce(old.estado,'')) in ('cancelada','cancelado','cancelled','canceled','reembolsada','reembolsado')
         and lower(coalesce(new.estado,'')) not in ('cancelada','cancelado','cancelled','canceled','reembolsada','reembolsado')) then
      return new;
    end if;
  end if;
  if new.sede_id is not null then
    select s.id,s.nombre,s.alta_estado,s.provisoria_hasta,s.tipo_sede,s.licencia_activa
      into venue from public.sedes s where s.id = new.sede_id for share;
    if not found or venue.nombre is distinct from new.sede then
      raise exception using errcode = '23514', message = 'RESERVA_SEDE_IDENTITY_INVALID';
    end if;
  else
    -- Lock actual rows, not a window/aggregate query. Never guess with LIMIT 1.
    for candidate in select s.id,s.nombre,s.alta_estado,s.provisoria_hasta,s.tipo_sede,s.licencia_activa
      from public.sedes s where s.nombre = new.sede order by s.id for share loop
      matches := matches + 1;
      venue := candidate;
      if matches > 1 then
        raise exception using errcode = '23514', message = 'RESERVA_SEDE_IDENTITY_AMBIGUOUS';
      end if;
    end loop;
    if matches <> 1 then
      raise exception using errcode = '23514', message = 'RESERVA_SEDE_IDENTITY_INVALID';
    end if;
    -- Keep the existing legacy row shape; identify/lock without backfilling ID.
  end if;
  -- Evaluate wall clock AFTER lock wait, not transaction_timestamp/now().
  if venue.alta_estado is null then return new; end if;
  if venue.alta_estado = 'provisoria' and venue.provisoria_hasta > clock_timestamp() then return new; end if;
  if venue.alta_estado = 'habilitada' and venue.tipo_sede = 'reservable' and venue.licencia_activa is true then return new; end if;
  raise exception using errcode = '23514', message = 'RESERVA_SEDE_ALTA_UNAVAILABLE';
end $$;

drop trigger if exists pm_reserva_sede_alta_guard on public.reservas;
create trigger pm_reserva_sede_alta_guard before insert or update on public.reservas
for each row execute function public.pm_guard_reserva_sede_alta();

-- Trigger functions are not callable public RPCs. No new execution/table grants.
-- This proposal covers sedes writes and reservation insertion/rescheduling.
-- It does NOT close direct-client writes to canchas, tournaments, prices,
-- schedules, classes or other venue-owned tables. Their real policies/schema
-- require a separate inventory and venue lifecycle guard before full release.
-- Real QA same-event triggers execute alphabetically: validate interactions with
-- scoreboard/classes/overlap/license triggers, including any that rewrite NEW
-- venue/schedule fields after this BEFORE guard. Local fixture omits these.
revoke all on function public.pm_guard_sede_alta_lifecycle() from public;
revoke all on function public.pm_guard_reserva_sede_alta() from public;
commit;
