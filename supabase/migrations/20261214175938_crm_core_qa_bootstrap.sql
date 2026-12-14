begin;
DO $$ BEGIN
 IF to_regclass('public.crm_competition_requests_qa') IS NULL OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_competition_requests_qa'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%qa_only%') THEN RAISE EXCEPTION 'EXISTING_QA_PROJECT_PREREQUISITE_REQUIRED'; END IF;
END $$;


-- QA ONLY. ROOT must attest the exact project before applying. No actor seeds, backfills, routing or outbound jobs.

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_cases (
 id uuid primary key default gen_random_uuid(),
 conversation_id uuid not null references public.crm_conversations(id) on delete restrict,
 assigned_user_id uuid not null,
 status text not null default 'open' check (status in ('open','suspended','closed')),
 created_at timestamptz not null default now(),
 unique (id, conversation_id)
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_case_inbound (
 case_id uuid not null,
 conversation_id uuid not null,
 inbound_event_id uuid primary key references public.crm_inbound_events(id) on delete restrict,
 foreign key(case_id,conversation_id) references public.crm_commercial_cases(id,conversation_id) on delete restrict
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_case_replies (
 case_id uuid not null,
 conversation_id uuid not null,
 reply_id uuid primary key references public.crm_replies(id) on delete restrict,
 foreign key(case_id,conversation_id) references public.crm_commercial_cases(id,conversation_id) on delete restrict
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_case_send_attempts (
 reply_id uuid primary key references public.crm_replies(id) on delete restrict,
 case_id uuid not null references public.crm_commercial_cases(id) on delete restrict,
 status text not null default 'reserved' check (status in ('reserved','dispatching','sent','cancelled','uncertain'))
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_advisors (
 user_id uuid primary key references auth.users(id),
 email text not null unique,
 active boolean not null default true,
 created_at timestamptz not null default now(),
 check (email = lower(btrim(email)))
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_team_audit (
 id bigint generated always as identity primary key,
 actor_id uuid not null,
 action text not null,
 subject_id uuid not null,
 details jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now()
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_form_cases (
 conversation_id uuid primary key references public.crm_conversations(id) on delete restrict,
 assigned_user_id uuid not null,
 assignment_version bigint not null default 0,
 created_at timestamptz not null default now()
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_team_activities(
 id uuid primary key default gen_random_uuid(), case_type text not null check(case_type in ('whatsapp','form')),
 case_id uuid not null, actor_id uuid not null, body text not null check(length(btrim(body)) between 1 and 2000),
 created_at timestamptz not null default now()
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_team_calls (
 id uuid primary key default gen_random_uuid(), case_type text not null check(case_type in ('form','whatsapp')),
 case_id uuid not null, conversation_id uuid not null references public.crm_conversations(id) on delete restrict,
 opened_by uuid not null, completed_by uuid, status text not null default 'pending' check(status in ('pending','completed')),
 situation text, discussed text, distinguishing text, created_at timestamptz not null default now(), completed_at timestamptz,
 check(status='pending' or (length(btrim(coalesce(situation,'')))>=3 and length(btrim(coalesce(discussed,'')))>=3 and length(btrim(coalesce(distinguishing,'')))>=3 and completed_by is not null and completed_at is not null))
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create table if not exists public.crm_commercial_form_send_attempts(
 reply_id uuid primary key references public.crm_replies(id) on delete restrict,
 conversation_id uuid not null references public.crm_commercial_form_cases(conversation_id) on delete restrict,
 actor_id uuid not null, status text not null check(status in ('reserved','dispatching','sent','cancelled','uncertain'))
);

-- SOURCE sql/migrations/20261025223000_commercial_advisor_approval.sql

create table if not exists public.crm_commercial_advisor_requests (
 id uuid primary key default gen_random_uuid(), email text not null,
 name text not null default '', territory text not null default '',
 status text not null default 'pending' check(status in ('pending','approved','rejected')),
 requested_by uuid not null, requested_at timestamptz not null default now(),
 reviewed_by uuid, reviewed_at timestamptz, review_note text not null default '', advisor_id uuid references auth.users(id),
 check(email=lower(btrim(email)) and length(email) between 3 and 254),
 check(length(name)<=120 and length(territory)<=240 and length(review_note)<=1000)
);

-- SOURCE sql/migrations/20261028190000_crm_commercial_email_triage.sql

create table if not exists public.crm_commercial_email_triage (
 conversation_id uuid primary key references public.crm_conversations(id) on delete restrict,
 classified_by uuid not null references auth.users(id),
 initial_assigned_user_id uuid not null references auth.users(id),
 reason text not null check(length(btrim(reason)) between 10 and 2000),
 created_at timestamptz not null default now()
);

-- SOURCE sql/migrations/20261028190000_crm_commercial_email_triage.sql

create table if not exists public.crm_commercial_email_triage_audit (
 id uuid primary key default gen_random_uuid(),
 conversation_id uuid not null references public.crm_commercial_email_triage(conversation_id) on delete restrict,
 actor_id uuid not null references auth.users(id),
 details jsonb not null,
 created_at timestamptz not null default now()
);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

alter table public.crm_commercial_cases add column if not exists assignment_version bigint not null default 0;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

alter table public.crm_commercial_cases add column if not exists progress_state text not null default 'nuevo' check(progress_state in ('nuevo','en_atencion','en_espera','cerrado'));

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

alter table public.crm_commercial_cases add column if not exists commercial_next_step text;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

alter table public.crm_commercial_form_cases add column if not exists progress_state text not null default 'nuevo' check(progress_state in ('nuevo','en_atencion','en_espera','cerrado'));

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

alter table public.crm_commercial_form_cases add column if not exists commercial_next_step text;

-- SOURCE sql/migrations/20261025203000_commercial_next_contact.sql

alter table public.crm_commercial_cases add column if not exists next_contact_at timestamptz;

-- SOURCE sql/migrations/20261025203000_commercial_next_contact.sql

alter table public.crm_commercial_form_cases add column if not exists next_contact_at timestamptz;

-- SOURCE sql/migrations/20261025203000_commercial_next_contact.sql

alter table public.crm_commercial_cases add column if not exists reminder_hours integer[] not null default array[24,8] check(cardinality(reminder_hours) between 1 and 5 and array_position(reminder_hours,null) is null and 1<=all(reminder_hours) and 720>=all(reminder_hours));

-- SOURCE sql/migrations/20261025203000_commercial_next_contact.sql

alter table public.crm_commercial_form_cases add column if not exists reminder_hours integer[] not null default array[24,8] check(cardinality(reminder_hours) between 1 and 5 and array_position(reminder_hours,null) is null and 1<=all(reminder_hours) and 720>=all(reminder_hours));

-- SOURCE sql/migrations/20261026030000_commercial_closure_outcome.sql

alter table public.crm_commercial_cases add column if not exists closure_outcome text check(closure_outcome in ('venta_concretada','no_avanzo'));

-- SOURCE sql/migrations/20261026030000_commercial_closure_outcome.sql

alter table public.crm_commercial_form_cases add column if not exists closure_outcome text check(closure_outcome in ('venta_concretada','no_avanzo'));

-- SOURCE sql/migrations/20261026050000_commercial_advisor_owner_enrollment.sql

alter table public.crm_commercial_advisor_requests add column if not exists agreed_conditions text not null default '' check(length(agreed_conditions)<=2000);

-- SOURCE sql/migrations/20261026050000_commercial_advisor_owner_enrollment.sql

alter table public.crm_commercial_advisor_requests drop constraint if exists crm_commercial_advisor_requests_status_check;

-- SOURCE sql/migrations/20261026050000_commercial_advisor_owner_enrollment.sql

alter table public.crm_commercial_advisor_requests add constraint crm_commercial_advisor_requests_status_check check(status in ('pending','pending_verification','approved','rejected'));

-- SOURCE sql/migrations/20261028170000_crm_email_return_queue.sql

alter table public.crm_conversations add column if not exists email_return_linked_to uuid references public.crm_conversations(id);

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create unique index if not exists crm_commercial_cases_one_open on public.crm_commercial_cases(conversation_id) where status in ('open','suspended');

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create unique index if not exists crm_commercial_one_pending_call on public.crm_commercial_team_calls(conversation_id) where status='pending';

-- SOURCE sql/migrations/20261026050000_commercial_advisor_owner_enrollment.sql

create unique index if not exists crm_commercial_advisor_one_pending_email on public.crm_commercial_advisor_requests(email) where status in ('pending','pending_verification');

-- SOURCE sql/migrations/20261026050000_commercial_advisor_owner_enrollment.sql

create or replace function public.crm_commercial_advisor_request_json(p_row public.crm_commercial_advisor_requests) returns jsonb
language sql immutable set search_path=pg_catalog,public as $$
 select jsonb_build_object('id',p_row.id,'email',p_row.email,'name',p_row.name,'territory',p_row.territory,'agreedConditions',p_row.agreed_conditions,'status',p_row.status,'requestedAt',p_row.requested_at,'requestedBy',p_row.requested_by,'reviewedAt',p_row.reviewed_at,'reviewedBy',p_row.reviewed_by,'reviewNote',p_row.review_note,'advisorId',p_row.advisor_id)
$$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_team_manage(p_actor uuid,p_superadmin boolean) returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(p_superadmin,false) or exists(select 1 from auth.users where id=p_actor
  and id='7225442b-defd-42c1-a5a2-b9c1c339fa69'::uuid and lower(email)='sm@padbol.com' and email_confirmed_at is not null)
$$;

-- SOURCE sql/migrations/20261025223000_commercial_advisor_approval.sql

create or replace function public.crm_commercial_advisor_requests_list(p_actor uuid,p_superadmin boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if p_actor is null or not public.crm_commercial_team_manage(p_actor,p_superadmin) then raise exception 'not authorized'; end if;
 return coalesce((select jsonb_agg(public.crm_commercial_advisor_request_json(r) order by r.requested_at desc) from public.crm_commercial_advisor_requests r),'[]'::jsonb);
end $$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_block_unfinished_call() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if exists(select 1 from public.crm_commercial_team_calls where conversation_id=new.id and status='pending')
 and (new.estado is distinct from old.estado or new.next_step is distinct from old.next_step) then raise exception 'call summary required'; end if;
 return new;
end $$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_block_unfinished_call_activity() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 -- Lock conversation to serialize with opening/completing a call.
 if new.activity_type in ('phone_call','zoom_meeting') and (exists(select 1 from public.crm_commercial_cases where conversation_id=new.conversation_id) or exists(select 1 from public.crm_commercial_form_cases where conversation_id=new.conversation_id)) then raise exception 'use commercial call workflow'; end if;
 perform 1 from public.crm_conversations where id=new.conversation_id for update;
 if exists(select 1 from public.crm_commercial_team_calls where conversation_id=new.conversation_id and status='pending')
 and (nullif(btrim(coalesce(new.next_step,'')),'') is not null or new.follow_up_at is not null) then raise exception 'call summary required'; end if;
 return new;
end $$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_case_assign(p_actor uuid,p_superadmin boolean,p_case uuid,p_advisor uuid,p_version bigint) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_case public.crm_commercial_cases%rowtype; v_conversation uuid; v_manager constant uuid:='7225442b-defd-42c1-a5a2-b9c1c339fa69';
begin
 if p_actor is null or not public.crm_commercial_team_manage(p_actor,p_superadmin) then raise exception 'not authorized'; end if;
 if p_version is null then raise exception 'version required'; end if;
 if p_advisor is distinct from v_manager then
  perform 1 from public.crm_commercial_advisors where user_id=p_advisor and active for update;
  if not found then raise exception 'advisor unavailable'; end if;
 end if;
 select conversation_id into v_conversation from public.crm_commercial_cases where id=p_case;
 if v_conversation is null then raise exception 'case unavailable'; end if;
 perform 1 from public.crm_conversations where id=v_conversation for update;
 select * into v_case from public.crm_commercial_cases where id=p_case for update;
 if v_case.status not in ('open','suspended') or not exists (select 1 from public.crm_conversations where id=v_conversation and source_channel='whatsapp' and origin='whatsapp:1376102838911694' and test_hidden_at is null) then raise exception 'case unavailable'; end if;
 if v_case.assignment_version<>p_version then raise exception 'assignment conflict'; end if;
 if exists(select 1 from public.crm_commercial_case_send_attempts where case_id=p_case and status in ('reserved','dispatching','uncertain')) then raise exception 'pending send'; end if;
 update public.crm_commercial_cases set assigned_user_id=p_advisor,assignment_version=assignment_version+1 where id=p_case returning * into v_case;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'case_assigned',p_case,jsonb_build_object('assigned_user_id',p_advisor,'version',v_case.assignment_version));
 return jsonb_build_object('id',v_case.id,'assignedAdvisorId',v_case.assigned_user_id,'assignmentVersion',v_case.assignment_version);
end $$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_case_check_conversation() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
 if tg_op='UPDATE' and new.conversation_id<>old.conversation_id then
   raise exception 'commercial case conversation is immutable';
 end if;
 if not exists (select 1 from public.crm_conversations c where c.id=new.conversation_id and c.source_channel='whatsapp') then
   raise exception 'commercial cases require WhatsApp';
 end if;
 return new;
end $$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_case_check_membership() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
 if tg_table_name='crm_commercial_case_inbound' then
   if not exists (select 1 from public.crm_inbound_events e where e.id=new.inbound_event_id and e.conversation_id=new.conversation_id and e.source_channel='whatsapp') then
     raise exception 'commercial case inbound does not belong to WhatsApp conversation';
   end if;
 else
   if not exists (select 1 from public.crm_replies r where r.id=new.reply_id and r.conversation_id=new.conversation_id) then
     raise exception 'commercial case reply does not belong to conversation';
   end if;
 end if;
 if not exists (select 1 from public.crm_conversations c where c.id=new.conversation_id and c.source_channel='whatsapp') then
   raise exception 'commercial cases require WhatsApp';
 end if;
 return new;
end $$;

-- SOURCE sql/migrations/20261026030000_commercial_closure_outcome.sql

create or replace function public.crm_commercial_closure_guard() returns trigger language plpgsql set search_path=pg_catalog,public as $$
declare requested text:=nullif(current_setting('padbol.commercial_closure_outcome',true),'');
begin
 if new.progress_state='cerrado' then
  if requested is not null then
   if requested not in ('venta_concretada','no_avanzo') then raise exception 'closure outcome invalid';end if;
   new.closure_outcome:=requested;
  end if;
  if old.progress_state is distinct from 'cerrado' and new.closure_outcome is null then raise exception 'closure outcome required';end if;
  if old.progress_state='cerrado' and old.closure_outcome is not null and new.closure_outcome is null then raise exception 'closure outcome required';end if;
 else new.closure_outcome:=null;
 end if;
 return new;
end$$;

-- SOURCE sql/migrations/20261028190000_crm_commercial_email_triage.sql

create or replace function public.crm_commercial_email_triage_immutable() returns trigger
language plpgsql set search_path=pg_catalog,public as $$begin raise exception 'COMMERCIAL_EMAIL_TRIAGE_IMMUTABLE';end$$;

-- SOURCE sql/20261103214500_crm_manual_lead_origin.sql

create or replace function public.crm_commercial_form_is_allowed(p_conversation uuid)
returns boolean
language sql
stable
set search_path to 'pg_catalog', 'public'
as $function$
 select exists(
  select 1 from public.crm_conversations c
  where c.id=p_conversation
    and c.source_channel='email'
    and c.test_hidden_at is null
    and c.email_return_linked_to is null
    and (
      (
        c.origin = any(array[
          'manual',
          'manual_contact',
          'web_form:Consulta Padbol · Quiero una cancha Padbol',
          'web_form:Consulta Padbol · Quiero sumar Padbol a mi club',
          'web_form:Consulta Padbol · Quiero abrir un Punto Padbol exclusivo',
          'web_form:Consulta Padbol · Quiero representar Padbol en mi ciudad o región',
          'web_form:Consulta Padbol · Quiero representar Padbol en mi país',
          'web_form:Consulta Padbol · Otra consulta',
          'web_form:solicitud_licencia',
          'web_form:dev_padbol_contacto_business'
        ])
        and coalesce(c.qualification_data#>>'{routing,workflow}','commercial_lead')='commercial_lead'
        and coalesce(c.qualification_data#>>'{form_submission,fields,workflow}','commercial_lead')='commercial_lead'
      )
      or (
        c.origin='institutional_email'
        and exists(select 1 from public.crm_commercial_email_triage t where t.conversation_id=c.id)
      )
    )
 )
$function$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_form_assign(p_actor uuid,p_superadmin boolean,p_conversation uuid,p_advisor uuid,p_version bigint) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_case public.crm_commercial_form_cases%rowtype; v_manager constant uuid:='7225442b-defd-42c1-a5a2-b9c1c339fa69';
begin
 if p_actor is null or not public.crm_commercial_team_manage(p_actor,p_superadmin) then raise exception 'not authorized'; end if;
 if p_version is null then raise exception 'version required'; end if;
 if p_advisor is distinct from v_manager then
  perform 1 from public.crm_commercial_advisors where user_id=p_advisor and active for update;
  if not found then raise exception 'advisor unavailable'; end if;
 end if;
 perform 1 from public.crm_conversations where id=p_conversation for update;
 select * into v_case from public.crm_commercial_form_cases where conversation_id=p_conversation for update;
 if not found or not public.crm_commercial_form_is_allowed(p_conversation) then raise exception 'case unavailable'; end if;
 if v_case.assignment_version<>p_version then raise exception 'assignment conflict'; end if;
 -- Existing email reply pipeline must serialize with this lock before enabling assignment.
 if exists(select 1 from public.crm_replies where conversation_id=p_conversation and status='pending') then raise exception 'pending send'; end if;
 update public.crm_commercial_form_cases set assigned_user_id=p_advisor,assignment_version=assignment_version+1 where conversation_id=p_conversation returning * into v_case;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details) values(p_actor,'form_assigned',p_conversation,jsonb_build_object('assigned_user_id',p_advisor,'version',v_case.assignment_version));
 return jsonb_build_object('id',v_case.conversation_id,'assignedAdvisorId',v_case.assigned_user_id,'assignmentVersion',v_case.assignment_version);
end $$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_team_case_allowed(p_actor uuid,p_superadmin boolean,p_assigned uuid) returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select p_actor is not null and (public.crm_commercial_team_manage(p_actor,p_superadmin)
  or exists(select 1 from public.crm_commercial_advisors a join auth.users u on u.id=a.user_id
    where a.user_id=p_actor and a.user_id=p_assigned and a.active and u.email_confirmed_at is not null and lower(u.email)=a.email))
$$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_activity(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_body text) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_assigned uuid;v_id uuid;v_conversation uuid;
begin
 if p_actor is null or p_type not in ('whatsapp','form') or length(btrim(coalesce(p_body,''))) not between 1 and 2000 then raise exception 'activity unavailable'; end if;
 perform 1 from public.crm_commercial_advisors where user_id=p_actor for update;
 if p_type='whatsapp' then
  select conversation_id into v_conversation from public.crm_commercial_cases where id=p_case;
  perform 1 from public.crm_conversations where id=v_conversation for update;
  select assigned_user_id into v_assigned from public.crm_commercial_cases where id=p_case and conversation_id=v_conversation and status in ('open','suspended') and exists(select 1 from public.crm_conversations where id=v_conversation and source_channel='whatsapp' and origin='whatsapp:1376102838911694' and test_hidden_at is null) for update;
 else
  perform 1 from public.crm_conversations where id=p_case for update;
  select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update;
 end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'activity unavailable'; end if;
 insert into public.crm_commercial_team_activities(case_type,case_id,actor_id,body) values(p_type,p_case,p_actor,btrim(p_body)) returning id into v_id;
 return jsonb_build_object('id',v_id);
end $$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_activity_list(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'body',a.body,'actorId',a.actor_id,'createdAt',a.created_at) order by a.created_at,a.id),'[]'::jsonb)
 from public.crm_commercial_team_activities a where a.case_type=p_type and a.case_id=p_case
 and ((p_type='whatsapp' and exists(select 1 from public.crm_commercial_cases c join public.crm_conversations conv on conv.id=c.conversation_id
 where c.id=p_case and c.status in ('open','suspended') and conv.source_channel='whatsapp' and conv.origin='whatsapp:1376102838911694' and conv.test_hidden_at is null and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,c.assigned_user_id)))
 or (p_type='form' and exists(select 1 from public.crm_commercial_form_cases f where f.conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,f.assigned_user_id))))
$$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_team_advisors_list(p_actor uuid,p_superadmin boolean) returns jsonb
language plpgsql stable set search_path=pg_catalog,public as $$
begin
 if p_actor is null or not public.crm_commercial_team_manage(p_actor,p_superadmin) then raise exception 'not authorized'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',x.user_id,'name',x.name,'email',x.email,'active',x.active,'status',x.status,'role',x.role) order by x.email) from (
 select a.user_id,a.email as name,a.email,a.active,case when a.active then 'active' else 'inactive' end as status,'advisor' as role from public.crm_commercial_advisors a
 union all select u.id,'Nico',lower(u.email),true,'active','manager' from auth.users u where u.id='7225442b-defd-42c1-a5a2-b9c1c339fa69' and lower(u.email)='sm@padbol.com' and u.email_confirmed_at is not null and not exists(select 1 from public.crm_commercial_advisors a where a.user_id=u.id)
 ) x),'[]'::jsonb);
end $$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_call_complete(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_call uuid,p_situation text,p_discussed text,p_distinguishing text) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_assigned uuid;v_conversation uuid;
begin
 if p_actor is null or p_type not in ('whatsapp','form') or length(btrim(coalesce(p_situation,''))) not between 3 and 2000 or length(btrim(coalesce(p_discussed,''))) not between 3 and 2000 or length(btrim(coalesce(p_distinguishing,''))) not between 3 and 2000 then raise exception 'call summary required'; end if;
 perform 1 from public.crm_commercial_advisors where user_id=p_actor for update;
 if p_type='whatsapp' then select conversation_id into v_conversation from public.crm_commercial_cases where id=p_case; else v_conversation:=p_case; end if;
 perform 1 from public.crm_conversations where id=v_conversation for update;
 if p_type='whatsapp' then
  select assigned_user_id into v_assigned from public.crm_commercial_cases where id=p_case and conversation_id=v_conversation and status in ('open','suspended') and exists(select 1 from public.crm_conversations where id=v_conversation and source_channel='whatsapp' and origin='whatsapp:1376102838911694' and test_hidden_at is null) for update;
 else select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update; end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'call unavailable'; end if;
 update public.crm_commercial_team_calls set status='completed',situation=btrim(p_situation),discussed=btrim(p_discussed),distinguishing=btrim(p_distinguishing),completed_by=p_actor,completed_at=now()
 where id=p_call and case_type=p_type and case_id=p_case and conversation_id=v_conversation and status='pending';
 if not found then raise exception 'call unavailable'; end if;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id) values(p_actor,'call_completed',p_call);
 return jsonb_build_object('id',p_call,'status','completed');
end $$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_call_open(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_assigned uuid;v_conversation uuid;v_id uuid;
begin
 if p_actor is null or p_type not in ('whatsapp','form') then raise exception 'call unavailable'; end if;
 perform 1 from public.crm_commercial_advisors where user_id=p_actor for update;
 if p_type='whatsapp' then select conversation_id into v_conversation from public.crm_commercial_cases where id=p_case;
 else v_conversation:=p_case; end if;
 perform 1 from public.crm_conversations where id=v_conversation for update;
 if p_type='whatsapp' then
  select assigned_user_id into v_assigned from public.crm_commercial_cases where id=p_case and conversation_id=v_conversation and status in ('open','suspended') and exists(select 1 from public.crm_conversations where id=v_conversation and source_channel='whatsapp' and origin='whatsapp:1376102838911694' and test_hidden_at is null) for update;
 else select assigned_user_id into v_assigned from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update; end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'call unavailable'; end if;
 insert into public.crm_commercial_team_calls(case_type,case_id,conversation_id,opened_by) values(p_type,p_case,v_conversation,p_actor) returning id into v_id;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id) values(p_actor,'call_opened',v_id);
 return jsonb_build_object('id',v_id,'status','pending');
end $$;

-- SOURCE sql/20261104113000_crm_commercial_history_author.sql

create or replace function public.crm_commercial_team_calls_list(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',calls.id,'status',calls.status,'situation',calls.situation,'discussed',calls.discussed,
   'distinguishing',calls.distinguishing,'createdAt',calls.created_at,'completedAt',calls.completed_at,
   'openedBy',calls.opened_by,'completedBy',calls.completed_by
 ) order by calls.created_at desc),'[]'::jsonb)
 from public.crm_commercial_team_calls calls where calls.case_type=p_type and calls.case_id=p_case and
 ((p_type='whatsapp' and exists(select 1 from public.crm_commercial_cases c join public.crm_conversations cv on cv.id=c.conversation_id where c.id=p_case and c.conversation_id=calls.conversation_id and cv.source_channel='whatsapp' and cv.origin='whatsapp:1376102838911694' and cv.test_hidden_at is null and c.status in ('open','suspended') and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,c.assigned_user_id)))
 or (p_type='form' and exists(select 1 from public.crm_commercial_form_cases f where f.conversation_id=p_case and f.conversation_id=calls.conversation_id and public.crm_commercial_form_is_allowed(p_case) and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,f.assigned_user_id))))
