-- CRM792 stage 4: persisted referral, hide-test and bounded analysis request.
-- Lock order matches the existing commercial RPCs: conversation, then case row.
-- No provider call is made here; request-analysis requires an injected consumer.
begin;
create or replace function public.crm_commercial_team_refer(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_to text,p_why text,p_note text) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_conv uuid;v_assigned uuid;v_activity uuid;v_author text;v_to text:=btrim(coalesce(p_to,''));v_why text:=btrim(coalesce(p_why,''));v_note text:=btrim(coalesce(p_note,''));
begin
 if p_actor is null or p_type not in ('form','whatsapp') or v_to='' or length(v_to)>200 or v_why='' or length(v_why)>200 or length(v_note)>2000 then raise exception 'invalid referral'; end if;
 if p_type='whatsapp' then select conversation_id into v_conv from public.crm_commercial_cases where id=p_case; else v_conv:=p_case; end if;
 if v_conv is null then raise exception 'case unavailable'; end if;
 perform 1 from public.crm_conversations where id=v_conv and test_hidden_at is null for update;
 if not found then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then
  select assigned_user_id into v_assigned from public.crm_commercial_cases where id=p_case and conversation_id=v_conv and status in ('open','suspended') and exists(select 1 from public.crm_conversations where id=v_conv and source_channel='whatsapp' and origin='whatsapp:1376102838911694' and test_hidden_at is null) for update;
 else
  select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update;
 end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 update public.crm_conversations set estado='derivado',derivado=true,operador=v_to where id=v_conv;
 select coalesce(nullif(lower(coalesce(u.email,'')),''),p_actor::text) into v_author from auth.users u where u.id=p_actor;
 insert into public.crm_activities(contact_id,conversation_id,activity_type,summary,outcome,next_step,author) select c.contact_id,c.id,'note',v_why,'derivado',v_note,coalesce(v_author,p_actor::text) from public.crm_conversations c where c.id=v_conv returning id into v_activity;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'case_referred',p_case,jsonb_build_object('to',v_to,'why',v_why,'note',v_note,'activityId',v_activity,'channel',p_type,'conversationId',v_conv));
 return jsonb_build_object('state','derivado','to',v_to,'why',v_why,'note',v_note,'activityId',v_activity,'conversationId',v_conv);
end $$;
create or replace function public.crm_commercial_team_hide_test(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_hide boolean,p_expected bigint default null) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_conv uuid;v_assigned uuid;v_changed boolean;v_hidden timestamptz;v_version bigint;v_data jsonb;
begin
 if p_actor is null or p_type not in ('form','whatsapp') or p_hide is null or p_hide is not true then raise exception 'invalid visibility'; end if;
 if p_type='whatsapp' then select conversation_id into v_conv from public.crm_commercial_cases where id=p_case; else v_conv:=p_case; end if;
 if v_conv is null then raise exception 'case unavailable'; end if;
 perform 1 from public.crm_conversations where id=v_conv and test_hidden_at is null for update;
 if not found then raise exception 'case unavailable'; end if;
 select qualification_data,test_visibility_version into v_data,v_version from public.crm_conversations where id=v_conv;
 if not (coalesce(v_data,'{}'::jsonb) @> '{"is_test":true}'::jsonb or coalesce(v_data,'{}'::jsonb) @> '{"isTest":true}'::jsonb or coalesce(v_data,'{}'::jsonb) @> '{"test":true}'::jsonb or coalesce(v_data,'{}'::jsonb) @> '{"commercial_test":true}'::jsonb) then raise exception 'not a test conversation'; end if;
 if p_type='whatsapp' then
  select assigned_user_id into v_assigned from public.crm_commercial_cases where id=p_case and conversation_id=v_conv and status in ('open','suspended') and exists(select 1 from public.crm_conversations where id=v_conv and source_channel='whatsapp' and origin='whatsapp:1376102838911694' and test_hidden_at is null) for update;
 else
  select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update;
 end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 if p_expected is not null and p_expected<>v_version then raise exception 'visibility conflict'; end if;
 v_changed:=public.crm_set_test_visibility(v_conv,p_hide,p_actor,coalesce(p_expected,v_version));
 select test_hidden_at,test_visibility_version into v_hidden,v_version from public.crm_conversations where id=v_conv;
 return jsonb_build_object('conversationId',v_conv,'testHiddenAt',v_hidden,'testVisibilityVersion',v_version,'changed',v_changed);
