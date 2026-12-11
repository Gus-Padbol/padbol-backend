-- QA REVIEW CANDIDATE ONLY; never applies itself at import/runtime.
-- COURTS ONLY. Tournament finalization/Nations/ledger paths untouched.
-- Lifecycle restriction only. Does not grant roles or repair legacy broad RLS.
-- AFTER triggers validate the final row after existing BEFORE writers.
-- No role (including service_role/postgres) bypasses this decision.
BEGIN;
-- Parent DELETE naturally owns its row lock; check the final row after waits.
CREATE OR REPLACE FUNCTION public.pm_guard_sede_alta_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.alta_estado IS NULL
   OR (OLD.alta_estado='provisoria' AND OLD.provisoria_hasta>clock_timestamp())
   OR (OLD.alta_estado='habilitada' AND OLD.tipo_sede='reservable' AND OLD.licencia_activa IS TRUE) THEN RETURN OLD; END IF;
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='VENUE_OWNED_ALTA_UNAVAILABLE';
END $$;
REVOKE ALL ON FUNCTION public.pm_guard_sede_alta_delete() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS pm_sede_alta_delete_guard ON public.sedes;
CREATE TRIGGER pm_sede_alta_delete_guard BEFORE DELETE ON public.sedes
 FOR EACH ROW EXECUTE FUNCTION public.pm_guard_sede_alta_delete();
CREATE OR REPLACE FUNCTION public.pm_guard_cancha_sede_alta_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE old_id bigint; new_id bigint; venue record; cleanup boolean := false;
BEGIN
 IF TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME <> 'canchas' THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='VENUE_OWNED_GUARD_TARGET_INVALID';
 END IF;
 IF TG_OP <> 'INSERT' THEN old_id := OLD.sede_id; END IF;
 IF TG_OP <> 'DELETE' THEN new_id := NEW.sede_id; END IF;
 -- Cleanup cannot change identity, venue, agenda, contents or any other field.
 -- updated_at is metadata. Only exact court inactivation is cleanup;
 -- all tournament state/ledger/date decisions remain outside this proposal.
 IF TG_OP='UPDATE' AND old_id IS NOT DISTINCT FROM new_id
    AND (to_jsonb(NEW)-'estado'-'updated_at') = (to_jsonb(OLD)-'estado'-'updated_at') THEN
  cleanup := NEW.estado='inactiva' AND OLD.estado IS DISTINCT FROM NEW.estado;
 END IF;
 -- Lock both authoritative venue rows in deterministic order. The privileged
 -- function prevents caller RLS from hiding an unavailable venue. It performs
 -- no business mutation and never derives authority from JWT/user metadata.
 FOR venue IN SELECT s.id,s.alta_estado,s.provisoria_hasta,s.tipo_sede,s.licencia_activa
   FROM public.sedes s WHERE s.id IN (old_id,new_id) ORDER BY s.id FOR SHARE LOOP
  IF venue.alta_estado IS NULL THEN CONTINUE; END IF;
  IF venue.alta_estado='provisoria' AND venue.provisoria_hasta>clock_timestamp() THEN CONTINUE; END IF;
  IF venue.alta_estado='habilitada' AND venue.tipo_sede='reservable' AND venue.licencia_activa IS TRUE THEN CONTINUE; END IF;
  IF cleanup THEN CONTINUE; END IF;
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='VENUE_OWNED_ALTA_UNAVAILABLE';
 END LOOP;
 -- NULL associations retain legacy multisede behavior. Non-NULL missing rows
 -- fail closed, including cascaded deletion of an unavailable venue.
 IF EXISTS(SELECT 1 FROM unnest(ARRAY[old_id,new_id]) AS wanted(id)
   WHERE wanted.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.sedes s WHERE s.id=wanted.id)) THEN
  -- A missing parent on DELETE is permitted ONLY through the existing,
  -- validated immediate cascade FK plus enabled checked parent guard. A direct
  -- child DELETE cannot have a missing parent under this enforced FK. No
  -- user session flags, trigger depth, JWT or GUC can attest this exception.
  IF TG_OP='DELETE' AND EXISTS(
    SELECT 1 FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_attribute child ON child.attrelid=c.conrelid AND child.attname='sede_id'
    JOIN pg_catalog.pg_attribute parent ON parent.attrelid=c.confrelid AND parent.attname='id'
    WHERE c.contype='f' AND c.conrelid=TG_RELID AND c.confrelid='public.sedes'::regclass
      AND c.convalidated AND NOT c.condeferrable AND c.confdeltype='c'
      AND c.conkey=ARRAY[child.attnum] AND c.confkey=ARRAY[parent.attnum]
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger ft WHERE ft.tgconstraint=c.oid AND ft.tgenabled NOT IN ('O','A'))
  ) AND EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid='public.sedes'::regclass AND t.tgname='pm_sede_alta_delete_guard'
      AND t.tgenabled IN ('O','A') AND t.tgfoid='public.pm_guard_sede_alta_delete()'::regprocedure
      AND t.tgtype=11 AND NOT t.tgisinternal) THEN RETURN NULL; END IF;
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='VENUE_OWNED_SEDE_MISSING';
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.pm_guard_cancha_sede_alta_lifecycle() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS pm_cancha_sede_alta_guard ON public.canchas;
CREATE TRIGGER pm_cancha_sede_alta_guard AFTER INSERT OR UPDATE OR DELETE ON public.canchas
 FOR EACH ROW EXECUTE FUNCTION public.pm_guard_cancha_sede_alta_lifecycle();
COMMIT;