$$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_case_list(p_actor uuid,p_superadmin boolean) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'status',c.status,'version',c.assignment_version,'progressState',c.progress_state,'nextStep',c.commercial_next_step,
  'assignedAdvisor',jsonb_build_object('id',c.assigned_user_id,'name',coalesce(a.email,'Nico')),
  'contact',jsonb_build_object('name',contact.nombre,'phone',contact.phone_normalized),
  'lastMessageAt',(select max(e.received_at) from public.crm_commercial_case_inbound m
    join public.crm_inbound_events e on e.id=m.inbound_event_id and e.conversation_id=c.conversation_id
    where m.case_id=c.id and m.conversation_id=c.conversation_id)) order by c.created_at desc),'[]'::jsonb)
 from public.crm_commercial_cases c join public.crm_conversations conv on conv.id=c.conversation_id
 join public.crm_contacts contact on contact.id=conv.contact_id
 left join public.crm_commercial_advisors a on a.user_id=c.assigned_user_id
 where c.status in ('open','suspended') and conv.source_channel='whatsapp' and conv.origin='whatsapp:1376102838911694' and conv.test_hidden_at is null
 and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,c.assigned_user_id)
$$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_case_read(p_actor uuid,p_superadmin boolean,p_case uuid) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select jsonb_build_object('id',c.id,'status',c.status,'version',c.assignment_version,
   'assignedAdvisor',jsonb_build_object('id',c.assigned_user_id,'name',coalesce(a.email,'Nico')),
   'contact',jsonb_build_object('name',contact.nombre,'phone',contact.phone_normalized),
   'inbound',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'body',e.body,'received_at',e.received_at,'hasMedia',exists(select 1 from public.whatsapp_inbound_messages w join public.whatsapp_tenant_channels ch on ch.id=w.channel_id and ch.tenant_id=w.tenant_id and ch.meta_phone_number_id='1376102838911694' where w.provider_message_id=e.source_ref and w.meta_media_id ~ '^[0-9]{1,100}$' and w.meta_media_type in ('image','video','document','sticker'))) order by e.received_at,e.id)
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

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_team_form_list(p_actor uuid,p_superadmin boolean) returns jsonb language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'channel','form','status',c.estado,'version',f.assignment_version,'progressState',f.progress_state,'nextStep',f.commercial_next_step,
  'assignedAdvisor',jsonb_build_object('id',f.assigned_user_id,'name',coalesce(a.email,'Nico')),
  'contact',jsonb_build_object('name',contact.nombre,'email',contact.email_normalized,'phone',contact.phone_normalized),
  'lastMessageAt',c.received_at) order by c.received_at desc),'[]'::jsonb)
 from public.crm_commercial_form_cases f join public.crm_conversations c on c.id=f.conversation_id
 join public.crm_contacts contact on contact.id=c.contact_id left join public.crm_commercial_advisors a on a.user_id=f.assigned_user_id
 where public.crm_commercial_form_is_allowed(c.id) and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,f.assigned_user_id)
