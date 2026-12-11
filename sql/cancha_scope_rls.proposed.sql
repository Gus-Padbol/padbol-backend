-- PROPOSAL ONLY. QA vxikhdulhuvghfqeutnp. Not applied or locally fixture-validated.
-- Aligns court writes with requireSedeAdminForId, not the broader venue-profile helper.
-- Keep Public read and Authenticated write unchanged. No grants or functions created.
-- Existing own-role SELECT on user_roles is required.
-- Exactly one stored UUID-linked role: HTTP maybeSingle fails closed on duplicates.
-- Role normalization matches HTTP trim/lowercase; SQL role helpers do not normalize. No JWT user_metadata authority.
-- NULL venue association: super_admin only. Old and new venues checked on UPDATE.
-- service_role/owner bypass RLS as before: trusted HTTP scope + lifecycle triggers remain necessary.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
CREATE POLICY pm_canchas_scope_insert ON public.canchas AS RESTRICTIVE
 FOR INSERT TO authenticated WITH CHECK (((SELECT count(*) FROM public.user_roles one_role
   WHERE one_role.user_id=(SELECT auth.uid()))=1
 AND EXISTS (SELECT 1 FROM public.user_roles ur
   WHERE ur.user_id=(SELECT auth.uid())
     AND (lower(btrim(ur.role))='super_admin'
       OR (lower(btrim(ur.role))='admin_club' AND ur.sede_id>0
         AND ur.sede_id=canchas.sede_id)))));
CREATE POLICY pm_canchas_scope_update ON public.canchas AS RESTRICTIVE
 FOR UPDATE TO authenticated USING (((SELECT count(*) FROM public.user_roles one_role
   WHERE one_role.user_id=(SELECT auth.uid()))=1
 AND EXISTS (SELECT 1 FROM public.user_roles ur
   WHERE ur.user_id=(SELECT auth.uid())
     AND (lower(btrim(ur.role))='super_admin'
       OR (lower(btrim(ur.role))='admin_club' AND ur.sede_id>0
         AND ur.sede_id=canchas.sede_id))))) WITH CHECK (((SELECT count(*) FROM public.user_roles one_role
   WHERE one_role.user_id=(SELECT auth.uid()))=1
 AND EXISTS (SELECT 1 FROM public.user_roles ur
   WHERE ur.user_id=(SELECT auth.uid())
     AND (lower(btrim(ur.role))='super_admin'
       OR (lower(btrim(ur.role))='admin_club' AND ur.sede_id>0
         AND ur.sede_id=canchas.sede_id)))));
CREATE POLICY pm_canchas_scope_delete ON public.canchas AS RESTRICTIVE
 FOR DELETE TO authenticated USING (((SELECT count(*) FROM public.user_roles one_role
   WHERE one_role.user_id=(SELECT auth.uid()))=1
 AND EXISTS (SELECT 1 FROM public.user_roles ur
   WHERE ur.user_id=(SELECT auth.uid())
     AND (lower(btrim(ur.role))='super_admin'
       OR (lower(btrim(ur.role))='admin_club' AND ur.sede_id>0
         AND ur.sede_id=canchas.sede_id)))));
COMMIT;
