-- Production165 torneos/player port of exact recovered SQL supabase/migrations/20261214153141_torneo_plantillas.sql.
-- Recovered commit: 3f97b8d10e868faa4d2e26361694fd3a8475f9fe. Real functions/triggers, not stubs.
-- Production adaptation: removed QA-only prerequisite blocks, qa_only flags and the test-event-only opening notice gate.
-- T1/T2: venue tournament configuration templates (QA candidate).
-- Stores only reusable configuration; never participants, payments, results or dates.
begin;

create table if not exists public.torneo_plantillas (
  id bigserial primary key,
  sede_id bigint not null references public.sedes(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  nombre text not null,
  config jsonb not null default '{}'::jsonb,
  idempotency_key text not null,
  request_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  constraint torneo_plantillas_nombre_len check (char_length(btrim(nombre)) between 1 and 120),
  constraint torneo_plantillas_idempotency_len check (char_length(btrim(idempotency_key)) between 1 and 200),
  constraint torneo_plantillas_request_hash_len check (char_length(request_hash) between 32 and 128),
  constraint torneo_plantillas_config_object check (jsonb_typeof(config) = 'object')
);

create unique index if not exists torneo_plantillas_idempotency_uq
  on public.torneo_plantillas (sede_id, created_by, idempotency_key)
  where deleted_at is null;

create index if not exists torneo_plantillas_sede_active_idx
  on public.torneo_plantillas (sede_id, updated_at desc)
  where deleted_at is null;

alter table public.torneo_plantillas enable row level security;
revoke all on public.torneo_plantillas from public, anon, authenticated;
grant select, insert, update, delete on public.torneo_plantillas to service_role;
revoke all on sequence public.torneo_plantillas_id_seq from public, anon, authenticated;
grant usage, select on sequence public.torneo_plantillas_id_seq to service_role;

commit;