$$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_team_form_read(p_actor uuid,p_superadmin boolean,p_id uuid) returns jsonb language sql stable set search_path=pg_catalog,public as $$
 select jsonb_build_object('id',c.id,'channel','form','status',c.estado,'version',f.assignment_version,'progressState',f.progress_state,'nextStep',f.commercial_next_step,
  'assignedAdvisor',jsonb_build_object('id',f.assigned_user_id,'name',coalesce(a.email,'Nico')),
  'contact',jsonb_build_object('name',contact.nombre,'email',contact.email_normalized,'phone',contact.phone_normalized),
  'subject',c.subject,'body',c.inbound_body,'received_at',c.received_at,
  'fields',c.qualification_data#>'{form_submission,fields}',
  'replies',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'body',r.body,'status',r.status,'created_at',r.created_at) order by r.created_at,r.id) from public.crm_replies r where r.conversation_id=c.id),'[]'::jsonb),
  'activities',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'type',a.activity_type,'summary',a.summary,'outcome',a.outcome,'next_step',a.next_step,'follow_up_at',a.follow_up_at,'author',a.author,'created_at',a.created_at) order by a.created_at,a.id) from public.crm_activities a where a.conversation_id=c.id),'[]'::jsonb))
 from public.crm_commercial_form_cases f join public.crm_conversations c on c.id=f.conversation_id
 join public.crm_contacts contact on contact.id=c.contact_id left join public.crm_commercial_advisors a on a.user_id=f.assigned_user_id
 where c.id=p_id and public.crm_commercial_form_is_allowed(c.id) and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,f.assigned_user_id)
