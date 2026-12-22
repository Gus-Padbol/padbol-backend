-- Candidate only. DO NOT EXECUTE. No new table: these functions reuse the
-- existing commercial reply/attempt, conversation/contact, followup opt-out,
-- followup plan, licencia consent, team audit and WhatsApp tenant/channel tables.
begin;
create or replace function public.crm_commercial_team_template_guard(
  p_actor uuid,p_superadmin boolean,p_case_id uuid,p_reply_id uuid,
  p_language text,p_template_key text,p_template_name text,p_language_code text,p_provider_config jsonb
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 v_conv uuid; v_assigned uuid; v_case_status text; v_progress text; v_actor_email text;
 v_source text; v_origin text; v_hidden timestamptz; v_estado text; v_review boolean; v_recipient text;
 v_channel uuid; v_phone text; v_waba text; v_org uuid;
 v_count integer; v_last timestamptz; v_has_null boolean; v_inf boolean; v_ninf boolean; v_future boolean;
begin
 if p_actor is null or p_case_id is null or p_reply_id is null or p_superadmin is null
    or p_language is null or p_language not in ('es','en')
    or p_template_key is null or length(btrim(p_template_key)) not between 3 and 120
    or p_template_name is null or length(p_template_name) not between 1 and 512 or p_template_name !~ '^[a-z0-9_]+$'
    or p_language_code is null or p_language_code !~ ('^'||p_language||'(_[A-Z]{2})?$')
    or p_provider_config is null or jsonb_typeof(p_provider_config)<>'object'
    or octet_length(p_provider_config::text)>2048
    or (p_provider_config - array['graphVersion','phoneNumberId','wabaId','channelId','organizationId']) <> '{}'::jsonb
    or not (p_provider_config ?& array['graphVersion','phoneNumberId','wabaId','channelId','organizationId'])
    or p_provider_config->>'graphVersion' is distinct from 'v26.0'
    or p_provider_config->>'phoneNumberId' !~ '^[0-9]{5,30}$'
    or p_provider_config->>'wabaId' !~ '^[0-9]{5,30}$'
    or p_provider_config->>'channelId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or p_provider_config->>'organizationId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
 then return jsonb_build_object('ok',false,'reason','invalid_request'); end if;

 select lower(email) into v_actor_email from auth.users where id=p_actor and email_confirmed_at is not null;
 if v_actor_email is null then return jsonb_build_object('ok',false,'reason','actor_unavailable'); end if;
 select c.conversation_id,c.assigned_user_id,c.status,c.progress_state into v_conv,v_assigned,v_case_status,v_progress from public.crm_commercial_cases c where c.id=p_case_id;
 if v_conv is null then return jsonb_build_object('ok',false,'reason','case_unavailable'); end if;
 -- Same lock order as the existing reply claim: conversation, then case.
 perform 1 from public.crm_conversations where id=v_conv for update;
 select c.assigned_user_id,c.status,c.progress_state into v_assigned,v_case_status,v_progress from public.crm_commercial_cases c where c.id=p_case_id for update;
 if v_case_status is distinct from 'open' or v_progress='cerrado' or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then
  return jsonb_build_object('ok',false,'reason','case_unavailable');
 end if;
 if not exists(select 1 from public.crm_commercial_case_replies m join public.crm_replies r on r.id=m.reply_id and r.conversation_id=m.conversation_id
   where m.case_id=p_case_id and m.conversation_id=v_conv and m.reply_id=p_reply_id and lower(r.operador)=v_actor_email) then
  return jsonb_build_object('ok',false,'reason','reply_unavailable');
 end if;

 select ch.meta_phone_number_id,ch.meta_waba_id,t.organization_id into v_phone,v_waba,v_org
 from public.whatsapp_tenant_channels ch join public.whatsapp_tenants t on t.id=ch.tenant_id
 where ch.id=(p_provider_config->>'channelId')::uuid
   and ch.meta_phone_number_id=p_provider_config->>'phoneNumberId'
   and ch.meta_waba_id=p_provider_config->>'wabaId'
   and ch.active=true and t.status='active'
   and t.organization_id=(p_provider_config->>'organizationId')::uuid
 for share of ch,t;
 if v_phone is null then return jsonb_build_object('ok',false,'reason','config_unavailable'); end if;

 select c.identity_used,c.origin,c.source_channel,c.test_hidden_at,c.estado,co.review_needed into v_recipient,v_origin,v_source,v_hidden,v_estado,v_review
 from public.crm_conversations c left join public.crm_contacts co on co.id=c.contact_id where c.id=v_conv for update of c;
 if v_source is distinct from 'whatsapp' or v_origin is distinct from 'whatsapp:1376102838911694'
    or v_hidden is not null or v_estado='cerrado' or v_review is distinct from false
    or v_recipient is null or v_recipient !~ '^[0-9]{8,15}$' then
  return jsonb_build_object('ok',false,'reason','recipient_unavailable');
 end if;
 if v_origin is distinct from 'whatsapp:'||(p_provider_config->>'phoneNumberId') then
  return jsonb_build_object('ok',false,'reason','origin_config_mismatch');
 end if;

 -- Inspect every inbound event from the exact current conversation origin. A
 -- future/infinity/null timestamp is never hidden behind max() and never opens
 -- the 24h window. No inbound evidence at all is also closed (fail closed).
 select count(*)::int,max(e.received_at),coalesce(bool_or(e.received_at is null),false),
   coalesce(bool_or(e.received_at='infinity'::timestamptz),false),coalesce(bool_or(e.received_at='-infinity'::timestamptz),false),
   coalesce(bool_or(e.received_at>now()),false)
 into v_count,v_last,v_has_null,v_inf,v_ninf,v_future
 from public.crm_inbound_events e where e.conversation_id=v_conv and e.source_channel='whatsapp' and e.origin=v_origin;
 if v_count=0 or v_has_null or v_inf or v_ninf or v_future or v_last is null then
  return jsonb_build_object('ok',false,'reason','window_invalid');
 end if;
 if now()-v_last <= interval '24 hours' then return jsonb_build_object('ok',false,'reason','window_closed'); end if;

 if exists(select 1 from public.crm_commercial_followup_optouts o where o.recipient_wa_id=v_recipient) then
  return jsonb_build_object('ok',false,'reason','opted_out');
 end if;

 -- Absence of an opt-out is not consent. Require the existing explicit
 -- follow-up purpose/template evidence and the structured licence-request
 -- WhatsApp follow-up consent for the same recipient. The licence request
 -- purpose is 'whatsapp_followup'; no new purpose/table/acceptance is invented.
 if not exists(
  select 1 from public.crm_commercial_followups f
  where f.case_type='whatsapp' and f.case_id=p_case_id and f.conversation_id=v_conv
    and f.recipient_wa_id=v_recipient and f.language=p_language and f.template_key=p_template_key
    and f.status in ('active','paused') and f.consent_revoked_at is null
    and length(btrim(coalesce(f.consent_evidence,''))) between 3 and 2000
    and exists(select 1 from public.solicitudes_licencia s
      where s.whatsapp_followup_consent is true
        and s.whatsapp_followup_consent_version='whatsapp-followup-v1'
        and s.whatsapp_followup_consent_source is not null and length(btrim(s.whatsapp_followup_consent_source)) between 1 and 120
        and s.whatsapp_followup_consent_text is not null and length(s.whatsapp_followup_consent_text) between 1 and 1000
        and s.whatsapp_followup_consent_at is not null and s.whatsapp_followup_consent_at <= now()
        and regexp_replace(coalesce(s.whatsapp,''),'[^0-9]','','g')=v_recipient)
 ) then return jsonb_build_object('ok',false,'reason','consent_unavailable'); end if;

 return jsonb_build_object('ok',true,'recipient',v_recipient,'conversationId',v_conv,'origin',v_origin);
end $$;
revoke all on function public.crm_commercial_team_template_guard(uuid,boolean,uuid,uuid,text,text,text,text,jsonb) from public,anon,authenticated;

create or replace function public.crm_commercial_team_claim_template(
  p_actor uuid,p_superadmin boolean,p_case_id uuid,p_reply_id uuid,p_request_id uuid,
  p_language text,p_template_key text,p_template_name text,p_language_code text,
  p_body text,p_provider_config jsonb
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 v_result jsonb; v_plan jsonb; v_plan_actor uuid; v_guard jsonb; v_attempt text; v_reply_status text;
begin
 if p_actor is null or p_case_id is null or p_reply_id is null or p_request_id is null or p_superadmin is null
    or p_language is null or p_language not in ('es','en')
    or p_template_key is null or length(btrim(p_template_key)) not between 3 and 120
    or p_template_name is null or length(p_template_name) not between 1 and 512 or p_template_name !~ '^[a-z0-9_]+$'
    or p_language_code is null or p_language_code !~ ('^'||p_language||'(_[A-Z]{2})?$')
    or p_body is null or length(btrim(p_body)) not between 1 and 4096 or p_body ~ '\{\{'
    or p_provider_config is null or jsonb_typeof(p_provider_config)<>'object' then
   raise exception 'invalid template request';
 end if;

 -- Existing claim preserves actor/body/closed/hidden scope, conversation/case
 -- locks, pending-send rejection and the durable reply + send-attempt rows.
 v_result := public.crm_commercial_team_claim_reply(p_case_id,p_actor,p_superadmin,p_reply_id,p_body);
 if coalesce((v_result->>'blocked')::boolean,false) then return v_result; end if;
 if p_reply_id::text <> coalesce(v_result#>>'{reply,id}','') then raise exception 'template claim mismatch'; end if;

 v_guard := public.crm_commercial_team_template_guard(p_actor,p_superadmin,p_case_id,p_reply_id,p_language,p_template_key,p_template_name,p_language_code,p_provider_config);
 if coalesce((v_guard->>'ok')::boolean,false) is not true then raise exception 'template guard rejected: %', coalesce(v_guard->>'reason','unknown'); end if;

 if coalesce((v_result->>'created')::boolean,false) then
  insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details)
  values(p_actor,'whatsapp_template_claimed',p_case_id,jsonb_build_object(
   'actorId',p_actor,'replyId',p_reply_id,'requestId',p_request_id,'caseId',p_case_id,'channel','whatsapp',
   'language',p_language,'templateKey',p_template_key,'templateName',p_template_name,
   'languageCode',p_language_code,'recipient',v_guard->>'recipient','providerConfig',p_provider_config
  ));
 else
  select a.details,a.actor_id into v_plan,v_plan_actor from public.crm_commercial_team_audit a
  where a.action='whatsapp_template_claimed' and a.subject_id=p_case_id
    and a.details->>'replyId'=p_reply_id::text and a.details->>'requestId'=p_request_id::text
  order by a.id desc limit 1;
  if v_plan is null or v_plan_actor is distinct from p_actor
     or v_plan->>'language' is distinct from p_language
     or v_plan->>'templateKey' is distinct from p_template_key
     or v_plan->>'templateName' is distinct from p_template_name
     or v_plan->>'languageCode' is distinct from p_language_code
     or v_plan->>'recipient' is distinct from v_guard->>'recipient'
     or v_plan->'providerConfig' is distinct from p_provider_config then
   raise exception 'template request conflict';
  end if;
 end if;

 select s.status into v_attempt from public.crm_commercial_case_send_attempts s where s.reply_id=p_reply_id;
 select r.status into v_reply_status from public.crm_replies r where r.id=p_reply_id;
 return v_result||jsonb_build_object('recipient',v_guard->>'recipient','attemptStatus',v_attempt,'replyStatus',v_reply_status);
end $$;
revoke all on function public.crm_commercial_team_claim_template(uuid,boolean,uuid,uuid,uuid,text,text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_claim_template(uuid,boolean,uuid,uuid,uuid,text,text,text,text,text,jsonb) to service_role;

create or replace function public.crm_commercial_team_template_dispatch_check(
  p_actor uuid,p_superadmin boolean,p_case_id uuid,p_reply_id uuid,p_request_id uuid,
  p_language text,p_template_key text,p_template_name text,p_language_code text,p_provider_config jsonb
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_guard jsonb; v_plan jsonb; v_plan_actor uuid; v_conv uuid; v_reply_status text; v_attempt_status text;
begin
 if p_actor is null or p_case_id is null or p_reply_id is null or p_request_id is null or p_superadmin is null then
  return jsonb_build_object('ok',false,'reason','invalid_request');
 end if;
 v_guard := public.crm_commercial_team_template_guard(p_actor,p_superadmin,p_case_id,p_reply_id,p_language,p_template_key,p_template_name,p_language_code,p_provider_config);
 if coalesce((v_guard->>'ok')::boolean,false) is not true then return v_guard; end if;
 v_conv := (v_guard->>'conversationId')::uuid;

 select r.status into v_reply_status from public.crm_replies r where r.id=p_reply_id for update;
 select s.status into v_attempt_status from public.crm_commercial_case_send_attempts s where s.reply_id=p_reply_id for update;
 if v_reply_status is distinct from 'pending' or v_attempt_status is distinct from 'dispatching' then
  return jsonb_build_object('ok',false,'reason','dispatch_state_changed');
 end if;
 if exists(select 1 from public.crm_replies r where r.conversation_id=v_conv and r.status='pending' and r.id<>p_reply_id) then
  return jsonb_build_object('ok',false,'reason','pending_reply');
 end if;

 select a.details,a.actor_id into v_plan,v_plan_actor from public.crm_commercial_team_audit a
 where a.action='whatsapp_template_claimed' and a.subject_id=p_case_id
   and a.details->>'replyId'=p_reply_id::text and a.details->>'requestId'=p_request_id::text
 order by a.id desc limit 1;
 if v_plan is null or v_plan_actor is distinct from p_actor
    or v_plan->>'language' is distinct from p_language
    or v_plan->>'templateKey' is distinct from p_template_key
    or v_plan->>'templateName' is distinct from p_template_name
    or v_plan->>'languageCode' is distinct from p_language_code
    or v_plan->>'recipient' is distinct from v_guard->>'recipient'
    or v_plan->'providerConfig' is distinct from p_provider_config then
  return jsonb_build_object('ok',false,'reason','plan_conflict');
 end if;
 return v_guard;
end $$;
revoke all on function public.crm_commercial_team_template_dispatch_check(uuid,boolean,uuid,uuid,uuid,text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_template_dispatch_check(uuid,boolean,uuid,uuid,uuid,text,text,text,text,jsonb) to service_role;

-- Read-only projection extension: expose the conversation and inbound origin so
-- the API window check can ignore other-origin rows instead of mixing them.
create or replace function public.crm_commercial_team_case_read(p_actor uuid,p_superadmin boolean,p_case uuid) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select jsonb_build_object('id',c.id,'status',c.status,'version',c.assignment_version,'origin',conv.origin,
   'assignedAdvisor',jsonb_build_object('id',c.assigned_user_id,'name',coalesce(a.email,'Nico')),
   'contact',jsonb_build_object('name',contact.nombre,'phone',contact.phone_normalized),
   'inbound',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'body',e.body,'received_at',e.received_at,'origin',e.origin,'hasMedia',exists(select 1 from public.whatsapp_inbound_messages w join public.whatsapp_tenant_channels ch on ch.id=w.channel_id and ch.tenant_id=w.tenant_id and ch.meta_phone_number_id='1376102838911694' where w.provider_message_id=e.source_ref and w.meta_media_id ~ '^[0-9]{1,100}$' and w.meta_media_type in ('image','video','document','sticker'))) order by e.received_at,e.id)
     from public.crm_commercial_case_inbound m join public.crm_inbound_events e on e.id=m.inbound_event_id and e.conversation_id=c.conversation_id
     where m.case_id=c.id and m.conversation_id=c.conversation_id and e.source_channel='whatsapp'),'[]'::jsonb),
   'replies',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'body',r.body,'status',r.status,'created_at',r.created_at) order by r.created_at,r.id)
     from public.crm_commercial_case_replies m join public.crm_replies r on r.id=m.reply_id and r.conversation_id=c.conversation_id
     where m.case_id=c.id and m.conversation_id=c.conversation_id),'[]'::jsonb))
 from public.crm_commercial_cases c join public.crm_conversations conv on conv.id=c.conversation_id
 join public.crm_contacts contact on contact.id=conv.contact_id
 left join public.crm_commercial_advisors a on a.user_id=c.assigned_user_id
 where c.id=p_case and c.status in ('open','suspended') and conv.source_channel='whatsapp' and conv.origin='whatsapp:1376102838911694' and conv.test_hidden_at is null
 and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,c.assigned_user_id)
$$;
revoke all on function public.crm_commercial_team_case_read(uuid,boolean,uuid) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_case_read(uuid,boolean,uuid) to service_role;
commit;
