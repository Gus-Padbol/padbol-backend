-- Candidate only; not executed by actor 13. ROOT reviews before migration.
-- Adds lifecycle metadata to the OAuth payment connection tables.
-- No token is stored in plaintext and no provider account is created here.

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

COMMENT ON COLUMN public.payment_connections.token_expires_at IS
  'Mercado Pago access-token expiry as UTC timestamptz (from expires_in).';
COMMENT ON COLUMN public.payment_connections.refresh_rotated_at IS
  'Last successful encrypted refresh-token rotation.';
COMMENT ON COLUMN public.payment_connections.last_error_code IS
  'Safe lifecycle error code only; never a provider body or raw reason.';
