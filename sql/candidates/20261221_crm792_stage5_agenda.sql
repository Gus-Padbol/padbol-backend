-- CRM792 stage 5: factual agenda completion/reschedule using existing audit table
-- and existing next_contact_at/reminder_hours fields. No closure/note simulation.
begin;
create or replace function public.crm_commercial_team_agenda_complete(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_next_contact_at timestamptz default null,p_reminder_hours integer[] default array[24,8]) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_assigned uuid;v_next timestamptz;v_step text;v_hours integer[];v_outcome text;v_state text;v_audit bigint;
begin
 if p_actor is null or p_type not in ('form','whatsapp') or p_reminder_hours is null or cardinality(p_reminder_hours)<1 or cardinality(p_reminder_hours)>5 or exists(select 1 from unnest(p_reminder_hours) h where h<1 or h>720) then raise exception 'invalid agenda'; end if;
 if p_type='whatsapp' then select assigned_user_id,next_contact_at,commercial_next_step,reminder_hours,closure_outcome,progress_state into v_assigned,v_next,v_step,v_hours,v_outcome,v_state from public.crm_commercial_cases where id=p_case and status in ('open','suspended') for update; else select assigned_user_id,next_contact_at,commercial_next_step,reminder_hours,closure_outcome,progress_state into v_assigned,v_next,v_step,v_hours,v_outcome,v_state from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update; end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'agenda_completed',p_case,jsonb_build_object('channel',p_type,'caseId',p_case,'nextContactAt',v_next,'nextStep',v_step,'reminderHours',v_hours,'closureOutcome',v_outcome,'progressState',v_state)) returning id into v_audit;
 if p_type='whatsapp' then update public.crm_commercial_cases set next_contact_at=p_next_contact_at,reminder_hours=p_reminder_hours where id=p_case; else update public.crm_commercial_form_cases set next_contact_at=p_next_contact_at,reminder_hours=p_reminder_hours where conversation_id=p_case; end if;
 return jsonb_build_object('caseId',p_case,'channel',p_type,'completedAt',(select created_at from public.crm_commercial_team_audit where id=v_audit),'actorId',p_actor,'snapshot',jsonb_build_object('nextContactAt',v_next,'nextStep',v_step,'reminderHours',v_hours,'closureOutcome',v_outcome,'progressState',v_state),'nextContactAt',p_next_contact_at,'reminderHours',p_reminder_hours);
end $$;
create or replace function public.crm_commercial_team_agenda_reschedule(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_next_contact_at timestamptz,p_reminder_hours integer[] default array[24,8]) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_assigned uuid;v_previous timestamptz;v_audit bigint;
begin
 if p_actor is null or p_type not in ('form','whatsapp') or p_next_contact_at is null or p_next_contact_at<=now() or p_reminder_hours is null or cardinality(p_reminder_hours)<1 or cardinality(p_reminder_hours)>5 or exists(select 1 from unnest(p_reminder_hours) h where h<1 or h>720) then raise exception 'invalid schedule'; end if;
 if p_type='whatsapp' then select assigned_user_id,next_contact_at into v_assigned,v_previous from public.crm_commercial_cases where id=p_case and status in ('open','suspended') for update; else select assigned_user_id,next_contact_at into v_assigned,v_previous from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update; end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then update public.crm_commercial_cases set next_contact_at=p_next_contact_at,reminder_hours=p_reminder_hours where id=p_case; else update public.crm_commercial_form_cases set next_contact_at=p_next_contact_at,reminder_hours=p_reminder_hours where conversation_id=p_case; end if;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'agenda_rescheduled',p_case,jsonb_build_object('channel',p_type,'caseId',p_case,'previousNextContactAt',v_previous,'nextContactAt',p_next_contact_at,'reminderHours',p_reminder_hours)) returning id into v_audit;
 return jsonb_build_object('caseId',p_case,'channel',p_type,'changedAt',(select created_at from public.crm_commercial_team_audit where id=v_audit),'actorId',p_actor,'previousNextContactAt',v_previous,'nextContactAt',p_next_contact_at,'reminderHours',p_reminder_hours);
end $$;
create or replace function public.crm_commercial_team_agenda_completed_list(p_actor uuid,p_superadmin boolean) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'caseId',a.subject_id,'actorId',a.actor_id,'completedAt',a.created_at,'snapshot',a.details) order by a.created_at desc,a.id desc),'[]'::jsonb)
 from public.crm_commercial_team_audit a
 where a.action='agenda_completed' and p_actor is not null and (
  exists(select 1 from public.crm_commercial_cases c join public.crm_conversations conv on conv.id=c.conversation_id where c.id=a.subject_id and conv.test_hidden_at is null and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,c.assigned_user_id))
  or exists(select 1 from public.crm_commercial_form_cases f where f.conversation_id=a.subject_id and public.crm_commercial_form_is_allowed(f.conversation_id) and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,f.assigned_user_id))
 )
$$;
revoke all on function public.crm_commercial_team_agenda_complete(uuid,boolean,text,uuid,timestamptz,integer[]),public.crm_commercial_team_agenda_reschedule(uuid,boolean,text,uuid,timestamptz,integer[]),public.crm_commercial_team_agenda_completed_list(uuid,boolean) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_agenda_complete(uuid,boolean,text,uuid,timestamptz,integer[]),public.crm_commercial_team_agenda_reschedule(uuid,boolean,text,uuid,timestamptz,integer[]),public.crm_commercial_team_agenda_completed_list(uuid,boolean) to service_role;
commit;