$$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_progress(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_version bigint,p_state text,p_next text) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_conv uuid;v_assigned uuid;v_version bigint;
begin
 if p_actor is null or p_type not in ('whatsapp','form') or p_state not in ('nuevo','en_atencion','en_espera','cerrado') or length(coalesce(p_next,''))>2000 or p_version is null or p_version<0 then raise exception 'progress invalid'; end if;
 perform 1 from public.crm_commercial_advisors where user_id=p_actor for update;
 if p_type='whatsapp' then select conversation_id into v_conv from public.crm_commercial_cases where id=p_case; else v_conv:=p_case; end if;
 perform 1 from public.crm_conversations where id=v_conv and test_hidden_at is null for update;
 if not found then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then select assigned_user_id,assignment_version into v_assigned,v_version from public.crm_commercial_cases where id=p_case and conversation_id=v_conv and status in ('open','suspended') for update;
 else select assigned_user_id,assignment_version into v_assigned,v_version from public.crm_commercial_form_cases where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case) for update; end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 if v_version<>p_version then raise exception 'assignment conflict'; end if;
 if exists(select 1 from public.crm_commercial_team_calls where conversation_id=v_conv and status='pending') then raise exception 'call summary required'; end if;
 if p_state='cerrado' and (exists(select 1 from public.crm_replies where conversation_id=v_conv and status='pending') or (p_type='whatsapp' and exists(select 1 from public.crm_commercial_case_send_attempts where case_id=p_case and status in ('reserved','dispatching','uncertain'))) or (p_type='form' and exists(select 1 from public.crm_commercial_form_send_attempts where conversation_id=p_case and status in ('reserved','dispatching','uncertain')))) then raise exception 'pending send'; end if;
 if p_type='whatsapp' then update public.crm_commercial_cases set progress_state=p_state,commercial_next_step=nullif(btrim(coalesce(p_next,'')),''),assignment_version=assignment_version+1 where id=p_case;
 else update public.crm_commercial_form_cases set progress_state=p_state,commercial_next_step=nullif(btrim(coalesce(p_next,'')),''),assignment_version=assignment_version+1 where conversation_id=p_case; end if;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id) values(p_actor,'progress_updated',p_case);
 return jsonb_build_object('id',p_case,'progressState',p_state,'nextStep',nullif(btrim(coalesce(p_next,'')),''),'version',v_version+1);
