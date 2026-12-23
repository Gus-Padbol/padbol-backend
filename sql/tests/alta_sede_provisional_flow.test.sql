-- ROOT-run real PostgreSQL check for the alta-sede CHECK expansion.
-- Run after 20261222000040_alta_sede_additive.sql on the production-shape fixture.
-- It is rolled back; no row/constraint/data mutation survives.
BEGIN;
DO $$
DECLARE
  v_id bigint;
  hist_before integer;
  hist_after integer;
  changed integer;
  provisional_type text;
  revoked_visible integer;
BEGIN
  -- Seven synthetic legacy rows (same shape as the production historical set)
  -- plus any real fixture historical rows; all must remain byte-identical.
  FOR i IN 1..7 LOOP
    INSERT INTO public.sedes(nombre,pais,ciudad,tipo_sede,estado,licencia_activa)
      VALUES ('ALTA-SEDE-HISTORICAL-'||i,'AR','La Plata','torneo','activo',true);
  END LOOP;
  CREATE TEMP TABLE alta_sede_hist_before ON COMMIT DROP AS
    SELECT id, to_jsonb(s) AS row_json FROM public.sedes s WHERE s.alta_estado IS NULL;
  SELECT count(*) INTO hist_before FROM alta_sede_hist_before;
  IF hist_before < 7 THEN RAISE EXCEPTION 'ALTA_HISTORICAL_FIXTURE_TOO_SMALL'; END IF;

  INSERT INTO public.sedes (
    nombre,pais,ciudad,telefono,email_contacto,tipo_sede,estado,licencia_activa,
    alta_estado,provisoria_hasta,alta_en
  ) VALUES (
    'ALTA-SEDE-PROVISIONAL-TEST','AR','La Plata','+54 2210000000','alta-test@example.invalid',
    'provisoria','activo',false,'provisoria',now()+interval '7 days',now()
  ) RETURNING id INTO v_id;

  SELECT tipo_sede INTO provisional_type FROM public.sedes WHERE id=v_id;
  IF provisional_type IS DISTINCT FROM 'provisoria' THEN
    RAISE EXCEPTION 'ALTA_PROVISIONAL_TYPE_NOT_PRESERVED';
  END IF;

  IF to_regclass('public.sedes_mi_sede_settings') IS NOT NULL THEN
    INSERT INTO public.sedes_mi_sede_settings(sede_id,revision,settings,updated_by)
      VALUES (v_id,1,'{}'::jsonb,'00000000-0000-0000-0000-000000000001'::uuid);
  END IF;

  -- Historical venues with lifecycle NULL keep their legacy reservation path.
  INSERT INTO public.reservas(sede,sede_id,fecha,hora,cancha,nombre,email,telefono,whatsapp,nivel,precio,estado,duracion_minutos)
    SELECT 'ALTA-SEDE-HISTORICAL-1',s.id,'2030-01-01','12:00',1,'Test','t@example.invalid','1','1','',0,'confirmada',90
      FROM public.sedes s WHERE s.nombre='ALTA-SEDE-HISTORICAL-1';

  -- A governed provisional venue is reservable while vigente.
  INSERT INTO public.reservas(sede,sede_id,fecha,hora,cancha,nombre,email,telefono,whatsapp,nivel,precio,estado,duracion_minutos)
    SELECT 'ALTA-SEDE-PROVISIONAL-TEST',s.id,'2030-01-01','12:00',1,'Test','t@example.invalid','1','1','',0,'confirmada',90
      FROM public.sedes s WHERE s.id=v_id;

  SELECT count(*) INTO hist_after FROM public.sedes s WHERE s.alta_estado IS NULL;
  IF hist_before<>hist_after THEN RAISE EXCEPTION 'ALTA_HISTORICAL_COUNT_CHANGED'; END IF;
  SELECT count(*) INTO changed FROM alta_sede_hist_before b JOIN public.sedes s USING(id)
    WHERE to_jsonb(s) IS DISTINCT FROM b.row_json;
  IF changed<>0 THEN RAISE EXCEPTION 'ALTA_HISTORICAL_ROW_CHANGED'; END IF;

  BEGIN
    INSERT INTO public.sedes(nombre,pais,ciudad,tipo_sede,estado,licencia_activa,alta_estado,provisoria_hasta)
      VALUES ('ALTA-SEDE-BAD-TYPE','AR','La Plata','invalida','activo',false,'provisoria',now()+interval '1 day');
    RAISE EXCEPTION 'ALTA_INVALID_TYPE_ACCEPTED';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO public.sedes(nombre,pais,ciudad,tipo_sede,estado,licencia_activa)
      VALUES ('ALTA-SEDE-INCOMPLETE-RESERVABLE','AR','La Plata','reservable','activo',true);
    RAISE EXCEPTION 'ALTA_INCOMPLETE_RESERVABLE_ACCEPTED';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Revoked/expired lifecycle rows remain stored but unavailable to operations.
  UPDATE public.sedes SET alta_estado='revocada',provisoria_hasta=now()-interval '1 day' WHERE id=v_id;
  SELECT count(*) INTO revoked_visible FROM public.sedes
    WHERE id=v_id AND alta_estado='provisoria' AND provisoria_hasta>clock_timestamp();
  IF revoked_visible<>0 THEN RAISE EXCEPTION 'ALTA_REVOKED_VISIBLE'; END IF;
  BEGIN
    INSERT INTO public.reservas(sede,sede_id,fecha,hora,cancha,nombre,email,telefono,whatsapp,nivel,precio,estado,duracion_minutos)
      SELECT 'ALTA-SEDE-PROVISIONAL-TEST',s.id,'2030-01-01','12:00',1,'Test','t@example.invalid','1','1','',0,'confirmada',90
        FROM public.sedes s WHERE s.id=v_id;
    RAISE EXCEPTION 'ALTA_REVOKED_RESERVATION_ACCEPTED';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
ROLLBACK;
