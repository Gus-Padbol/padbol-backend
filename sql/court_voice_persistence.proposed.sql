-- PROPOSAL ONLY: not applied to remote QA/prod. Explicit public schema.
-- Court `cancha` is a reservation court NUMBER, not a canchas.id: no FK to
-- public.canchas is created here. The host must validate (sede_id, cancha)
-- against its canonical court availability before issuing/using a lease.
-- Replaying this file is safe: tables/constraints/grants are idempotent.
BEGIN;

CREATE TABLE IF NOT EXISTS public.court_voice_state (
  sede_id bigint NOT NULL CHECK (sede_id > 0),
  cancha integer NOT NULL CHECK (cancha > 0),
  config jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  CONSTRAINT court_voice_state_pkey PRIMARY KEY (sede_id, cancha),
  CONSTRAINT court_voice_state_sede_fk FOREIGN KEY (sede_id)
    REFERENCES public.sedes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.court_voice_lease (
  sede_id bigint NOT NULL CHECK (sede_id > 0),
  cancha integer NOT NULL CHECK (cancha > 0),
  token uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  principal_id text NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 200),
  fence bigint NOT NULL DEFAULT 1 CHECK (fence > 0),
  issued_at timestamptz NOT NULL,
  max_expires_at timestamptz NOT NULL,
  CONSTRAINT court_voice_lease_pkey PRIMARY KEY (sede_id, cancha),
  CONSTRAINT court_voice_lease_window CHECK (max_expires_at >= expires_at),
  CONSTRAINT court_voice_lease_sede_fk FOREIGN KEY (sede_id)
    REFERENCES public.sedes(id) ON DELETE CASCADE
);

-- Pairing: long random codes/tokens are transmitted only in bodies; only
-- SHA-256 digests are persisted. No admin credential is returned to a display.
CREATE TABLE IF NOT EXISTS public.court_voice_pairing (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  sede_id bigint NOT NULL CHECK (sede_id > 0),
  cancha integer NOT NULL CHECK (cancha > 0),
  issued_by text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CONSTRAINT court_voice_pairing_sede_fk FOREIGN KEY (sede_id)
    REFERENCES public.sedes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.court_voice_tv_session (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  sede_id bigint NOT NULL CHECK (sede_id > 0),
  cancha integer NOT NULL CHECK (cancha > 0),
  display_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT court_voice_tv_session_sede_fk FOREIGN KEY (sede_id)
    REFERENCES public.sedes(id) ON DELETE CASCADE
);

-- Shared rate limiter (issue/exchange). Atomic UPSERT lives in
-- lib/courtVoiceRateLimit.js; this table is server-only.
CREATE TABLE IF NOT EXISTS public.court_voice_rate_limit (
  rate_key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts >= 0)
);

-- Existing installs created before named FKs: add them only if missing.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'court_voice_state_sede_fk') THEN
    ALTER TABLE public.court_voice_state ADD CONSTRAINT court_voice_state_sede_fk
      FOREIGN KEY (sede_id) REFERENCES public.sedes(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'court_voice_lease_sede_fk') THEN
    ALTER TABLE public.court_voice_lease ADD CONSTRAINT court_voice_lease_sede_fk
      FOREIGN KEY (sede_id) REFERENCES public.sedes(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'court_voice_pairing_sede_fk') THEN
    ALTER TABLE public.court_voice_pairing ADD CONSTRAINT court_voice_pairing_sede_fk
      FOREIGN KEY (sede_id) REFERENCES public.sedes(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'court_voice_tv_session_sede_fk') THEN
    ALTER TABLE public.court_voice_tv_session ADD CONSTRAINT court_voice_tv_session_sede_fk
      FOREIGN KEY (sede_id) REFERENCES public.sedes(id) ON DELETE CASCADE;
  END IF;
END $$;

ALTER TABLE public.court_voice_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.court_voice_lease ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.court_voice_pairing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.court_voice_tv_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.court_voice_rate_limit ENABLE ROW LEVEL SECURITY;

-- Server-only tables. PUBLIC plus QA roles anon/authenticated must not see them.
REVOKE ALL ON public.court_voice_state, public.court_voice_lease,
  public.court_voice_pairing, public.court_voice_tv_session,
  public.court_voice_rate_limit FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.court_voice_state, public.court_voice_lease, public.court_voice_pairing, public.court_voice_tv_session, public.court_voice_rate_limit FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.court_voice_state, public.court_voice_lease, public.court_voice_pairing, public.court_voice_tv_session, public.court_voice_rate_limit FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO service_role';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.court_voice_state, public.court_voice_lease, public.court_voice_pairing, public.court_voice_tv_session, public.court_voice_rate_limit TO service_role';
  END IF;
END $$;

COMMIT;
