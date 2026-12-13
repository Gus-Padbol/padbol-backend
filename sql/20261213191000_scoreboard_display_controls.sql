-- Additive display state; existing authenticated venue PATCH/CAS controls writes.
BEGIN;
ALTER TABLE public.scoreboard_partidos ADD COLUMN IF NOT EXISTS tv_plate_off boolean NOT NULL DEFAULT false;
ALTER TABLE public.scoreboard_partidos ADD COLUMN IF NOT EXISTS tv_pause_reason text NOT NULL DEFAULT '';
NOTIFY pgrst,'reload schema';
COMMIT;
