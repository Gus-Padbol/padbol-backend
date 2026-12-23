ALTER TABLE public.reservas ADD COLUMN IF NOT EXISTS qa_cancellation_provenance jsonb;
-- No history backfill, permission changes or production deployment.
