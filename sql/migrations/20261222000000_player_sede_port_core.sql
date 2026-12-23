-- PRODUCTION165 · CORE ADDITIVE CANDIDATE (NOT APPROVED, NOT EXECUTED)
-- Base comparison: git show 1a4dcdb -> 3f97 (read-only).
-- No data backfill, no role changes, no default changes on existing states,
-- no rewrite of existing rows. Apply only after ROOT review/preflight.
-- QA guards and QA tables are deliberately NOT promoted here.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('public.sedes') IS NULL OR to_regclass('public.reservas') IS NULL THEN
    RAISE EXCEPTION 'PLAYER_SEDE_PRODUCTION_PORT_PREREQUISITE_REQUIRED';
  END IF;
END $$;

-- 1a) Legacy sedes are preserved AS-IS: no alta_estado/provisoria_hasta
-- columns, no default, no backfill. Production code omits lifecycle columns
-- when the production gate is active; QA keeps its historical behavior.

-- 1b) Mi Sede settings: new table, exact fields from sql/20261214003500_mi_sede_settings.sql.
CREATE TABLE IF NOT EXISTS public.sedes_mi_sede_settings (
  sede_id bigint PRIMARY KEY REFERENCES public.sedes(id),
  revision integer NOT NULL CHECK (revision > 0),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 40000),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.sedes_mi_sede_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sedes_mi_sede_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.sedes_mi_sede_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.sedes_mi_sede_settings TO service_role;

-- 2) Instructor requests. Production names (no _qa suffix, no QA prerequisite).
CREATE TABLE IF NOT EXISTS public.sede_instructor_requests_qa (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sede_id bigint NOT NULL REFERENCES public.sedes(id),
  created_by uuid NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 120),
  email text NOT NULL CHECK (email = lower(email) AND length(email) <= 254),
  estado text NOT NULL DEFAULT 'pendiente_no_enviada' CHECK (estado IN ('pendiente_no_enviada', 'retirada')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  idempotency_key text NOT NULL,
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (sede_id, created_by, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS sede_instructor_request_pending_email_qa
  ON public.sede_instructor_requests_qa (sede_id, email)
  WHERE estado = 'pendiente_no_enviada';
CREATE TABLE IF NOT EXISTS public.sede_instructor_request_history_qa (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public.sede_instructor_requests_qa(id),
  actor_id uuid NOT NULL,
  estado text NOT NULL CHECK (estado IN ('pendiente_no_enviada', 'retirada')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.sede_instructor_requests_qa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sede_instructor_request_history_qa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sede_instructor_requests_qa, public.sede_instructor_request_history_qa FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.sede_instructor_requests_qa_id_seq, public.sede_instructor_request_history_qa_id_seq FROM PUBLIC, anon, authenticated;

-- 3) Sede direct reservation operations ledger. Historical contract name kept (neutral marker).
CREATE TABLE IF NOT EXISTS public.club_reserva_operaciones_qa (
  operation_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  sede_id bigint NOT NULL REFERENCES public.sedes(id),
  reserva_id bigint NOT NULL REFERENCES public.reservas(id),
  action text NOT NULL CHECK (action IN ('crear', 'cobrar', 'mover', 'cancelar', 'asistencia')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 5000),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 5000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS club_reserva_operaciones_qa_history
  ON public.club_reserva_operaciones_qa (reserva_id, created_at DESC);
ALTER TABLE public.club_reserva_operaciones_qa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_reserva_operaciones_qa FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_reserva_operaciones_qa FROM PUBLIC, anon, authenticated, service_role;

-- 4) Payment connections OAuth/lifecycle tables, exact additive contract.
CREATE TABLE IF NOT EXISTS public.payment_connection_oauth_states (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  actor_id uuid NOT NULL,
  sede_id bigint NOT NULL REFERENCES public.sedes(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('mercadopago', 'stripe')),
  environment text NOT NULL CHECK (environment IN ('test', 'live')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'code_pending', 'exchanging', 'consumed', 'failed', 'error')),
  pkce_verifier_enc text,
  code_enc text,
  code_expires_at timestamptz,
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[A-Za-z0-9_]{3,64}$'),
  callback_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK (provider <> 'mercadopago' OR pkce_verifier_enc IS NOT NULL OR status IN ('error', 'failed', 'consumed'))
);
CREATE INDEX IF NOT EXISTS payment_connection_oauth_states_expiry_idx
  ON public.payment_connection_oauth_states (expires_at)
  WHERE status IN ('pending', 'code_pending', 'exchanging');
CREATE TABLE IF NOT EXISTS public.payment_connections (
  id bigserial PRIMARY KEY,
  sede_id bigint NOT NULL REFERENCES public.sedes(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('mercadopago', 'stripe')),
  environment text NOT NULL CHECK (environment IN ('test', 'live')),
  provider_account_id text NOT NULL CHECK (length(provider_account_id) BETWEEN 1 AND 255),
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'revoked')),
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  token_enc text,
  refresh_token_enc text,
  scope text,
  connected_by uuid NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_validated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sede_id, provider, environment)
);
ALTER TABLE public.payment_connections
  ADD COLUMN IF NOT EXISTS token_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS refresh_rotated_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error_code text;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payment_connections_last_error_code_check'
      AND conrelid = 'public.payment_connections'::regclass
  ) THEN
    ALTER TABLE public.payment_connections
      ADD CONSTRAINT payment_connections_last_error_code_check
      CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_]{3,64}$');
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS payment_connections_provider_account_idx
  ON public.payment_connections (provider, environment, provider_account_id);