end $$;
create or replace function public.crm_commercial_team_request_analysis(p_actor uuid,p_superadmin boolean,p_case uuid,p_request uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_conv uuid;v_assigned uuid;v_data jsonb;v_existing jsonb;v_current text;v_analysis jsonb;v_score text;v_priority text;
begin
 if p_actor is null or p_case is null or p_request is null then raise exception 'invalid analysis request'; end if;
 perform 1 from public.crm_conversations where id=p_case and test_hidden_at is null for update;
 if not found then raise exception 'case unavailable'; end if;
 select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 v_conv:=p_case;
 select qualification_data into v_data from public.crm_conversations where id=v_conv;
 v_analysis:=v_data->'lead_analysis';v_score:=v_analysis->>'score';v_priority:=v_analysis->>'priority';
 if v_analysis is not null and jsonb_typeof(v_analysis)='object' and coalesce(v_score,'')~'^[0-9]{1,3}$' and v_score::int between 0 and 100 and v_priority in ('A','B','C') and ((jsonb_typeof(v_analysis->'verdict')='string' and btrim(coalesce(v_analysis->>'verdict',''))<>'') or (jsonb_typeof(v_analysis->'summary')='string' and btrim(coalesce(v_analysis->>'summary',''))<>'')) then return jsonb_build_object('status','ready','requestId',p_request,'analysis',v_analysis); end if;
 v_existing:=coalesce(v_data->'lead_analysis_request','{}'::jsonb);v_current:=v_existing->>'request_id';
 if v_current=p_request::text and v_existing->>'status'='pending' then return jsonb_build_object('status','pending','requestId',p_request,'analysis',null); end if;
 if v_existing->>'status'='pending' and v_current is distinct from p_request::text then raise exception 'analysis request conflict'; end if;
 update public.crm_conversations set qualification_data=jsonb_set(coalesce(qualification_data,'{}'::jsonb),'{lead_analysis_request}',jsonb_build_object('status','pending','request_id',p_request::text,'requested_by',p_actor::text,'requested_at',now()),true) where id=v_conv;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'analysis_requested',p_case,jsonb_build_object('conversationId',v_conv,'requestId',p_request));
 return jsonb_build_object('status','pending','requestId',p_request,'analysis',null);
end $$;
create or replace function public.crm_commercial_team_analysis_failed(p_actor uuid,p_superadmin boolean,p_case uuid,p_request uuid,p_reason text) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_conv uuid;v_assigned uuid;v_data jsonb;v_existing jsonb;
begin
 if p_actor is null or p_case is null or p_request is null or length(coalesce(p_reason,''))>500 then raise exception 'invalid analysis request'; end if;
 perform 1 from public.crm_conversations where id=p_case and test_hidden_at is null for update;
 if not found then raise exception 'case unavailable'; end if;
 select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 select qualification_data into v_data from public.crm_conversations where id=p_case;
 v_existing:=coalesce(v_data->'lead_analysis_request','{}'::jsonb);
 if v_existing->>'request_id' is distinct from p_request::text or v_existing->>'status'<>'pending' then raise exception 'analysis request unavailable'; end if;
 update public.crm_conversations set qualification_data=jsonb_set(coalesce(qualification_data,'{}'::jsonb),'{lead_analysis_request}',v_existing||jsonb_build_object('status','failed','failed_at',now(),'failure_reason',btrim(coalesce(p_reason,''))),true) where id=p_case;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'analysis_failed',p_case,jsonb_build_object('requestId',p_request,'reason',btrim(coalesce(p_reason,''))));
 return jsonb_build_object('status','failed','requestId',p_request);
end $$;
revoke all on function public.crm_commercial_team_refer(uuid,boolean,text,uuid,text,text,text),public.crm_commercial_team_hide_test(uuid,boolean,text,uuid,boolean,bigint),public.crm_commercial_team_request_analysis(uuid,boolean,uuid,uuid),public.crm_commercial_team_analysis_failed(uuid,boolean,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_refer(uuid,boolean,text,uuid,text,text,text),public.crm_commercial_team_hide_test(uuid,boolean,text,uuid,boolean,bigint),public.crm_commercial_team_request_analysis(uuid,boolean,uuid,uuid),public.crm_commercial_team_analysis_failed(uuid,boolean,uuid,uuid,text) to service_role;
commit;