end $$;

-- SOURCE sql/migrations/20261025203000_commercial_next_contact.sql

create or replace function public.crm_commercial_team_progress_scheduled(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_version bigint,p_state text,p_next text,p_next_contact_at timestamptz,p_reminder_hours integer[] default array[24,8]) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_result jsonb; v_date timestamptz; v_hours integer[];
begin
 if p_reminder_hours is null or cardinality(p_reminder_hours) not between 1 and 5 or array_position(p_reminder_hours,null) is not null or not (1<=all(p_reminder_hours) and 720>=all(p_reminder_hours)) or cardinality(p_reminder_hours)<>(select count(distinct n) from unnest(p_reminder_hours) n) or (p_next_contact_at is not null and not isfinite(p_next_contact_at)) then raise exception 'schedule invalid'; end if;
 if p_state<>'cerrado' and p_next_contact_at is not null and p_next_contact_at<=statement_timestamp() then raise exception 'schedule invalid'; end if;
 -- Existing function holds the conversation/case locks and enforces assignment version,
 -- actor scope, unfinished-call summary and pending-message guards in this transaction.
 select array_agg(n order by n desc) into v_hours from unnest(p_reminder_hours) n;
 v_result:=public.crm_commercial_team_progress(p_actor,p_superadmin,p_type,p_case,p_version,p_state,p_next);
 v_date:=case when p_state='cerrado' then null else p_next_contact_at end;
 if p_type='whatsapp' then update public.crm_commercial_cases set next_contact_at=v_date,reminder_hours=v_hours where id=p_case;
 else update public.crm_commercial_form_cases set next_contact_at=v_date,reminder_hours=v_hours where conversation_id=p_case; end if;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details)
 values(p_actor,'next_contact_updated',p_case,jsonb_build_object('case_type',p_type,'next_contact_at',v_date,'reminder_hours',v_hours,'version',v_result->'version'));
 return v_result||jsonb_build_object('nextContactAt',v_date,'reminderHours',v_hours);
