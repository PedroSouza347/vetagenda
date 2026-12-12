-- Closes gaps found by supabase/tests/tenant_isolation.sql. Signed-in users hold
-- the anon key and a JWT, so they can call the Supabase API without going
-- through the dashboard: the rules below must hold there too.

-- ---------------------------------------------------------------------------
-- Suspended clinics: members lose access to the data, not only the dashboard.
-- Every policy goes through these helpers.
-- ---------------------------------------------------------------------------
create or replace function public.is_clinic_member(p_clinic_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.clinic_members m join public.clinics c on c.id = m.clinic_id
    where m.clinic_id = p_clinic_id and m.user_id = auth.uid() and c.active
  );
$$;

create or replace function public.has_clinic_role(p_clinic_id uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.clinic_members m join public.clinics c on c.id = m.clinic_id
    where m.clinic_id = p_clinic_id and m.user_id = auth.uid() and m.role = any (p_roles) and c.active
  );
$$;

create or replace function public.is_own_vet(p_clinic_id uuid, p_vet_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.veterinarians v join public.clinics c on c.id = v.clinic_id
    where v.id = p_vet_id and v.clinic_id = p_clinic_id and v.user_id = auth.uid() and c.active
  );
$$;

-- Members still see the clinic row itself, so the app can tell them it is
-- suspended. clinic_role ignores the suspension on purpose.
drop policy clinics_select on public.clinics;
create policy clinics_select on public.clinics
  for select to authenticated
  using (public.clinic_role(id) is not null or public.is_platform_admin());

-- ---------------------------------------------------------------------------
-- Team membership: the server adds and removes logins after checking that the
-- account is not in use elsewhere. A clinic admin writing here directly could
-- pull another clinic's user into their own clinic.
-- ---------------------------------------------------------------------------
drop policy clinic_members_write on public.clinic_members;
create policy clinic_members_write on public.clinic_members
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

-- ---------------------------------------------------------------------------
-- Appointments: creating and moving happen only in book_appointment and
-- reschedule_appointment, which check surgery clearance, busy blocks and rooms.
-- Users may only change the status of an appointment that is still open.
-- ---------------------------------------------------------------------------
drop policy appointments_insert on public.appointments;
revoke insert, update on public.appointments from authenticated;
grant update (status) on public.appointments to authenticated;

create or replace function public.guard_appointment_status() returns trigger
language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null and old.status not in ('pending', 'confirmed') then
    raise exception 'appointment_is_closed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger appointments_guard_status before update of status on public.appointments
  for each row when (old.status is distinct from new.status)
  execute function public.guard_appointment_status();

-- Surgical clearance was only checked on update; a pet could be created cleared.
drop trigger pets_guard_surgery_clearance on public.pets;
create trigger pets_guard_surgery_clearance before insert or update on public.pets
  for each row execute function public.guard_surgery_clearance();

-- ---------------------------------------------------------------------------
-- Table privileges. RLS does not apply to TRUNCATE, and anon never queries the
-- database. The default privileges keep future tables the same way.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke truncate, references, trigger on tables from authenticated;
