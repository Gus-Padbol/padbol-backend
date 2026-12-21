-- CRM792 stage 7: structured management_type on existing calls. Legacy NULL is preserved.
begin;
alter table public.crm_commercial_team_calls add column if not exists management_type text;
alter table public.crm_commercial_team_calls drop constraint if exists crm_commercial_team_calls_management_type_check;
alter table public.crm_commercial_team_calls add constraint crm_commercial_team_calls_management_type_check check (management_type is null or management_type in ('Llamada','Videollamada','Correo electrónico','WhatsApp','Reunión presencial','Nota','Otra gestión'));
drop function if exists public.crm_commercial_team_call_complete(uuid,boolean,text,uuid,uuid,text,text,text);
create function public.crm_commercial_team_call_complete(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_call uuid,p_situation text,p_discussed text,p_distinguishing text,p_management_type text default null) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_assigned uuid;v_conversation uuid;
begin
 if p_actor is null or p_type not in ('whatsapp','form') or length(btrim(coalesce(p_situation,''))) not between 3 and 2000 or length(btrim(coalesce(p_discussed,''))) not between 3 and 2000 or length(btrim(coalesce(p_distinguishing,''))) not between 3 and 2000 or (p_management_type is not null and p_management_type not in ('Llamada','Videollamada','Correo electrónico','WhatsApp','Reunión presencial','Nota','Otra gestión')) then raise exception 'call summary required'; end if;
 perform 1 from public.crm_commercial_advisors where user_id=p_actor for update;
 if p_type='whatsapp' then select conversation_id into v_conversation from public.crm_commercial_cases where id=p_case; else v_conversation:=p_case; end if;
 perform 1 from public.crm_conversations where id=v_conversation for update;
 if p_type='whatsapp' then select assigned_user_id into v_assigned from public.crm_commercial_cases where id=p_case and conversation_id=v_conversation and status in ('open','suspended') and exists(select 1 from public.crm_conversations where id=v_conversation and source_channel='whatsapp' and origin='whatsapp:1376102838911694') for update; else select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update; end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'call unavailable'; end if;
 update public.crm_commercial_team_calls set status='completed',situation=btrim(p_situation),discussed=btrim(p_discussed),distinguishing=btrim(p_distinguishing),completed_by=p_actor,completed_at=now(),management_type=p_management_type where id=p_call and case_type=p_type and case_id=p_case and conversation_id=v_conversation and status='pending';
 if not found then raise exception 'call unavailable'; end if;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id) values(p_actor,'call_completed',p_call);
 return jsonb_build_object('id',p_call,'status','completed','managementType',p_management_type);
end $$;
create or replace function public.crm_commercial_team_calls_list(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',calls.id,'status',calls.status,'situation',calls.situation,'discussed',calls.discussed,'distinguishing',calls.distinguishing,'managementType',calls.management_type,'createdAt',calls.created_at,'completedAt',calls.completed_at,'openedBy',calls.opened_by,'completedBy',calls.completed_by) order by calls.created_at desc),'[]'::jsonb)
 from public.crm_commercial_team_calls calls where calls.case_type=p_type and calls.case_id=p_case and
 ((p_type='whatsapp' and exists(select 1 from public.crm_commercial_cases c join public.crm_conversations cv on cv.id=c.conversation_id where c.id=p_case and c.conversation_id=calls.conversation_id and cv.source_channel='whatsapp' and cv.origin='whatsapp:1376102838911694' and cv.test_hidden_at is null and c.status in ('open','suspended') and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,c.assigned_user_id)))
 or (p_type='form' and exists(select 1 from public.crm_commercial_form_cases f where f.conversation_id=p_case and f.conversation_id=calls.conversation_id and public.crm_commercial_form_is_allowed(p_case) and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,f.assigned_user_id))))
$$;
revoke all on function public.crm_commercial_team_call_complete(uuid,boolean,text,uuid,uuid,text,text,text,text),public.crm_commercial_team_calls_list(uuid,boolean,text,uuid) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_call_complete(uuid,boolean,text,uuid,uuid,text,text,text,text),public.crm_commercial_team_calls_list(uuid,boolean,text,uuid) to service_role;
commit;