end $$;

-- SOURCE sql/migrations/20261026030000_commercial_closure_outcome.sql

create or replace function public.crm_commercial_team_progress_outcome(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid,p_version bigint,p_state text,p_next text,p_next_contact_at timestamptz,p_reminder_hours integer[],p_outcome text,p_update_schedule boolean default true) returns jsonb language plpgsql set search_path=pg_catalog,public as $$
declare result jsonb;outcome text;previous text:=current_setting('padbol.commercial_closure_outcome',true);
begin
 if p_outcome is not null and (p_outcome not in ('venta_concretada','no_avanzo') or p_state<>'cerrado') then raise exception 'closure outcome invalid';end if;
 perform set_config('padbol.commercial_closure_outcome',coalesce(p_outcome,''),true);
 if p_update_schedule or p_state='cerrado' then result:=public.crm_commercial_team_progress_scheduled(p_actor,p_superadmin,p_type,p_case,p_version,p_state,p_next,p_next_contact_at,p_reminder_hours);
 else result:=public.crm_commercial_team_progress(p_actor,p_superadmin,p_type,p_case,p_version,p_state,p_next);end if;
 perform set_config('padbol.commercial_closure_outcome',coalesce(previous,''),true);
 if p_type='whatsapp' then select closure_outcome into outcome from public.crm_commercial_cases where id=p_case;
 else select closure_outcome into outcome from public.crm_commercial_form_cases where conversation_id=p_case;end if;
 insert into public.crm_commercial_team_audit(actor_id,action,subject_id,details)values(p_actor,'closure_outcome_recorded',p_case,jsonb_build_object('case_type',p_type,'outcome',outcome,'progress_state',p_state,'version',result->'version'));
 return result||jsonb_build_object('closureOutcome',outcome);
