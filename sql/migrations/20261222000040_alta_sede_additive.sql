-- PRODUCTION165 alta-sede additive adaptation. ROOT review before apply.
-- New lifecycle columns are NULLABLE; existing CHECKs are expanded transactionally
-- for true provisional venues; no default or backfill. The 7
-- historical sedes keep NULL; existing license/type/state values are untouched.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
DO $$ BEGIN
 IF to_regclass('public.sedes') IS NULL OR to_regclass('auth.users') IS NULL THEN
  RAISE EXCEPTION 'ALTA_SEDE_PREREQUISITE_REQUIRED';
 END IF;
END $$;
-- New nullable lifecycle fields only. No default values.
ALTER TABLE public.sedes ADD COLUMN IF NOT EXISTS alta_estado text;
ALTER TABLE public.sedes ADD COLUMN IF NOT EXISTS provisoria_hasta timestamptz;
ALTER TABLE public.sedes ADD COLUMN IF NOT EXISTS alta_en timestamptz;
ALTER TABLE public.sedes ADD COLUMN IF NOT EXISTS habilitada_en timestamptz;
ALTER TABLE public.sedes ADD COLUMN IF NOT EXISTS revocada_en timestamptz;
ALTER TABLE public.sedes ADD COLUMN IF NOT EXISTS actualizado_en timestamptz;
-- Authorized transactional expansion of the two existing business CHECKs.
-- Old values (reservable, torneo) and the old reservable completeness rules are
-- preserved; 'provisoria' is added only for new-lifecycle alta rows. No data is
-- rewritten/backfilled and both old and new rows must satisfy the replacement.
ALTER TABLE public.sedes DROP CONSTRAINT IF EXISTS sedes_tipo_sede_valido;
ALTER TABLE public.sedes ADD CONSTRAINT sedes_tipo_sede_valido
 CHECK (tipo_sede IS NOT NULL AND tipo_sede = ANY (ARRAY['reservable','torneo','provisoria']));
ALTER TABLE public.sedes DROP CONSTRAINT IF EXISTS sedes_reserva_completa_si_reservable;
ALTER TABLE public.sedes ADD CONSTRAINT sedes_reserva_completa_si_reservable
 CHECK (
  tipo_sede = 'torneo'
  OR (tipo_sede = 'provisoria' AND (alta_estado IN ('provisoria','revocada','suspendida')) IS TRUE)
  OR (
   cantidad_canchas IS NOT NULL AND horario_apertura IS NOT NULL AND horario_cierre IS NOT NULL
   AND CASE WHEN alta_estado = 'habilitada' AND tipo_sede = 'reservable'
     THEN (precio_por_reserva >= 0 OR precio_60min >= 0 OR precio_90min >= 0 OR precio_120min >= 0) IS TRUE
     ELSE precio_por_reserva IS NOT NULL END
   AND whatsapp_contacto IS NOT NULL
  )
 );
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sedes_alta_estado_check' AND conrelid='public.sedes'::regclass) THEN
  ALTER TABLE public.sedes ADD CONSTRAINT sedes_alta_estado_check CHECK (alta_estado IS NULL OR alta_estado IN ('provisoria','habilitada','revocada','suspendida'));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sedes_alta_vencimiento_check' AND conrelid='public.sedes'::regclass) THEN
  ALTER TABLE public.sedes ADD CONSTRAINT sedes_alta_vencimiento_check CHECK (alta_estado IS DISTINCT FROM 'provisoria' OR provisoria_hasta IS NOT NULL);
 END IF;
