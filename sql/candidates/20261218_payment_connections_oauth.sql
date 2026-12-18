-- Candidate only. Do not execute until ROOT reviews migration, env and QA gate.
-- OAuth links existing Mercado Pago / Stripe Connect Standard accounts to a venue.
-- No tokens are stored in plaintext; no connected account is created here.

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

CREATE INDEX IF NOT EXISTS payment_connections_provider_account_idx
  ON public.payment_connections (provider, environment, provider_account_id);

ALTER TABLE public.payment_connection_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_connections ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_connection_oauth_states FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_connection_oauth_states TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_connections TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.payment_connections_id_seq TO service_role;

COMMENT ON TABLE public.payment_connection_oauth_states IS
  'Short-lived OAuth state bound to actor, sede, provider and test/live environment. Raw state and tokens are not stored.';
COMMENT ON TABLE public.payment_connections IS
  'Existing provider accounts linked through OAuth; token ciphertext uses PAYMENT_CONNECTIONS_ENCRYPTION_KEY. Checkout routing is a separate guarded change.';
