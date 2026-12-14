BEGIN;
ALTER TABLE public.reservas ADD COLUMN IF NOT EXISTS cancellation_policy_snapshot jsonb;
CREATE OR REPLACE FUNCTION public.reserva_capture_cancellation_policy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE sid bigint; matched bigint[]; saved_revision integer; policy jsonb;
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
  IF array_length(matched,1)=1 THEN sid:=matched[1];END IF;
 END IF;
 IF sid IS NOT NULL THEN
  -- Same lock order as settings saves: venue, then settings. A booking keeps
  -- the conditions in force at its insertion, even if a later revision changes.
  PERFORM id FROM public.sedes WHERE id=sid FOR SHARE;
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
