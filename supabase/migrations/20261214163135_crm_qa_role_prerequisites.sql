-- QA prerequisites only. Exact original policy, no seed or role assignment.
-- Source: sql/20261024000000_crm_commercial_team_workspace.sql:184-208,259-264
-- Final identity scope: sql/migrations/20261025190000_commercial_identity_function_scope.sql
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('public.crm_commercial_team_role(uuid,boolean)') IS NOT NULL OR to_regprocedure('public.crm_commercial_team_manage(uuid,boolean)') IS NOT NULL OR to_regclass('public.crm_commercial_advisors') IS NOT NULL THEN
 RAISE EXCEPTION 'CRM role prerequisite precheck changed; stop and review existing definitions';
 END IF;
END $$;
create table if not exists public.crm_commercial_advisors (
 user_id uuid primary key references auth.users(id),
 email text not null unique,
 active boolean not null default true,
 created_at timestamptz not null default now(),
 check (email = lower(btrim(email)))
);
ALTER TABLE public.crm_commercial_advisors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_commercial_advisors FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.crm_commercial_advisors TO service_role;
create or replace function public.crm_commercial_team_manage(p_actor uuid,p_superadmin boolean) returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(p_superadmin,false) or exists(select 1 from auth.users where id=p_actor
  and id='7225442b-defd-42c1-a5a2-b9c1c339fa69'::uuid and lower(email)='sm@padbol.com' and email_confirmed_at is not null)
$$;
create or replace function public.crm_commercial_team_role(p_actor uuid,p_superadmin boolean) returns text language sql stable set search_path=pg_catalog,public as $$
 select case when p_actor is null then 'none' when public.crm_commercial_team_manage(p_actor,p_superadmin) then 'manager'
 when exists(select 1 from public.crm_commercial_advisors a join auth.users u on u.id=a.user_id where a.user_id=p_actor and a.active and u.email_confirmed_at is not null and lower(u.email)=a.email) then 'advisor' else 'none' end
$$;
ALTER FUNCTION public.crm_commercial_team_manage(uuid,boolean) OWNER TO postgres;
ALTER FUNCTION public.crm_commercial_team_manage(uuid,boolean) SECURITY DEFINER;
ALTER FUNCTION public.crm_commercial_team_manage(uuid,boolean) SET search_path = pg_catalog, public;
REVOKE ALL ON FUNCTION public.crm_commercial_team_manage(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_commercial_team_manage(uuid,boolean) TO service_role;
ALTER FUNCTION public.crm_commercial_team_role(uuid,boolean) OWNER TO postgres;
ALTER FUNCTION public.crm_commercial_team_role(uuid,boolean) SECURITY DEFINER;
ALTER FUNCTION public.crm_commercial_team_role(uuid,boolean) SET search_path = pg_catalog, public;
REVOKE ALL ON FUNCTION public.crm_commercial_team_role(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_commercial_team_role(uuid,boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
