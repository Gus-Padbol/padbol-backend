-- QA705 roster guard baseline copied read-only from canonical 4cebaa92.
-- Function body: sql/migrations/20261016140000_tournament_generic_participants.sql:50-68.
CREATE OR REPLACE FUNCTION public.guard_tournament_participant_roster()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $guard$
DECLARE identities text[]; identity_count integer;
BEGIN
 IF NEW.torneo_id IS NULL THEN RETURN NEW;END IF;
 PERFORM 1 FROM public.torneos WHERE id=NEW.torneo_id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM public.torneo_participantes WHERE torneo_id=NEW.torneo_id) THEN RETURN NEW;END IF;
 SELECT array_agg(key),count(*) INTO identities,identity_count FROM (
  SELECT CASE WHEN coalesce(j->>'user_id',j->>'id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN 'user:'||lower(coalesce(j->>'user_id',j->>'id')) ELSE 'participant:'||(j->>'participante_id') END AS key
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.jugadores)='array' THEN NEW.jugadores ELSE '[]'::jsonb END) j
 ) x WHERE key IS NOT NULL;
 IF identity_count<>(SELECT count(DISTINCT key) FROM unnest(identities) key) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Duplicate roster identity';END IF;
 IF EXISTS(SELECT 1 FROM public.equipos eq CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(eq.jugadores)='array' THEN eq.jugadores ELSE '[]'::jsonb END) j
  WHERE eq.torneo_id=NEW.torneo_id AND eq.id IS DISTINCT FROM NEW.id AND
   (CASE WHEN coalesce(j->>'user_id',j->>'id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN 'user:'||lower(coalesce(j->>'user_id',j->>'id')) ELSE 'participant:'||(j->>'participante_id') END)=ANY(identities))
 THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Participant belongs to another team';END IF;
 IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe WHERE pe.torneo_id=NEW.torneo_id AND pe.equipo_id IS DISTINCT FROM NEW.id AND ('user:'||pe.cuenta_user_id::text)=ANY(identities)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Linked account belongs to another registered team';END IF;
 RETURN NEW;
END $guard$;
DROP TRIGGER IF EXISTS guard_tournament_participant_roster ON public.equipos;
CREATE TRIGGER guard_tournament_participant_roster
  BEFORE INSERT OR UPDATE OF jugadores, torneo_id ON public.equipos
  FOR EACH ROW EXECUTE FUNCTION public.guard_tournament_participant_roster();
