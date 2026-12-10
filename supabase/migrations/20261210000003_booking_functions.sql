-- VetAgenda: atomic booking functions.
--
-- The exclusion constraints on appointments are the last line of defence
-- against double booking. These functions add, inside one transaction:
--   * a per-vet advisory lock, so checks against external busy blocks and
--     availability exceptions (which are not covered by the constraints) are
--     serialised with concurrent bookings for the same vet;
--   * room assignment from the pool of resources of the required type;
--   * business rules that must hold regardless of caller (surgery clearance,
--     hospitalization is never a time slot).
--
-- Error contract (SQLSTATE / message), mapped by the TypeScript repository:
--   23P01 slot_taken                     overlap with appointment, busy block, exception or no free room
--   P0001 surgery_requires_clearance     pet not cleared for surgery on that date
--   P0001 hospitalization_not_bookable   hospitalization services are not time slots
--   P0002 not_found                      service / vet / pet / tutor / appointment not in this clinic
--   P0001 invalid_status                 appointment cannot be changed in its current status
--
-- Working hours are validated by the availability engine before calling these
-- functions; staff may book outside working hours from the dashboard.

create or replace function public._vet_lock(p_vet_id uuid) returns void
language sql as $$
  select pg_advisory_xact_lock(hashtextextended('vet:' || p_vet_id::text, 0));
$$;

create or replace function public._assert_vet_free(
  p_clinic_id uuid, p_vet_id uuid, p_blocked tstzrange
) returns void
language plpgsql as $$
begin
  if exists (
    select 1 from public.external_busy_blocks b
    where b.vet_id = p_vet_id and tstzrange(b.starts_at, b.ends_at, '[)') && p_blocked
  ) then
    raise exception 'slot_taken' using errcode = '23P01', detail = 'external_busy_block';
  end if;

  if exists (
    select 1 from public.availability_exceptions e
    where e.clinic_id = p_clinic_id
      and e.kind = 'block'
      and (e.vet_id is null or e.vet_id = p_vet_id)
      and tstzrange(e.starts_at, e.ends_at, '[)') && p_blocked
  ) then
    raise exception 'slot_taken' using errcode = '23P01', detail = 'availability_exception';
  end if;
end $$;

create or replace function public._pick_resource(
  p_clinic_id uuid, p_type public.resource_type, p_blocked tstzrange,
  p_prefer uuid, p_exclude_appointment uuid
) returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  if p_type is null then
    return null;
  end if;

  select r.id into v_id
  from public.resources r
  where r.clinic_id = p_clinic_id and r.type = p_type and r.active
    and not exists (
      select 1 from public.appointments a
      where a.resource_id = r.id
        and a.status in ('pending', 'confirmed')
        and (p_exclude_appointment is null or a.id <> p_exclude_appointment)
        and tstzrange(a.blocked_start, a.blocked_end, '[)') && p_blocked
    )
  order by (r.id = p_prefer) desc nulls last, r.name
  limit 1;

  if v_id is null then
    raise exception 'slot_taken' using errcode = '23P01', detail = 'no_free_resource';
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- book_appointment
-- ---------------------------------------------------------------------------
create or replace function public.book_appointment(
  p_clinic_id uuid,
  p_vet_id uuid,
  p_service_id uuid,
  p_tutor_id uuid,
  p_pet_id uuid,
  p_starts_at timestamptz,
  p_source public.appointment_source,
  p_status public.appointment_status default 'pending',
  p_notes text default null,
  p_created_by uuid default null
) returns public.appointments
language plpgsql
set search_path = public
as $$
declare
  s public.services;
  p public.pets;
  v_ends timestamptz;
  v_blocked tstzrange;
  v_resource uuid;
  r public.appointments;
begin
  if p_status not in ('pending', 'confirmed') then
    raise exception 'invalid_status' using errcode = 'P0001';
  end if;

  select * into s from services where id = p_service_id and clinic_id = p_clinic_id and active;
  if not found then raise exception 'not_found' using errcode = 'P0002', detail = 'service'; end if;

  if s.category = 'hospitalization' then
    raise exception 'hospitalization_not_bookable' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from veterinarians v
    join vet_services vs on vs.vet_id = v.id and vs.service_id = s.id
    where v.id = p_vet_id and v.clinic_id = p_clinic_id and v.active
  ) then
    raise exception 'not_found' using errcode = 'P0002', detail = 'vet';
  end if;

  select * into p from pets where id = p_pet_id and clinic_id = p_clinic_id and tutor_id = p_tutor_id;
  if not found then raise exception 'not_found' using errcode = 'P0002', detail = 'pet'; end if;

  if s.category = 'surgery'
     and (p.surgery_cleared_until is null
          or p.surgery_cleared_until < (p_starts_at at time zone (select timezone from clinics where id = p_clinic_id))::date) then
    raise exception 'surgery_requires_clearance' using errcode = 'P0001';
  end if;

  v_ends := p_starts_at + make_interval(mins => s.duration_minutes);
  v_blocked := tstzrange(
    p_starts_at - make_interval(mins => s.buffer_before_minutes),
    v_ends + make_interval(mins => s.buffer_after_minutes),
    '[)'
  );

  perform _vet_lock(p_vet_id);
  perform _assert_vet_free(p_clinic_id, p_vet_id, v_blocked);
  v_resource := _pick_resource(p_clinic_id, s.resource_type, v_blocked, null, null);

  -- The exclusion constraints raise 23P01 if a concurrent transaction won.
  insert into appointments (
    clinic_id, vet_id, service_id, tutor_id, pet_id, resource_id,
    starts_at, ends_at, blocked_start, blocked_end, status, source, notes, created_by
  ) values (
    p_clinic_id, p_vet_id, p_service_id, p_tutor_id, p_pet_id, v_resource,
    p_starts_at, v_ends, lower(v_blocked), upper(v_blocked), p_status, p_source, p_notes, p_created_by
  ) returning * into r;

  return r;
