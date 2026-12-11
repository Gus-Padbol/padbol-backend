-- =============================================================================
-- PROPUESTA · NO EJECUTAR AUTOMÁTICAMENTE
-- Alta de sede provisoria · persistencia mínima
-- Metadata QA leída: vxikhdulhuvghfqeutnp; propuesta NO aplicada remotamente.
-- QA no tiene tipo_sede y exige horarios/precio/WhatsApp NOT NULL.
-- Ensayar localmente con esa metadata y verificar binding antes de aplicar.
-- No aplica server.js/rutas; no equivale a compatibilidad completa de QA.
--
-- Separación de privacidad:
--   sedes ................ SÓLO lifecycle/tipo/fechas públicas
--   sedes_altas_privadas . titular + idempotencia + motivo; service_role only
-- =============================================================================
begin;

-- 1) Lifecycle público en sedes. NO agregar titular/idempotencia/motivo acá:
--    sedes tiene SELECT/grants públicos y no debe exponerlos por PostgREST.
alter table public.sedes add column if not exists alta_estado text;
alter table public.sedes add column if not exists provisoria_hasta timestamptz;
alter table public.sedes add column if not exists alta_en timestamptz;
alter table public.sedes add column if not exists habilitada_en timestamptz;
alter table public.sedes add column if not exists revocada_en timestamptz;
alter table public.sedes add column if not exists actualizado_en timestamptz default now();

alter table public.sedes drop constraint if exists sedes_alta_estado_check;
alter table public.sedes add constraint sedes_alta_estado_check
  check (alta_estado is null or alta_estado in ('provisoria','habilitada','revocada','suspendida'));

alter table public.sedes drop constraint if exists sedes_alta_vencimiento_check;
alter table public.sedes add constraint sedes_alta_vencimiento_check
  check (alta_estado is distinct from 'provisoria' or provisoria_hasta is not null);

-- 2) Tabla privada: titular, idempotencia y motivo. RLS + service_role only.
create table if not exists public.sedes_altas_privadas (
  sede_id bigint primary key references public.sedes(id) on delete cascade,
  titular_user_id uuid not null references auth.users(id) on delete cascade,
  titular_nombre text,
  titular_email text,
  titular_telefono text,
  idempotency_key text not null,
  idempotency_payload_hash text not null,
  motivo_revocacion text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sedes_altas_privadas_idempotency_hash_check
    check (idempotency_payload_hash ~ '^[a-f0-9]{64}$'),
  constraint sedes_altas_privadas_idempotency_pair_check
    check (idempotency_key is not null and idempotency_payload_hash is not null)
);
create unique index if not exists sedes_altas_privadas_idempotency_key_uidx
  on public.sedes_altas_privadas (idempotency_key);
create index if not exists sedes_altas_privadas_principal_idx
  on public.sedes_altas_privadas (titular_user_id, idempotency_key);

alter table public.sedes_altas_privadas enable row level security;
-- No policies para anon/authenticated: cero lectura/escritura directa.
revoke all on table public.sedes_altas_privadas from public;
revoke all on table public.sedes_altas_privadas from anon, authenticated;
grant all on table public.sedes_altas_privadas to service_role;

-- 3) Tipo de sede y exención SOLO para provisoria. Se preservan las
--    correcciones QA: crear tipo_sede antes de referenciarla y no relajar
--    horarios/precio/WhatsApp para reservables.
alter table public.sedes add column if not exists tipo_sede text not null default 'reservable';
-- Mi Sede configura estos precios por duración (ya existen en QA).
-- No inventar precio genérico ni modificar duracion_reserva_minutos.
alter table public.sedes add column if not exists precio_60min integer;
alter table public.sedes add column if not exists precio_90min integer;
alter table public.sedes add column if not exists precio_120min integer;
alter table public.sedes drop constraint if exists sedes_tipo_sede_valido;
alter table public.sedes add constraint sedes_tipo_sede_valido
  check (tipo_sede is not null and tipo_sede in ('reservable','torneo','provisoria'));

alter table public.sedes drop constraint if exists sedes_reserva_completa_si_reservable;
alter table public.sedes add constraint sedes_reserva_completa_si_reservable
  check (
    (tipo_sede = 'provisoria' and alta_estado in ('provisoria','revocada','suspendida')) is true
    or (
      cantidad_canchas is not null
      and horario_apertura is not null
      and horario_cierre is not null
      and case
        -- Sólo el nuevo lifecycle habilitado puede usar un precio específico
        -- sin completar el genérico. Cero es válido; NULL no evita el CHECK.
        when alta_estado = 'habilitada' and tipo_sede = 'reservable' then
          (precio_por_reserva >= 0 or precio_60min >= 0
           or precio_90min >= 0 or precio_120min >= 0) is true
        -- Históricas y torneos preservan el genérico obligatorio anterior.
        else precio_por_reserva is not null
      end
      and whatsapp_contacto is not null
    )
  );

-- El CHECK anterior se valida ANTES de relajar los NOT NULL globales.
-- Horarios/WhatsApp siguen obligatorios; históricas/torneos preservan genérico.
alter table public.sedes alter column horario_apertura drop not null;
alter table public.sedes alter column horario_cierre drop not null;
alter table public.sedes alter column precio_por_reserva drop not null;
alter table public.sedes alter column whatsapp_contacto drop not null;

-- 4) Auditoría de alta/aprobación/revocación (tabla privada).
create table if not exists public.sedes_altas_auditoria (
  id bigserial primary key,
  sede_id bigint not null references public.sedes(id) on delete cascade,
  accion text not null check (accion in ('alta_provisoria','approve','revoke')),
  principal_user_id uuid references auth.users(id) on delete set null,
  estado_anterior text,
  estado_nuevo text,
  idempotency_key text,
  payload_hash text,
  provisoria_hasta timestamptz,
  motivo text,
  created_at timestamptz not null default now()
);
create index if not exists sedes_altas_auditoria_sede_idx
  on public.sedes_altas_auditoria (sede_id, created_at desc);

alter table public.sedes_altas_auditoria enable row level security;
revoke all on table public.sedes_altas_auditoria from public;
revoke all on table public.sedes_altas_auditoria from anon, authenticated;
grant all on table public.sedes_altas_auditoria to service_role;
grant usage, select on sequence public.sedes_altas_auditoria_id_seq to service_role;

comment on table public.sedes_altas_privadas is
  'Titular, idempotencia y motivo del alta; RLS sin policies, sólo service_role.';
comment on column public.sedes.alta_estado is
  'provisoria|habilitada|revocada|suspendida; NULL = sede histórica/habilitada';
comment on column public.sedes.provisoria_hasta is
  'Fin del alta provisoria (now()+7 días); NULL para habilitadas/históricas';
comment on table public.sedes_altas_auditoria is
  'Auditoría del alta provisoria y sus transiciones; sólo service_role';

commit;
