-- CRM792 candidate: self-deactivation prohibition + transactional advisor disable/reassignment.
-- Review and apply after the existing commercial team/form migrations. Do not run from tests.
begin;

create or replace function public.crm_commercial_advisor_disable(p_actor uuid,p_superadmin boolean,p_advisor uuid) returns void
language plpgsql set search_path=pg_catalog,public as $$
begin
 if p_actor is null or not public.crm_commercial_team_manage(p_actor,p_superadmin) then raise exception 'not authorized'; end if;
 if p_advisor is null then raise exception 'advisor unavailable'; end if;
 if p_advisor = p_actor then raise exception 'self deactivation forbidden'; end if;
 perform 1 from public.crm_commercial_advisors where user_id=p_advisor for update;
 if not found then raise exception 'advisor unavailable'; end if;
 if exists(select 1 from public.crm_commercial_cases where assigned_user_id=p_advisor and status in ('open','suspended'))
 or exists(select 1 from public.crm_commercial_form_cases f join public.crm_conversations c on c.id=f.conversation_id
 where f.assigned_user_id=p_advisor and c.estado<>'cerrado' and public.crm_commercial_form_is_allowed(c.id)) then raise exception 'advisor has active cases'; end if;
 update public.crm_commercial_advisors set active=false where user_id=p_advisor;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id) values(p_actor,'advisor_disabled',p_advisor);
end $$;

create or replace function public.crm_commercial_advisor_disable_reassign(p_actor uuid,p_superadmin boolean,p_advisor uuid,p_reassign_to uuid default null) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare
 v_advisor public.crm_commercial_advisors%rowtype;
 v_manager constant uuid:='7225442b-defd-42c1-a5a2-b9c1c339fa69';
 v_case record;
 v_form record;
 v_count integer:=0;
 v_reassigned jsonb:='[]'::jsonb;
begin
 if p_actor is null or not public.crm_commercial_team_manage(p_actor,p_superadmin) then raise exception 'not authorized'; end if;
 if p_advisor is null then raise exception 'advisor unavailable'; end if;
 if p_advisor = p_actor then raise exception 'self deactivation forbidden'; end if;
 select * into v_advisor from public.crm_commercial_advisors where user_id=p_advisor for update;
 if not found then raise exception 'advisor unavailable'; end if;
 if p_reassign_to is not null then
  if p_reassign_to = p_advisor then raise exception 'reassignment invalid'; end if;
  if p_reassign_to is distinct from v_manager then
   perform 1 from public.crm_commercial_advisors where user_id=p_reassign_to and active for update;
   if not found then raise exception 'advisor unavailable'; end if;
  end if;
 end if;
 for v_case in select id,conversation_id from public.crm_commercial_cases where assigned_user_id=p_advisor and status in ('open','suspended') for update loop
  if exists(select 1 from public.crm_commercial_case_send_attempts where case_id=v_case.id and status in ('reserved','dispatching','uncertain')) then raise exception 'pending send'; end if;
  v_count:=v_count+1;
  v_reassigned:=v_reassigned||jsonb_build_array(jsonb_build_object('id',v_case.id,'channel','whatsapp'));
 end loop;
 for v_form in select f.conversation_id from public.crm_commercial_form_cases f join public.crm_conversations c on c.id=f.conversation_id where f.assigned_user_id=p_advisor and c.estado<>'cerrado' and public.crm_commercial_form_is_allowed(c.id) for update of f loop
  if exists(select 1 from public.crm_replies r where r.conversation_id=v_form.conversation_id and r.status='pending') then raise exception 'pending send'; end if;
  v_count:=v_count+1;
  v_reassigned:=v_reassigned||jsonb_build_array(jsonb_build_object('id',v_form.conversation_id,'channel','form'));
 end loop;
 if v_count>0 and p_reassign_to is null then raise exception 'reassignment required'; end if;
 if p_reassign_to is not null then
  update public.crm_commercial_cases set assigned_user_id=p_reassign_to,assignment_version=assignment_version+1 where assigned_user_id=p_advisor and status in ('open','suspended');
  update public.crm_commercial_form_cases f set assigned_user_id=p_reassign_to,assignment_version=f.assignment_version+1 from public.crm_conversations c where f.conversation_id=c.id and f.assigned_user_id=p_advisor and c.estado<>'cerrado' and public.crm_commercial_form_is_allowed(c.id);
  insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'advisor_cases_reassigned',p_advisor,jsonb_build_object('reassign_to',p_reassign_to,'case_count',v_count,'cases',v_reassigned));
 end if;
 update public.crm_commercial_advisors set active=false where user_id=p_advisor;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'advisor_disabled',p_advisor,jsonb_build_object('reassign_to',p_reassign_to,'case_count',v_count,'cases',v_reassigned));
 return jsonb_build_object('id',p_advisor,'active',false,'reassigned',v_count,'reassignTo',p_reassign_to,'cases',v_reassigned);
end $$;

revoke all on function public.crm_commercial_advisor_disable(uuid,boolean,uuid),public.crm_commercial_advisor_disable_reassign(uuid,boolean,uuid,uuid) from public,anon,authenticated;
grant execute on function public.crm_commercial_advisor_disable(uuid,boolean,uuid),public.crm_commercial_advisor_disable_reassign(uuid,boolean,uuid,uuid) to service_role;
commit;
