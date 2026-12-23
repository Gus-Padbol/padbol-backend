-- Append-only venue operation audit (PDS826 support action history).
-- Lifecycle stays in public.sedes_altas_auditoria (never repurposed). This table
-- is for venue CONFIGURATION operations only.
--
-- SAFETY MODEL
--   * Append-only is ENFORCED by triggers (block UPDATE/DELETE/TRUNCATE), not prose.
--   * RLS is enabled AND forced; only the existing service_role authority can read/insert
--     (service_role bypasses RLS and is granted the minimum). No new human roles/policies.
--   * PUBLIC/anon/authenticated have NO table or sequence access.
--   * No permissive "USING (true)" policy is ever created.
--   * The guard function pins a safe search_path; no dynamic SQL / injection surface.
--   * Collision preflight FAILS CLOSED if the table already exists with an unexpected shape.
--   * There is NO drop-table rollback in this file. Application rollback retains schema/history.
--
-- Rollback guidance (only if the whole feature is abandoned, NOT part of normal deploy):
--   Application rollback simply removes the two covered append calls and the read route;
--   the audit table/history remain (no destructive backfill). A full DDL revert is a
--   separate, explicitly authorized decision — never an unconditional drop.

begin;
do $$begin
 if to_regclass('public.sedes_operacion_auditoria') is not null then
  raise exception 'Audit table already exists: inspect preserved schema/history before any migration';
 end if;
end$$;

create table public.sedes_operacion_auditoria (
  id bigint generated always as identity primary key,
  sede_id bigint not null references public.sedes(id),
  actor_user_id uuid not null,
  actor_name text,
  actor_role text not null check(actor_role in ('admin_club','super_admin')),
  accion text not null check(accion in ('mi_sede_settings:update','mi_sede_horario:update','sede_profile:update','sede_duration:create','sede_duration:update','sede_duration:delete','cancha:create','cancha:update','sede_cover:update','template:create','template:delete','tournament:create','scoreboard:clock:start','scoreboard:clock:pause','scoreboard:point','scoreboard:undo','scoreboard:tiebreak','scoreboard:reset','scoreboard:free:create','scoreboard:screen_config:save','scoreboard:reserva:open','club_reserva:create','club_reserva:cobrar','club_reserva:mover','club_reserva:cancelar','club_reserva:asistencia')),
  resumen text,
  revision integer,
  created_at timestamptz not null default clock_timestamp()
);

create index sedes_operacion_auditoria_sede_idx
  on public.sedes_operacion_auditoria (sede_id, created_at desc, id desc);

-- Append-only guard: block UPDATE/DELETE/TRUNCATE for every role, including service_role.
create function public.sedes_operacion_auditoria_guard()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'sedes_operacion_auditoria is append-only';
end;
$$;

create trigger sedes_operacion_auditoria_no_update
  before update on public.sedes_operacion_auditoria
  for each row execute function public.sedes_operacion_auditoria_guard();

create trigger sedes_operacion_auditoria_no_delete
  before delete on public.sedes_operacion_auditoria
  for each row execute function public.sedes_operacion_auditoria_guard();

create trigger sedes_operacion_auditoria_no_truncate
  before truncate on public.sedes_operacion_auditoria
  for each statement execute function public.sedes_operacion_auditoria_guard();

-- Row-level security: enabled and forced; no permissive policy.
alter table public.sedes_operacion_auditoria enable row level security;
alter table public.sedes_operacion_auditoria force row level security;

-- Remove all non-service access to the table and its identity sequence.
revoke all on public.sedes_operacion_auditoria from public, anon, authenticated, service_role;
revoke all on sequence public.sedes_operacion_auditoria_id_seq from public, anon, authenticated, service_role;

-- Only the existing backend service authority may read/insert (RLS bypass via service_role).
grant select, insert on public.sedes_operacion_auditoria to service_role;
grant usage, select on sequence public.sedes_operacion_auditoria_id_seq to service_role;
revoke all on function public.sedes_operacion_auditoria_guard() from public,anon,authenticated,service_role;
commit;
