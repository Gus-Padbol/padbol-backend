-- CRM792 stage 8: durable retry request binding and conflict detection.
begin;
create table if not exists public.crm_commercial_reply_retries(
 case_type text not null check(case_type in ('form','whatsapp')),
 case_id uuid not null,
 request_id uuid not null,
 original_reply_id uuid not null,
 retry_reply_id uuid not null,
 actor_id uuid not null,
 created_at timestamptz not null default now(),
 primary key(case_type,case_id,request_id)
);
alter table public.crm_commercial_reply_retries enable row level security;
revoke all on public.crm_commercial_reply_retries from public,anon,authenticated;
grant select,insert,update on public.crm_commercial_reply_retries to service_role;
create or replace function public.crm_commercial_team_retry_begin(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_reply uuid,p_request uuid,p_retry uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_conv uuid;v_assigned uuid;v_body text;v_row public.crm_commercial_reply_retries%rowtype;
begin
 if p_actor is null or p_type not in ('form','whatsapp') or p_case is null or p_reply is null or p_request is null or p_retry is null then raise exception 'retry request invalid'; end if;
 if p_type='whatsapp' then select conversation_id into v_conv from public.crm_commercial_cases where id=p_case; else v_conv:=p_case; end if;
 if v_conv is null then raise exception 'case unavailable'; end if;
 perform 1 from public.crm_conversations where id=v_conv and test_hidden_at is null for update;
 if not found then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then select assigned_user_id into v_assigned from public.crm_commercial_cases where id=p_case and conversation_id=v_conv and status in ('open','suspended') and exists(select 1 from public.crm_conversations where id=v_conv and source_channel='whatsapp' and origin='whatsapp:1376102838911694' and test_hidden_at is null) for update; else select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update; end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then select r.body into v_body from public.crm_replies r join public.crm_commercial_case_replies m on m.reply_id=r.id and m.case_id=p_case and m.conversation_id=r.conversation_id where r.id=p_reply and r.conversation_id=v_conv; else select r.body into v_body from public.crm_replies r join public.crm_commercial_form_cases f on f.conversation_id=r.conversation_id where r.id=p_reply and f.conversation_id=p_case; end if;
 if v_body is null then raise exception 'reply unavailable'; end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-retry:'||p_type||':'||p_case::text||':'||p_request::text,0));
 select * into v_row from public.crm_commercial_reply_retries where case_type=p_type and case_id=p_case and request_id=p_request for update;
 if found then
  if v_row.actor_id<>p_actor or v_row.original_reply_id<>p_reply then raise exception 'retry request conflict'; end if;
  return jsonb_build_object('created',false,'retryReplyId',v_row.retry_reply_id,'body',v_body);
 end if;
 insert into public.crm_commercial_reply_retries(case_type,case_id,request_id,original_reply_id,retry_reply_id,actor_id) values(p_type,p_case,p_request,p_reply,p_retry,p_actor);
 return jsonb_build_object('created',true,'retryReplyId',p_retry,'body',v_body);
end $$;
revoke all on function public.crm_commercial_team_retry_begin(uuid,boolean,text,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_retry_begin(uuid,boolean,text,uuid,uuid,uuid,uuid) to service_role;
commit;