end$$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

create or replace function public.crm_commercial_team_role(p_actor uuid,p_superadmin boolean) returns text language sql stable set search_path=pg_catalog,public as $$
 select case when p_actor is null then 'none' when public.crm_commercial_team_manage(p_actor,p_superadmin) then 'manager'
 when exists(select 1 from public.crm_commercial_advisors a join auth.users u on u.id=a.user_id where a.user_id=p_actor and a.active and u.email_confirmed_at is not null and lower(u.email)=a.email) then 'advisor' else 'none' end
$$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_schedule_list(p_actor uuid,p_superadmin boolean) returns jsonb
language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'channel',x.channel,'conversationId',x.conversation_id,'nextContactAt',x.next_contact_at,'reminderHours',x.reminder_hours,'closureOutcome',x.closure_outcome)),'[]'::jsonb)
 from (
  select c.id,c.conversation_id,'whatsapp'::text channel,c.next_contact_at,c.reminder_hours,c.closure_outcome from public.crm_commercial_cases c
  join public.crm_conversations conv on conv.id=c.conversation_id
  where c.status in ('open','suspended') and conv.source_channel='whatsapp' and conv.origin='whatsapp:1376102838911694' and conv.test_hidden_at is null
  and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,c.assigned_user_id)
  union all
  select f.conversation_id,f.conversation_id,'form'::text,f.next_contact_at,f.reminder_hours,f.closure_outcome from public.crm_commercial_form_cases f
  where public.crm_commercial_form_is_allowed(f.conversation_id) and public.crm_commercial_team_case_allowed(p_actor,p_superadmin,f.assigned_user_id)
 ) x where p_actor is not null
$$;

-- SOURCE sql/migrations/20261026100000_commercial_visible_conversations.sql

