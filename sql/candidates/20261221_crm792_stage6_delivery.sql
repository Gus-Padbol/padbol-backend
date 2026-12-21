-- CRM792 stage 6: delivery readback over existing reply/receipt contracts.
-- Reuses crm_whatsapp_delivery_summary and crm_email_provider_receipts; no provider calls.
begin;
create or replace function public.crm_commercial_team_delivery_status(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog,public as $$
declare v_conv uuid;v_assigned uuid;v_out jsonb;
begin
 if p_actor is null or p_type not in ('form','whatsapp') then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then select conversation_id,assigned_user_id into v_conv,v_assigned from public.crm_commercial_cases where id=p_case and status in ('open','suspended'); else select conversation_id,assigned_user_id into v_conv,v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case); end if;
 if v_conv is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then
  v_out:=coalesce(public.crm_whatsapp_delivery_summary(v_conv),'[]'::jsonb);
  return jsonb_build_object('channel','whatsapp','caseId',p_case,'conversationId',v_conv,'replies',v_out);
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('replyId',r.id,'status',r.status,'deliveryStatus',case when e.bounced_at is not null then 'bounced' when e.failed_at is not null then 'failed' when e.complained_at is not null then 'complained' when e.delivered_at is not null then 'delivered' else 'unconfirmed' end,'deliveryAt',coalesce(e.bounced_at,e.failed_at,e.complained_at,e.delivered_at),'deliveryErrorCode',case when e.bounced_at is not null then 'bounced' when e.failed_at is not null then 'failed' when e.complained_at is not null then 'complained' else null end) order by r.created_at desc),'[]'::jsonb) into v_out
 from public.crm_commercial_form_cases f join public.crm_replies r on r.conversation_id=f.conversation_id left join public.crm_email_provider_receipts e on e.reply_id=r.id where f.conversation_id=p_case;
 return jsonb_build_object('channel','form','caseId',p_case,'conversationId',v_conv,'replies',v_out);
end $$;
revoke all on function public.crm_commercial_team_delivery_status(uuid,boolean,text,uuid) from public,anon,authenticated;
grant execute on function public.crm_commercial_team_delivery_status(uuid,boolean,text,uuid) to service_role;
commit;
