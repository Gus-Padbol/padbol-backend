BEGIN;
DO $dependency$ BEGIN
 IF to_regclass('public.sedes_mi_sede_settings') IS NULL OR to_regclass('public.reservas') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.reservas') AND attname='cancellation_policy_snapshot' AND NOT attisdropped) THEN
  RAISE EXCEPTION USING ERRCODE='42P01',MESSAGE='Apply Mi Sede settings and reservation snapshot migrations first';
 END IF;
END $dependency$;
CREATE OR REPLACE FUNCTION public.reserva_capture_cancellation_policy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET row_security=off AS $$
DECLARE sid bigint; matched bigint[]; saved_revision integer; policy jsonb; canonical_name text;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.cancellation_policy_snapshot IS DISTINCT FROM OLD.cancellation_policy_snapshot THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reservation cancellation conditions are immutable';
  END IF;
  RETURN NEW;
 END IF;
 sid:=NEW.sede_id;
 IF sid IS NULL AND NEW.sede IS NOT NULL THEN
  SELECT array_agg(id) INTO matched FROM public.sedes WHERE nombre=NEW.sede;
  IF coalesce(array_length(matched,1),0)<>1 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reservation venue is missing or ambiguous';
  END IF;
  sid:=matched[1];
 END IF;
 IF sid IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reservation venue is required';END IF;
 IF sid IS NOT NULL THEN
  -- Same lock order as settings saves: venue, then settings. A booking keeps
  -- the conditions in force at its insertion, even if a later revision changes.
  SELECT nombre INTO canonical_name FROM public.sedes WHERE id=sid FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reservation venue is unavailable';END IF;
  NEW.sede:=canonical_name;
  SELECT revision,settings->'cancelacion' INTO saved_revision,policy FROM public.sedes_mi_sede_settings WHERE sede_id=sid FOR SHARE;
 END IF;
 IF policy IS NOT NULL AND policy<>'null'::jsonb THEN
  IF jsonb_typeof(policy)<>'object' OR jsonb_typeof(policy->'activo') IS DISTINCT FROM 'boolean'
   OR jsonb_typeof(policy->'horas') IS DISTINCT FROM 'number' OR (policy->>'horas')::numeric<0
   OR (policy->>'horas')::numeric>168 OR trunc((policy->>'horas')::numeric)<>(policy->>'horas')::numeric THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Saved cancellation conditions are unavailable';
  END IF;
 END IF;
 NEW.cancellation_policy_snapshot:=jsonb_build_object('version',1,'settings_revision',coalesce(saved_revision,0),'cancelacion',policy);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reserva_capture_cancellation_policy() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS reserva_capture_cancellation_policy ON public.reservas;
CREATE TRIGGER reserva_capture_cancellation_policy BEFORE INSERT OR UPDATE OF cancellation_policy_snapshot ON public.reservas FOR EACH ROW EXECUTE FUNCTION public.reserva_capture_cancellation_policy();
NOTIFY pgrst,'reload schema';
COMMIT;