ALTER TABLE public.payment_connection_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_connection_oauth_states, public.payment_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_connection_oauth_states TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_connections TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.payment_connections_id_seq TO service_role;

-- 5) Reservation cancellation policy snapshot (nullable additive column + trigger).
ALTER TABLE public.reservas ADD COLUMN IF NOT EXISTS cancellation_policy_snapshot jsonb;
ALTER TABLE public.reservas ADD COLUMN IF NOT EXISTS qa_cancellation_provenance jsonb;
CREATE OR REPLACE FUNCTION public.reserva_capture_cancellation_policy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE sid bigint; matched bigint[]; saved_revision integer; policy jsonb;
BEGIN
 IF TG_OP = 'UPDATE' THEN
  IF NEW.cancellation_policy_snapshot IS DISTINCT FROM OLD.cancellation_policy_snapshot THEN
   RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Reservation cancellation conditions are immutable';
  END IF;
  RETURN NEW;
 END IF;
 sid := NEW.sede_id;
 IF sid IS NULL AND NEW.sede IS NOT NULL THEN
  SELECT array_agg(id) INTO matched FROM public.sedes WHERE nombre = NEW.sede;
  IF array_length(matched, 1) = 1 THEN sid := matched[1]; END IF;
 END IF;
 IF sid IS NOT NULL THEN
  PERFORM id FROM public.sedes WHERE id = sid FOR SHARE;
  SELECT revision, settings -> 'cancelacion' INTO saved_revision, policy
    FROM public.sedes_mi_sede_settings WHERE sede_id = sid FOR SHARE;
 END IF;
 IF policy IS NOT NULL AND policy <> 'null'::jsonb THEN
  IF jsonb_typeof(policy) <> 'object' OR jsonb_typeof(policy -> 'activo') IS DISTINCT FROM 'boolean'
   OR jsonb_typeof(policy -> 'horas') IS DISTINCT FROM 'number' OR (policy ->> 'horas')::numeric < 0
   OR (policy ->> 'horas')::numeric > 168 OR trunc((policy ->> 'horas')::numeric) <> (policy ->> 'horas')::numeric THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Saved cancellation conditions are unavailable';
  END IF;
 END IF;
 NEW.cancellation_policy_snapshot := jsonb_build_object('version', 1, 'settings_revision', coalesce(saved_revision, 0), 'cancelacion', policy);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reserva_capture_cancellation_policy() FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'reserva_capture_cancellation_policy'
      AND tgrelid = 'public.reservas'::regclass
  ) THEN
    CREATE TRIGGER reserva_capture_cancellation_policy
      BEFORE INSERT OR UPDATE OF cancellation_policy_snapshot ON public.reservas
      FOR EACH ROW EXECUTE FUNCTION public.reserva_capture_cancellation_policy();
  END IF;
END $$;

-- 6) Reservation ball ownership, nullable additive field.
ALTER TABLE public.reservas ADD COLUMN IF NOT EXISTS balon text;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'reservas_balon_check' AND conrelid = 'public.reservas'::regclass
  ) THEN
    ALTER TABLE public.reservas
      ADD CONSTRAINT reservas_balon_check CHECK (balon IN ('propio', 'prestado'));
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
