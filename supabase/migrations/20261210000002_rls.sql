-- VetAgenda: Row Level Security.
--
-- Model:
--   * Dashboard users (authenticated) see only clinics they are members of.
--   * anon has no policies at all: tutors never query the database directly.
--     Public pages, the assistant and webhooks run on the server with the
--     service role and scope every query by clinic_id.
--   * Tables holding secrets (clinic_integrations, google_calendar_connections)
--     have RLS enabled and no policies: only the service role can read them.

-- ---------------------------------------------------------------------------
-- Helper functions (security definer so they can read membership tables
-- without recursive RLS evaluation).
-- ---------------------------------------------------------------------------
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid());
$$;

create or replace function public.clinic_role(p_clinic_id uuid) returns public.app_role
language sql stable security definer set search_path = public as $$
  select role from public.clinic_members
  where clinic_id = p_clinic_id and user_id = auth.uid();
$$;

create or replace function public.is_clinic_member(p_clinic_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.clinic_members
    where clinic_id = p_clinic_id and user_id = auth.uid()
  );
$$;

create or replace function public.has_clinic_role(p_clinic_id uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.clinic_members
    where clinic_id = p_clinic_id and user_id = auth.uid() and role = any (p_roles)
  );
$$;

-- Vet rows linked to the current user inside a clinic.
create or replace function public.is_own_vet(p_clinic_id uuid, p_vet_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.veterinarians
    where id = p_vet_id and clinic_id = p_clinic_id and user_id = auth.uid()
  );
$$;

