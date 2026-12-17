-- QA697 proposed migration — DO NOT apply to remote QA/PRD from the candidate.
-- ROOT validates this migration in QA. It adds cancellation fields to the
-- existing tournament team row and narrows writes to the single service writer
-- via a transaction-local guard. It does not delete rows, reassign the creator
-- or broaden anon/authenticated privileges. RLS policies are restrictive only.
BEGIN;

ALTER TABLE public.equipos
  ADD COLUMN IF NOT EXISTS cancelado_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelado_por uuid,
  ADD COLUMN IF NOT EXISTS cancelacion_motivo text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.equipos'::regclass
       AND conname = 'qa697_equipos_cancelacion_consistente'
  ) THEN
    ALTER TABLE public.equipos
      ADD CONSTRAINT qa697_equipos_cancelacion_consistente CHECK (
        (cancelado_at IS NULL AND cancelado_por IS NULL AND cancelacion_motivo IS NULL)
        OR (
          cancelado_at IS NOT NULL
          AND cancelado_por IS NOT NULL
          AND cancelacion_motivo IS NOT NULL
          AND char_length(btrim(cancelacion_motivo)) BETWEEN 3 AND 500
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS qa697_equipos_cancelado_activo_idx
  ON public.equipos (torneo_id)
  WHERE cancelado_at IS NULL;

CREATE OR REPLACE FUNCTION public.qa697_guard_equipo_cancelacion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.cancelado_at IS NOT NULL
     AND (
       NEW.cancelado_at IS DISTINCT FROM OLD.cancelado_at
       OR NEW.cancelado_por IS DISTINCT FROM OLD.cancelado_por
       OR NEW.cancelacion_motivo IS DISTINCT FROM OLD.cancelacion_motivo
     ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'TEAM_CANCELLATION_IMMUTABLE';
  END IF;

  IF current_setting('app.qa697_team_cancel_writer', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.cancelado_at IS NOT NULL OR NEW.cancelado_por IS NOT NULL OR NEW.cancelacion_motivo IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'TEAM_CANCEL_WRITER_REQUIRED';
    END IF;
  ELSIF (
    NEW.cancelado_at IS DISTINCT FROM OLD.cancelado_at
    OR NEW.cancelado_por IS DISTINCT FROM OLD.cancelado_por
    OR NEW.cancelacion_motivo IS DISTINCT FROM OLD.cancelacion_motivo
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'TEAM_CANCEL_WRITER_REQUIRED';
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.qa697_guard_equipo_cancelacion() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS qa697_equipos_cancelacion_writer_guard ON public.equipos;
CREATE TRIGGER qa697_equipos_cancelacion_writer_guard
  BEFORE INSERT OR UPDATE ON public.equipos
  FOR EACH ROW EXECUTE FUNCTION public.qa697_guard_equipo_cancelacion();

-- Restrictive policies only: no new grants and no widening. If the table has
-- RLS enabled these also hide cancelled rows from direct anon/authenticated
-- reads and block direct client writes to the cancellation fields; the own
-- historical readback is served by the authenticated API/service and the team
-- row remains intact for service/history readers.
DROP POLICY IF EXISTS qa697_equipos_cancelacion_select_guard ON public.equipos;
CREATE POLICY qa697_equipos_cancelacion_select_guard
  ON public.equipos AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (cancelado_at IS NULL);

DROP POLICY IF EXISTS qa697_equipos_cancelacion_insert_guard ON public.equipos;
CREATE POLICY qa697_equipos_cancelacion_insert_guard
  ON public.equipos AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (cancelado_at IS NULL AND cancelado_por IS NULL AND cancelacion_motivo IS NULL);

DROP POLICY IF EXISTS qa697_equipos_cancelacion_update_guard ON public.equipos;
CREATE POLICY qa697_equipos_cancelacion_update_guard
  ON public.equipos AS RESTRICTIVE FOR UPDATE TO anon, authenticated
  USING (cancelado_at IS NULL)
  WITH CHECK (cancelado_at IS NULL AND cancelado_por IS NULL AND cancelacion_motivo IS NULL);


-- Backfill: previously cancelled teams released membership at cancellation time
-- in the correction writer. This idempotent update also handles rows created by
-- the first QA candidate before this correction migration.
UPDATE public.torneo_participantes p
   SET linked_user_id = NULL,
       estado_vinculacion = 'sin_cuenta'
 WHERE p.linked_user_id IS NOT NULL
   AND EXISTS (
     SELECT 1
       FROM public.torneo_participante_equipos pe
       JOIN public.equipos eq
         ON eq.id = pe.equipo_id AND eq.torneo_id = pe.torneo_id
      WHERE pe.torneo_id = p.torneo_id
        AND pe.participante_id = p.id
        AND eq.cancelado_at IS NOT NULL
   );

UPDATE public.torneo_participante_equipos pe
   SET cuenta_user_id = NULL
 WHERE pe.cuenta_user_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM public.equipos eq
      WHERE eq.id = pe.equipo_id
        AND eq.torneo_id = pe.torneo_id
        AND eq.cancelado_at IS NOT NULL
   );

-- Patch the currently deployed RPC body in place. We deliberately do not embed
-- or replace a full function copy: the remote definition is validated and only
-- the exact active-reader/claim checks below are changed.
DO $qa697_rpc_patch$
DECLARE
  sig regprocedure;
  def text;
  old text;
  new text;
BEGIN
  sig := to_regprocedure('public.gestionar_participantes_torneo(bigint,uuid,text,jsonb)');
  IF sig IS NULL THEN RAISE EXCEPTION 'QA697_RPC_MISSING'; END IF;
  SELECT pg_get_functiondef(sig) INTO def;

  old := $old$SELECT coalesce(jsonb_agg(to_jsonb(eq) ORDER BY eq.id),'[]'::jsonb) INTO teams FROM public.equipos eq WHERE eq.torneo_id=t.id AND
   (manage$old$;
  new := $new$SELECT coalesce(jsonb_agg(to_jsonb(eq) ORDER BY eq.id),'[]'::jsonb) INTO teams FROM public.equipos eq WHERE eq.torneo_id=t.id AND eq.cancelado_at IS NULL AND
   (manage$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:listar_teams'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$'inscrito',EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe WHERE pe.torneo_id=t.id AND pe.participante_id=x.id),$old$;
  new := $new$'inscrito',EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe JOIN public.equipos eq ON eq.id=pe.equipo_id AND eq.torneo_id=pe.torneo_id WHERE pe.torneo_id=t.id AND pe.participante_id=x.id AND eq.cancelado_at IS NULL),$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:inscrito'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$AND NOT EXISTS(SELECT 1 FROM public.torneo_participantes self WHERE self.torneo_id=t.id AND self.linked_user_id=p_actor_id) AND NOT EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text)) ORDER BY x.created_at,x.id)$old$;
  new := $new$AND NOT EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=x.id AND eq_cancel.cancelado_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM public.torneo_participantes self WHERE self.torneo_id=t.id AND self.linked_user_id=p_actor_id) AND NOT EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND old.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text)) ORDER BY x.created_at,x.id)$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:can_claim'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$    SELECT * INTO p FROM public.torneo_participantes WHERE id=participant AND torneo_id=t.id;
    IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND p.linked_user_id IS DISTINCT FROM p_actor_id) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant scope denied';END IF;$old$;
  new := $new$    SELECT * INTO p FROM public.torneo_participantes WHERE id=participant AND torneo_id=t.id;
    IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND p.linked_user_id IS DISTINCT FROM p_actor_id) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant scope denied';END IF;
    IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=p.id AND eq_cancel.cancelado_at IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Participant belongs to cancelled team';END IF;$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:inscribir_scope'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$  IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos WHERE torneo_id=t.id AND participante_id=ANY(selected)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Participant already enrolled';END IF;$old$;
  new := $new$  IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe JOIN public.equipos eq ON eq.id=pe.equipo_id AND eq.torneo_id=pe.torneo_id WHERE pe.torneo_id=t.id AND pe.participante_id=ANY(selected) AND eq.cancelado_at IS NULL) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Participant already enrolled';END IF;$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:inscribir_active_relation'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$IF EXISTS(SELECT 1 FROM public.equipos eq CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(eq.jugadores)='array' THEN eq.jugadores ELSE '[]'::jsonb END) j
   WHERE eq.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id')) IN(SELECT linked_user_id::text FROM public.torneo_participantes WHERE id=ANY(selected) AND linked_user_id IS NOT NULL)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already enrolled';END IF;$old$;
  new := $new$IF EXISTS(SELECT 1 FROM public.equipos eq CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(eq.jugadores)='array' THEN eq.jugadores ELSE '[]'::jsonb END) j
   WHERE eq.torneo_id=t.id AND eq.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id')) IN(SELECT linked_user_id::text FROM public.torneo_participantes WHERE id=ANY(selected) AND linked_user_id IS NOT NULL)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already enrolled';END IF;$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:inscribir_legacy'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$  SELECT * INTO p FROM public.torneo_participantes WHERE id=(p_payload->>'participante_id')::uuid AND torneo_id=t.id FOR UPDATE;
  IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND NOT EXISTS(SELECT 1 FROM public.torneo_participante_equipos own WHERE own.participante_id=p.id AND own.torneo_id=t.id)) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant claim scope denied';END IF;$old$;
  new := $new$  SELECT * INTO p FROM public.torneo_participantes WHERE id=(p_payload->>'participante_id')::uuid AND torneo_id=t.id FOR UPDATE;
  IF NOT FOUND OR (NOT manage AND p.creado_por<>p_actor_id AND NOT EXISTS(SELECT 1 FROM public.torneo_participante_equipos own WHERE own.participante_id=p.id AND own.torneo_id=t.id)) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Participant claim scope denied';END IF;
  IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=p.id AND eq_cancel.cancelado_at IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Participant belongs to cancelled team';END IF;$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:solicitar_scope'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$old$;
  new := $new$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND old.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id'))=p_actor_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:solicitar_legacy'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$   IF p.tipo_identidad<>'generico' OR p.linked_user_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Identity already linked';END IF;$old$;
  new := $new$   IF EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe_cancel JOIN public.equipos eq_cancel ON eq_cancel.id=pe_cancel.equipo_id AND eq_cancel.torneo_id=pe_cancel.torneo_id WHERE pe_cancel.torneo_id=t.id AND pe_cancel.participante_id=p.id AND eq_cancel.cancelado_at IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Participant belongs to cancelled team';END IF;
   IF p.tipo_identidad<>'generico' OR p.linked_user_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Identity already linked';END IF;$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:resolver_identity'; END IF;
    def := replace(def, old, new);
  END IF;

  old := $old$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND lower(coalesce(j->>'user_id',j->>'id'))=v.user_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$old$;
  new := $new$IF EXISTS(SELECT 1 FROM public.equipos old CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(old.jugadores)='array' THEN old.jugadores ELSE '[]'::jsonb END) j WHERE old.torneo_id=t.id AND old.cancelado_at IS NULL AND lower(coalesce(j->>'user_id',j->>'id'))=v.user_id::text) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Account already belongs to a legacy roster';END IF;$new$;
  IF position(new IN def) = 0 THEN
    IF position(old IN def) = 0 THEN RAISE EXCEPTION 'QA697_RPC_BODY_CHANGED:resolver_legacy'; END IF;
    def := replace(def, old, new);
  END IF;


  IF position('Participant belongs to cancelled team' IN def) = 0
     OR position('eq.cancelado_at IS NULL' IN def) = 0
     OR position('old.cancelado_at IS NULL' IN def) = 0 THEN
    RAISE EXCEPTION 'QA697_RPC_PATCH_UNVERIFIED';
  END IF;
  EXECUTE def;
END $qa697_rpc_patch$;
COMMIT;