END $$;
-- Private titular/idempotency/motivo table, service_role only.
CREATE TABLE IF NOT EXISTS public.sedes_altas_privadas (
 sede_id bigint PRIMARY KEY REFERENCES public.sedes(id) ON DELETE CASCADE,
 titular_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 titular_nombre text, titular_email text, titular_telefono text,
 idempotency_key text NOT NULL, idempotency_payload_hash text NOT NULL,
 motivo_revocacion text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT sedes_altas_privadas_idempotency_hash_check CHECK (idempotency_payload_hash ~ '^[a-f0-9]{64}$'),
 CONSTRAINT sedes_altas_privadas_idempotency_pair_check CHECK (idempotency_key IS NOT NULL AND idempotency_payload_hash IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS sedes_altas_privadas_idempotency_key_uidx ON public.sedes_altas_privadas (idempotency_key);
CREATE INDEX IF NOT EXISTS sedes_altas_privadas_principal_idx ON public.sedes_altas_privadas (titular_user_id, idempotency_key);
ALTER TABLE public.sedes_altas_privadas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sedes_altas_privadas FROM public;
REVOKE ALL ON TABLE public.sedes_altas_privadas FROM anon, authenticated;
GRANT ALL ON TABLE public.sedes_altas_privadas TO service_role;
-- Private audit table.
CREATE TABLE IF NOT EXISTS public.sedes_altas_auditoria (
 id bigserial PRIMARY KEY,
 sede_id bigint NOT NULL REFERENCES public.sedes(id) ON DELETE CASCADE,
 accion text NOT NULL CHECK (accion IN ('alta_provisoria','approve','revoke')),
 principal_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 estado_anterior text, estado_nuevo text, idempotency_key text, payload_hash text,
 provisoria_hasta timestamptz, motivo text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sedes_altas_auditoria_sede_idx ON public.sedes_altas_auditoria (sede_id, created_at DESC);
ALTER TABLE public.sedes_altas_auditoria ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sedes_altas_auditoria FROM public;
REVOKE ALL ON TABLE public.sedes_altas_auditoria FROM anon, authenticated;
GRANT ALL ON TABLE public.sedes_altas_auditoria TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.sedes_altas_auditoria_id_seq TO service_role;
-- Lifecycle guards: functions new; triggers created only when absent (no DROP).
CREATE OR REPLACE FUNCTION public.pm_guard_sede_alta_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
 IF current_user IN ('postgres','service_role') THEN RETURN NEW; END IF;
 IF TG_OP = 'INSERT' THEN
  IF NEW.alta_estado IS NOT NULL OR NEW.provisoria_hasta IS NOT NULL OR NEW.alta_en IS NOT NULL OR NEW.habilitada_en IS NOT NULL OR NEW.revocada_en IS NOT NULL OR NEW.tipo_sede IS DISTINCT FROM 'reservable' THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ALTA_LIFECYCLE_PRIVILEGED_WRITE_REQUIRED';
  END IF;
 ELSIF ROW(NEW.alta_estado,NEW.provisoria_hasta,NEW.alta_en,NEW.habilitada_en,NEW.revocada_en,NEW.tipo_sede) IS DISTINCT FROM ROW(OLD.alta_estado,OLD.provisoria_hasta,OLD.alta_en,OLD.habilitada_en,OLD.revocada_en,OLD.tipo_sede) THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ALTA_LIFECYCLE_PRIVILEGED_WRITE_REQUIRED';
 END IF;
 IF TG_OP='UPDATE' AND OLD.alta_estado IS NOT NULL THEN
  IF NOT COALESCE((OLD.alta_estado='provisoria' AND OLD.provisoria_hasta > clock_timestamp()) OR (OLD.alta_estado='habilitada' AND OLD.tipo_sede='reservable' AND OLD.licencia_activa IS TRUE),FALSE) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ALTA_LIFECYCLE_CLIENT_UPDATE_UNAVAILABLE';
  END IF;
 END IF;
 RETURN NEW;
END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='pm_sede_alta_lifecycle_guard' AND tgrelid='public.sedes'::regclass) THEN
 CREATE TRIGGER pm_sede_alta_lifecycle_guard BEFORE INSERT OR UPDATE ON public.sedes FOR EACH ROW EXECUTE FUNCTION public.pm_guard_sede_alta_lifecycle();
END IF; END $$;
CREATE OR REPLACE FUNCTION public.pm_guard_reserva_sede_alta()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE venue record; candidate record; matches integer := 0;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF ROW(NEW.sede_id,NEW.sede,NEW.fecha,NEW.hora,NEW.cancha,NEW.duracion_minutos,to_jsonb(NEW)->'hora_inicio',to_jsonb(NEW)->'hora_fin',to_jsonb(NEW)->'cancha_id') IS NOT DISTINCT FROM ROW(OLD.sede_id,OLD.sede,OLD.fecha,OLD.hora,OLD.cancha,OLD.duracion_minutos,to_jsonb(OLD)->'hora_inicio',to_jsonb(OLD)->'hora_fin',to_jsonb(OLD)->'cancha_id') AND NOT (lower(coalesce(OLD.estado,'')) IN ('cancelada','cancelado','cancelled','canceled','reembolsada','reembolsado') AND lower(coalesce(NEW.estado,'')) NOT IN ('cancelada','cancelado','cancelled','canceled','reembolsada','reembolsado')) THEN RETURN NEW; END IF;
 END IF;
 -- Lifecycle validation is scoped ONLY to venues governed by the new alta
 -- metadata. Historical venues (alta_estado IS NULL) and unresolved/ambiguous
 -- legacy identities return immediately: legacy identity/occupancy guards stay
 -- authoritative and are not duplicated here.
 IF NEW.sede_id IS NOT NULL THEN
  SELECT s.id,s.nombre,s.alta_estado,s.provisoria_hasta,s.tipo_sede,s.licencia_activa INTO venue FROM public.sedes s WHERE s.id=NEW.sede_id FOR SHARE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF venue.alta_estado IS NULL THEN RETURN NEW; END IF;
  IF venue.nombre IS DISTINCT FROM NEW.sede THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='RESERVA_SEDE_IDENTITY_INVALID'; END IF;
 ELSE
  FOR candidate IN SELECT s.id,s.nombre,s.alta_estado,s.provisoria_hasta,s.tipo_sede,s.licencia_activa FROM public.sedes s WHERE s.nombre=NEW.sede ORDER BY s.id FOR SHARE LOOP
   matches := matches + 1; venue := candidate;
  END LOOP;
  IF matches <> 1 THEN RETURN NEW; END IF;
  IF venue.alta_estado IS NULL THEN RETURN NEW; END IF;
 END IF;
 IF venue.alta_estado='provisoria' AND venue.provisoria_hasta > clock_timestamp() THEN RETURN NEW; END IF;
 IF venue.alta_estado='habilitada' AND venue.tipo_sede='reservable' AND venue.licencia_activa IS TRUE THEN RETURN NEW; END IF;
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='RESERVA_SEDE_ALTA_UNAVAILABLE';
END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='pm_reserva_sede_alta_guard' AND tgrelid='public.reservas'::regclass) THEN
 CREATE TRIGGER pm_reserva_sede_alta_guard BEFORE INSERT OR UPDATE ON public.reservas FOR EACH ROW EXECUTE FUNCTION public.pm_guard_reserva_sede_alta();
END IF; END $$;
REVOKE ALL ON FUNCTION public.pm_guard_sede_alta_lifecycle() FROM public;
REVOKE ALL ON FUNCTION public.pm_guard_reserva_sede_alta() FROM public;
COMMIT;
