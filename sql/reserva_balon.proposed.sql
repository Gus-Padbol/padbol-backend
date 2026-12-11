-- QA candidate only. Requires explicit catalog review before application.
-- NULL is unknown/unrecorded. No false historical 'propio' backfill or fee.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
ALTER TABLE public.reservas ADD COLUMN balon text DEFAULT NULL;
ALTER TABLE public.reservas ADD CONSTRAINT reservas_balon_check
 CHECK (balon IN ('propio','prestado'));
COMMIT;