create or replace function public.crm_commercial_team_schedule_read(p_actor uuid,p_superadmin boolean,p_type text,p_case uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog,public as $$
declare v_assigned uuid; v_date timestamptz; v_hours integer[];v_outcome text;
begin
 if p_actor is null or p_type not in ('form','whatsapp') then raise exception 'case unavailable'; end if;
 if p_type='whatsapp' then
  select c.assigned_user_id,c.next_contact_at,c.reminder_hours,c.closure_outcome into v_assigned,v_date,v_hours,v_outcome from public.crm_commercial_cases c
  join public.crm_conversations conv on conv.id=c.conversation_id
  where c.id=p_case and c.status in ('open','suspended') and conv.source_channel='whatsapp' and conv.origin='whatsapp:1376102838911694' and conv.test_hidden_at is null;
 else
  select assigned_user_id,next_contact_at,reminder_hours,closure_outcome into v_assigned,v_date,v_hours,v_outcome from public.crm_commercial_form_cases
  where conversation_id=p_case and public.crm_commercial_form_is_allowed(p_case);
 end if;
 if v_assigned is null or not public.crm_commercial_team_case_allowed(p_actor,p_superadmin,v_assigned) then raise exception 'case unavailable'; end if;
 return jsonb_build_object('nextContactAt',v_date,'reminderHours',v_hours,'closureOutcome',v_outcome);
end $$;

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

drop trigger if exists crm_commercial_case_conversation_check on public.crm_commercial_cases;
create trigger crm_commercial_case_conversation_check before insert or update on public.crm_commercial_cases for each row execute function public.crm_commercial_case_check_conversation();

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

drop trigger if exists crm_commercial_case_inbound_check on public.crm_commercial_case_inbound;
create trigger crm_commercial_case_inbound_check before insert or update on public.crm_commercial_case_inbound for each row execute function public.crm_commercial_case_check_membership();

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

drop trigger if exists crm_commercial_case_reply_check on public.crm_commercial_case_replies;
create trigger crm_commercial_case_reply_check before insert or update on public.crm_commercial_case_replies for each row execute function public.crm_commercial_case_check_membership();

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

drop trigger if exists crm_commercial_block_unfinished_call on public.crm_conversations;
create trigger crm_commercial_block_unfinished_call before update of estado,next_step on public.crm_conversations for each row execute function public.crm_commercial_block_unfinished_call();

-- SOURCE sql/20261024000000_crm_commercial_team_workspace.sql

drop trigger if exists crm_commercial_block_unfinished_call_activity on public.crm_activities;
create trigger crm_commercial_block_unfinished_call_activity before insert or update of next_step,follow_up_at on public.crm_activities for each row execute function public.crm_commercial_block_unfinished_call_activity();

-- SOURCE sql/migrations/20261026030000_commercial_closure_outcome.sql

drop trigger if exists crm_commercial_closure_guard on public.crm_commercial_cases;
create trigger crm_commercial_closure_guard before update of progress_state,closure_outcome on public.crm_commercial_cases for each row execute function public.crm_commercial_closure_guard();

-- SOURCE sql/migrations/20261026030000_commercial_closure_outcome.sql

drop trigger if exists crm_commercial_form_closure_guard on public.crm_commercial_form_cases;
create trigger crm_commercial_form_closure_guard before update of progress_state,closure_outcome on public.crm_commercial_form_cases for each row execute function public.crm_commercial_closure_guard();

-- SOURCE sql/migrations/20261028190000_crm_commercial_email_triage.sql

drop trigger if exists crm_commercial_email_triage_immutable on public.crm_commercial_email_triage;
create trigger crm_commercial_email_triage_immutable before update or delete on public.crm_commercial_email_triage for each row execute function public.crm_commercial_email_triage_immutable();

-- SOURCE sql/migrations/20261028190000_crm_commercial_email_triage.sql

drop trigger if exists crm_commercial_email_triage_audit_immutable on public.crm_commercial_email_triage_audit;
create trigger crm_commercial_email_triage_audit_immutable before update or delete on public.crm_commercial_email_triage_audit for each row execute function public.crm_commercial_email_triage_immutable();

alter table public.crm_commercial_advisor_requests enable row level security;

revoke all on public.crm_commercial_advisor_requests from public,anon,authenticated;

grant all on public.crm_commercial_advisor_requests to service_role;

alter table public.crm_commercial_advisors enable row level security;

revoke all on public.crm_commercial_advisors from public,anon,authenticated;

grant all on public.crm_commercial_advisors to service_role;

alter table public.crm_commercial_case_inbound enable row level security;

revoke all on public.crm_commercial_case_inbound from public,anon,authenticated;

grant all on public.crm_commercial_case_inbound to service_role;

alter table public.crm_commercial_case_replies enable row level security;

revoke all on public.crm_commercial_case_replies from public,anon,authenticated;

grant all on public.crm_commercial_case_replies to service_role;

alter table public.crm_commercial_case_send_attempts enable row level security;

revoke all on public.crm_commercial_case_send_attempts from public,anon,authenticated;

grant all on public.crm_commercial_case_send_attempts to service_role;

alter table public.crm_commercial_cases enable row level security;

revoke all on public.crm_commercial_cases from public,anon,authenticated;

grant all on public.crm_commercial_cases to service_role;

alter table public.crm_commercial_email_triage enable row level security;

revoke all on public.crm_commercial_email_triage from public,anon,authenticated,service_role;

grant select on public.crm_commercial_email_triage to service_role;

alter table public.crm_commercial_email_triage_audit enable row level security;

revoke all on public.crm_commercial_email_triage_audit from public,anon,authenticated,service_role;

grant select on public.crm_commercial_email_triage_audit to service_role;

alter table public.crm_commercial_form_cases enable row level security;

revoke all on public.crm_commercial_form_cases from public,anon,authenticated;

grant all on public.crm_commercial_form_cases to service_role;

alter table public.crm_commercial_form_send_attempts enable row level security;

revoke all on public.crm_commercial_form_send_attempts from public,anon,authenticated;

grant all on public.crm_commercial_form_send_attempts to service_role;

alter table public.crm_commercial_team_activities enable row level security;

revoke all on public.crm_commercial_team_activities from public,anon,authenticated;

grant all on public.crm_commercial_team_activities to service_role;

alter table public.crm_commercial_team_audit enable row level security;

revoke all on public.crm_commercial_team_audit from public,anon,authenticated;

grant all on public.crm_commercial_team_audit to service_role;

alter table public.crm_commercial_team_calls enable row level security;

revoke all on public.crm_commercial_team_calls from public,anon,authenticated;

grant all on public.crm_commercial_team_calls to service_role;

do $acl$ declare r record; begin for r in select p.oid::regprocedure sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('crm_commercial_advisor_request_json','crm_commercial_advisor_requests_list','crm_commercial_block_unfinished_call','crm_commercial_block_unfinished_call_activity','crm_commercial_case_assign','crm_commercial_case_check_conversation','crm_commercial_case_check_membership','crm_commercial_closure_guard','crm_commercial_email_triage_immutable','crm_commercial_form_assign','crm_commercial_form_is_allowed','crm_commercial_team_activity','crm_commercial_team_activity_list','crm_commercial_team_advisors_list','crm_commercial_team_call_complete','crm_commercial_team_call_open','crm_commercial_team_calls_list','crm_commercial_team_case_allowed','crm_commercial_team_case_list','crm_commercial_team_case_read','crm_commercial_team_form_list','crm_commercial_team_form_read','crm_commercial_team_manage','crm_commercial_team_progress','crm_commercial_team_progress_outcome','crm_commercial_team_progress_scheduled','crm_commercial_team_role','crm_commercial_team_schedule_list','crm_commercial_team_schedule_read') loop execute format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',r.sig); execute format('GRANT EXECUTE ON FUNCTION %s TO service_role',r.sig); end loop; end $acl$;

alter function public.crm_commercial_team_manage(uuid,boolean) owner to postgres;

alter function public.crm_commercial_team_manage(uuid,boolean) security definer;

alter function public.crm_commercial_team_manage(uuid,boolean) set search_path = pg_catalog, public;

alter function public.crm_commercial_team_role(uuid,boolean) owner to postgres;

alter function public.crm_commercial_team_role(uuid,boolean) security definer;

alter function public.crm_commercial_team_role(uuid,boolean) set search_path = pg_catalog, public;

alter function public.crm_commercial_team_case_allowed(uuid,boolean,uuid) owner to postgres;

alter function public.crm_commercial_team_case_allowed(uuid,boolean,uuid) security definer;

alter function public.crm_commercial_team_case_allowed(uuid,boolean,uuid) set search_path = pg_catalog, public;

alter function public.crm_commercial_team_advisors_list(uuid,boolean) owner to postgres;

alter function public.crm_commercial_team_advisors_list(uuid,boolean) security definer;

alter function public.crm_commercial_team_advisors_list(uuid,boolean) set search_path = pg_catalog, public;

grant usage,select on sequence public.crm_commercial_team_audit_id_seq to service_role;

notify pgrst, 'reload schema';

commit;