end $$;

-- ---------------------------------------------------------------------------
-- reschedule_appointment (optionally to another vet)
-- ---------------------------------------------------------------------------
create or replace function public.reschedule_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_new_starts_at timestamptz,
  p_new_vet_id uuid default null
) returns public.appointments
language plpgsql
set search_path = public
as $$
declare
  a public.appointments;
  s public.services;
  v_vet uuid;
  v_ends timestamptz;
  v_blocked tstzrange;
  v_resource uuid;
  r public.appointments;
begin
  select * into a from appointments where id = p_appointment_id and clinic_id = p_clinic_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0002', detail = 'appointment'; end if;
  if a.status not in ('pending', 'confirmed') then
    raise exception 'invalid_status' using errcode = 'P0001';
  end if;

  select * into s from services where id = a.service_id;
  v_vet := coalesce(p_new_vet_id, a.vet_id);

  if v_vet <> a.vet_id and not exists (
    select 1 from veterinarians v
    join vet_services vs on vs.vet_id = v.id and vs.service_id = s.id
    where v.id = v_vet and v.clinic_id = p_clinic_id and v.active
  ) then
    raise exception 'not_found' using errcode = 'P0002', detail = 'vet';
  end if;

  if s.category = 'surgery' and not exists (
    select 1 from pets p
    where p.id = a.pet_id
      and p.surgery_cleared_until >= (p_new_starts_at at time zone (select timezone from clinics where id = p_clinic_id))::date
  ) then
    raise exception 'surgery_requires_clearance' using errcode = 'P0001';
  end if;

  v_ends := p_new_starts_at + make_interval(mins => s.duration_minutes);
  v_blocked := tstzrange(
    p_new_starts_at - make_interval(mins => s.buffer_before_minutes),
    v_ends + make_interval(mins => s.buffer_after_minutes),
    '[)'
  );

  perform _vet_lock(v_vet);
  perform _assert_vet_free(p_clinic_id, v_vet, v_blocked);
  v_resource := _pick_resource(p_clinic_id, s.resource_type, v_blocked, a.resource_id, a.id);

  update appointments set
    vet_id = v_vet,
    resource_id = v_resource,
    starts_at = p_new_starts_at,
    ends_at = v_ends,
    blocked_start = lower(v_blocked),
    blocked_end = upper(v_blocked)
  where id = a.id
  returning * into r;

  -- Pending reminders for the old time are no longer valid.
  update reminders set status = 'cancelled'
  where appointment_id = a.id and status = 'pending';

  return r;
end $$;

-- ---------------------------------------------------------------------------
-- cancel_appointment
-- ---------------------------------------------------------------------------
create or replace function public.cancel_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_reason text default null
) returns public.appointments
language plpgsql
set search_path = public
as $$
declare r public.appointments;
begin
  update appointments set
    status = 'cancelled',
    cancelled_at = now(),
    cancel_reason = p_reason
  where id = p_appointment_id and clinic_id = p_clinic_id and status in ('pending', 'confirmed')
  returning * into r;

  if not found then
    if exists (select 1 from appointments where id = p_appointment_id and clinic_id = p_clinic_id) then
      raise exception 'invalid_status' using errcode = 'P0001';
    end if;
    raise exception 'not_found' using errcode = 'P0002', detail = 'appointment';
  end if;

  update reminders set status = 'cancelled'
  where appointment_id = p_appointment_id and status = 'pending';

  return r;
end $$;

-- Only the server (service role) calls these functions. Dashboard actions call
-- them from server code after checking membership with the user's JWT.
revoke all on function public._vet_lock(uuid) from public, anon, authenticated;
revoke all on function public._assert_vet_free(uuid, uuid, tstzrange) from public, anon, authenticated;
revoke all on function public._pick_resource(uuid, public.resource_type, tstzrange, uuid, uuid) from public, anon, authenticated;
revoke all on function public.book_appointment(uuid, uuid, uuid, uuid, uuid, timestamptz, public.appointment_source, public.appointment_status, text, uuid) from public, anon, authenticated;
revoke all on function public.reschedule_appointment(uuid, uuid, timestamptz, uuid) from public, anon, authenticated;
revoke all on function public.cancel_appointment(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.book_appointment(uuid, uuid, uuid, uuid, uuid, timestamptz, public.appointment_source, public.appointment_status, text, uuid) to service_role;
grant execute on function public.reschedule_appointment(uuid, uuid, timestamptz, uuid) to service_role;
grant execute on function public.cancel_appointment(uuid, uuid, text) to service_role;
grant execute on function public._vet_lock(uuid) to service_role;
grant execute on function public._assert_vet_free(uuid, uuid, tstzrange) to service_role;
grant execute on function public._pick_resource(uuid, public.resource_type, tstzrange, uuid, uuid) to service_role;