revoke all on function public.is_platform_admin() from public, anon;
revoke all on function public.clinic_role(uuid) from public, anon;
revoke all on function public.is_clinic_member(uuid) from public, anon;
revoke all on function public.has_clinic_role(uuid, public.app_role[]) from public, anon;
revoke all on function public.is_own_vet(uuid, uuid) from public, anon;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.clinic_role(uuid) to authenticated;
grant execute on function public.is_clinic_member(uuid) to authenticated;
grant execute on function public.has_clinic_role(uuid, public.app_role[]) to authenticated;
grant execute on function public.is_own_vet(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere
-- ---------------------------------------------------------------------------
alter table public.clinics enable row level security;
alter table public.platform_admins enable row level security;
alter table public.clinic_members enable row level security;
alter table public.veterinarians enable row level security;
alter table public.services enable row level security;
alter table public.vet_services enable row level security;
alter table public.resources enable row level security;
alter table public.availability_rules enable row level security;
alter table public.availability_exceptions enable row level security;
alter table public.tutors enable row level security;
alter table public.pets enable row level security;
alter table public.vaccinations enable row level security;
alter table public.appointments enable row level security;
alter table public.hospitalizations enable row level security;
alter table public.clinic_integrations enable row level security;
alter table public.google_calendar_connections enable row level security;
alter table public.external_busy_blocks enable row level security;
alter table public.reminders enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_messages enable row level security;
alter table public.consents enable row level security;
alter table public.data_subject_requests enable row level security;

-- anon never touches tables directly.
revoke all on all tables in schema public from anon;

-- ---------------------------------------------------------------------------
-- Platform level
-- ---------------------------------------------------------------------------
create policy platform_admins_self on public.platform_admins
  for select to authenticated using (user_id = auth.uid());

create policy clinics_select on public.clinics
  for select to authenticated using (public.is_clinic_member(id) or public.is_platform_admin());
create policy clinics_update_admin on public.clinics
  for update to authenticated
  using (public.has_clinic_role(id, '{clinic_admin}') or public.is_platform_admin())
  with check (public.has_clinic_role(id, '{clinic_admin}') or public.is_platform_admin());
create policy clinics_insert_platform on public.clinics
  for insert to authenticated with check (public.is_platform_admin());
create policy clinics_delete_platform on public.clinics
  for delete to authenticated using (public.is_platform_admin());

-- Clinic admins cannot change subscription columns; only platform admins can.
create or replace function public.guard_clinic_subscription() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_platform_admin() and (
       new.subscription_plan is distinct from old.subscription_plan
    or new.subscription_status is distinct from old.subscription_status
    or new.active is distinct from old.active
    or new.slug is distinct from old.slug
  ) then
    raise exception 'subscription_fields_are_platform_managed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger clinics_guard_subscription before update on public.clinics
  for each row execute function public.guard_clinic_subscription();

create policy clinic_members_select on public.clinic_members
  for select to authenticated
  using (user_id = auth.uid() or public.has_clinic_role(clinic_id, '{clinic_admin}') or public.is_platform_admin());
create policy clinic_members_write on public.clinic_members
  for all to authenticated
  using (public.has_clinic_role(clinic_id, '{clinic_admin}') or public.is_platform_admin())
  with check (public.has_clinic_role(clinic_id, '{clinic_admin}') or public.is_platform_admin());

-- ---------------------------------------------------------------------------
-- Configuration tables: members read, clinic admins write.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'veterinarians', 'services', 'vet_services', 'resources',
    'availability_rules', 'availability_exceptions'
  ] loop
    execute format(
      'create policy %1$s_select on public.%1$s for select to authenticated using (public.is_clinic_member(clinic_id))', t);
    execute format(
      'create policy %1$s_write on public.%1$s for all to authenticated
         using (public.has_clinic_role(clinic_id, ''{clinic_admin}''))
         with check (public.has_clinic_role(clinic_id, ''{clinic_admin}''))', t);
  end loop;
end $$;

-- Vets can record their own time off.
create policy availability_exceptions_own_vet on public.availability_exceptions
  for all to authenticated
  using (vet_id is not null and public.is_own_vet(clinic_id, vet_id))
  with check (vet_id is not null and public.is_own_vet(clinic_id, vet_id));

-- ---------------------------------------------------------------------------
-- Tutors, pets, vaccinations: all members read and write, admins delete.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['tutors', 'pets', 'vaccinations'] loop
    execute format(
      'create policy %1$s_select on public.%1$s for select to authenticated using (public.is_clinic_member(clinic_id))', t);
    execute format(
      'create policy %1$s_insert on public.%1$s for insert to authenticated with check (public.is_clinic_member(clinic_id))', t);
    execute format(
      'create policy %1$s_update on public.%1$s for update to authenticated
         using (public.is_clinic_member(clinic_id)) with check (public.is_clinic_member(clinic_id))', t);
    execute format(
      'create policy %1$s_delete on public.%1$s for delete to authenticated
         using (public.has_clinic_role(clinic_id, ''{clinic_admin}''))', t);
  end loop;
end $$;

-- Only veterinarians (or admins) may set surgical clearance.
create or replace function public.guard_surgery_clearance() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new; -- service role / migrations
  end if;
  if (new.surgery_cleared_until is distinct from old.surgery_cleared_until
      or new.surgery_cleared_by is distinct from old.surgery_cleared_by) then
    if not (
      public.has_clinic_role(new.clinic_id, '{clinic_admin}')
      or (new.surgery_cleared_by is not null and public.is_own_vet(new.clinic_id, new.surgery_cleared_by))
      or (new.surgery_cleared_by is null and public.has_clinic_role(new.clinic_id, '{veterinarian}'))
    ) then
      raise exception 'only_veterinarians_can_clear_for_surgery' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger pets_guard_surgery_clearance before update on public.pets
  for each row execute function public.guard_surgery_clearance();

-- ---------------------------------------------------------------------------
-- Appointments
--   admin/staff: everything in the clinic
--   veterinarian: reads and updates own agenda
-- Inserts and time changes from the dashboard go through book_appointment /
-- reschedule_appointment (server side), but direct status updates are allowed.
-- ---------------------------------------------------------------------------
create policy appointments_select on public.appointments
  for select to authenticated using (
    public.has_clinic_role(clinic_id, '{clinic_admin,staff}')
    or public.is_own_vet(clinic_id, vet_id)
  );
create policy appointments_insert on public.appointments
  for insert to authenticated with check (
    public.has_clinic_role(clinic_id, '{clinic_admin,staff}')
    or public.is_own_vet(clinic_id, vet_id)
  );
create policy appointments_update on public.appointments
  for update to authenticated
  using (public.has_clinic_role(clinic_id, '{clinic_admin,staff}') or public.is_own_vet(clinic_id, vet_id))
  with check (public.has_clinic_role(clinic_id, '{clinic_admin,staff}') or public.is_own_vet(clinic_id, vet_id));
create policy appointments_delete on public.appointments
  for delete to authenticated using (public.has_clinic_role(clinic_id, '{clinic_admin}'));

-- ---------------------------------------------------------------------------
-- Hospitalizations: created and managed by clinic staff only.
-- ---------------------------------------------------------------------------
create policy hospitalizations_select on public.hospitalizations
  for select to authenticated using (public.is_clinic_member(clinic_id));
create policy hospitalizations_write on public.hospitalizations
  for all to authenticated
  using (public.is_clinic_member(clinic_id))
  with check (public.is_clinic_member(clinic_id) and created_by = auth.uid());

-- ---------------------------------------------------------------------------
-- External busy blocks: members read (calendar shading), service role writes.
-- ---------------------------------------------------------------------------
create policy external_busy_blocks_select on public.external_busy_blocks
  for select to authenticated using (public.is_clinic_member(clinic_id));

-- ---------------------------------------------------------------------------
-- Reminders, conversations, consents, LGPD requests: admins and staff read.
-- Writes come from the server (service role).
-- ---------------------------------------------------------------------------
create policy reminders_select on public.reminders
  for select to authenticated using (public.has_clinic_role(clinic_id, '{clinic_admin,staff}'));
create policy conversations_select on public.conversations
  for select to authenticated using (public.has_clinic_role(clinic_id, '{clinic_admin,staff}'));
create policy conversation_messages_select on public.conversation_messages
  for select to authenticated using (public.has_clinic_role(clinic_id, '{clinic_admin,staff}'));
create policy consents_select on public.consents
  for select to authenticated using (public.has_clinic_role(clinic_id, '{clinic_admin,staff}'));
create policy data_subject_requests_select on public.data_subject_requests
  for select to authenticated using (public.has_clinic_role(clinic_id, '{clinic_admin}'));

-- ---------------------------------------------------------------------------
-- Secret-bearing tables: no policies (service role only). Expose status through
-- a function that returns no secret material.
-- ---------------------------------------------------------------------------
create or replace function public.get_integration_status(p_clinic_id uuid)
returns table (
  whatsapp_enabled boolean,
  whatsapp_display_number text,
  whatsapp_connected boolean,
  email_enabled boolean,
  sms_enabled boolean
)
language sql stable security definer set search_path = public as $$
  select ci.whatsapp_enabled, ci.whatsapp_display_number,
         ci.whatsapp_access_token_enc is not null,
         ci.email_enabled, ci.sms_enabled
  from public.clinic_integrations ci
  where ci.clinic_id = p_clinic_id
    and public.has_clinic_role(p_clinic_id, '{clinic_admin}');
$$;

create or replace function public.get_calendar_connections(p_clinic_id uuid)
returns table (vet_id uuid, google_email text, status text, last_error text, last_synced_at timestamptz)
language sql stable security definer set search_path = public as $$
  select g.vet_id, g.google_email, g.status, g.last_error, g.last_synced_at
  from public.google_calendar_connections g
  where g.clinic_id = p_clinic_id
    and (public.has_clinic_role(p_clinic_id, '{clinic_admin}') or public.is_own_vet(p_clinic_id, g.vet_id));
$$;

revoke all on function public.get_integration_status(uuid) from public, anon;
revoke all on function public.get_calendar_connections(uuid) from public, anon;
grant execute on function public.get_integration_status(uuid) to authenticated;
grant execute on function public.get_calendar_connections(uuid) to authenticated;
