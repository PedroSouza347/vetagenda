-- Step 6: integrations support.
-- * Reminders are scheduled by triggers, so every write path (assistant, dashboard,
--   SQL functions) produces the same reminders. The app only sends them.
-- * Appointments carry a "needs Google sync" flag consumed by the calendar job.
-- * WhatsApp inbound message ids are recorded to make the webhook idempotent.

-- ---------------------------------------------------------------------------
-- WhatsApp webhook idempotency
-- ---------------------------------------------------------------------------
create table public.whatsapp_inbound_messages (
  message_id text primary key,
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  received_at timestamptz not null default now()
);
alter table public.whatsapp_inbound_messages enable row level security;
-- No policies: service role only.

-- ---------------------------------------------------------------------------
-- Google Calendar sync flag
-- ---------------------------------------------------------------------------
alter table public.appointments
  add column google_sync_needed boolean not null default true,
  add column google_synced_at timestamptz,
  -- Vet whose calendar holds google_event_id (the appointment may move to another vet).
  add column google_event_vet_id uuid;
create index appointments_google_sync_idx on public.appointments (clinic_id, vet_id) where google_sync_needed;

create or replace function public.appointments_mark_google_sync()
returns trigger language plpgsql as $$
begin
  if new.starts_at is distinct from old.starts_at
     or new.ends_at is distinct from old.ends_at
     or new.vet_id is distinct from old.vet_id
     or new.status is distinct from old.status
     or new.notes is distinct from old.notes then
    new.google_sync_needed := true;
  end if;
  return new;
end $$;

create trigger appointments_google_sync before update on public.appointments
  for each row execute function public.appointments_mark_google_sync();

-- ---------------------------------------------------------------------------
-- Reminder scheduling
-- ---------------------------------------------------------------------------

-- Channels a tutor can be reached on for a clinic, honoring opt-out and clinic settings.
create or replace function public._reminder_channels(p_clinic_id uuid, p_tutor_id uuid)
returns public.notify_channel[]
language sql stable security definer set search_path = public as $$
  select case when t.reminders_opt_out then '{}'::public.notify_channel[]
    else array_remove(array[
      case when coalesce(i.email_enabled, true) and t.email is not null then 'email'::public.notify_channel end,
      case when coalesce(i.sms_enabled, false) then 'sms'::public.notify_channel end,
      case when coalesce(i.whatsapp_enabled, false) and t.whatsapp_opt_in then 'whatsapp'::public.notify_channel end
    ], null) end
  from public.tutors t
  left join public.clinic_integrations i on i.clinic_id = t.clinic_id
  where t.clinic_id = p_clinic_id and t.id = p_tutor_id
$$;

-- (Re)builds the pending reminders of one appointment from its current state.
create or replace function public._schedule_appointment_reminders(p_appointment_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a record;
  v_offsets int[];
  v_offset int;
  v_channel public.notify_channel;
  v_send_at timestamptz;
begin
  update reminders set status = 'cancelled'
   where appointment_id = p_appointment_id and status = 'pending';

  select * into a from appointments where id = p_appointment_id;
  if not found or a.status not in ('pending', 'confirmed') then
    return;
  end if;

  select reminder_offsets_minutes into v_offsets from clinics where id = a.clinic_id;

  foreach v_offset in array coalesce(v_offsets, '{}') loop
    v_send_at := a.starts_at - make_interval(mins => v_offset);
    continue when v_send_at <= now();
    foreach v_channel in array public._reminder_channels(a.clinic_id, a.tutor_id) loop
      insert into reminders (clinic_id, kind, channel, tutor_id, appointment_id, send_at)
      values (a.clinic_id, 'appointment', v_channel, a.tutor_id, a.id, v_send_at)
      on conflict (appointment_id, vaccination_id, channel, send_at)
      do update set status = 'pending', attempts = 0, last_error = null, sent_at = null
        where reminders.status = 'cancelled';
    end loop;
  end loop;
end $$;

create or replace function public.appointments_schedule_reminders()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public._schedule_appointment_reminders(new.id);
  return null;
end $$;

create trigger appointments_reminders_insert after insert on public.appointments
  for each row execute function public.appointments_schedule_reminders();

create trigger appointments_reminders_update after update of starts_at, status, vet_id on public.appointments
  for each row
  when (old.starts_at is distinct from new.starts_at
        or old.status is distinct from new.status
        or old.vet_id is distinct from new.vet_id)
  execute function public.appointments_schedule_reminders();

-- Vaccine boosters: one reminder 7 days before the due date, at 10:00 clinic time.
create or replace function public.vaccinations_schedule_reminders()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_tz text;
  v_tutor uuid;
  v_send_at timestamptz;
  v_channel public.notify_channel;
begin
  update reminders set status = 'cancelled'
   where vaccination_id = new.id and status = 'pending';

  if new.booster_due_on is null then
    return null;
  end if;

  select c.timezone, p.tutor_id into v_tz, v_tutor
    from pets p join clinics c on c.id = p.clinic_id
   where p.clinic_id = new.clinic_id and p.id = new.pet_id;

  if new.booster_due_on < (now() at time zone v_tz)::date then
    return null; -- already overdue: the clinic follows up manually
  end if;

  v_send_at := greatest(((new.booster_due_on - 7) + time '10:00') at time zone v_tz, now());

  foreach v_channel in array public._reminder_channels(new.clinic_id, v_tutor) loop
    insert into reminders (clinic_id, kind, channel, tutor_id, vaccination_id, send_at)
    values (new.clinic_id, 'vaccine_booster', v_channel, v_tutor, new.id, v_send_at)
    on conflict (appointment_id, vaccination_id, channel, send_at)
    do update set status = 'pending', attempts = 0, last_error = null, sent_at = null
      where reminders.status = 'cancelled';
  end loop;
  return null;
end $$;

create trigger vaccinations_reminders after insert or update of booster_due_on on public.vaccinations
  for each row execute function public.vaccinations_schedule_reminders();

-- Opting out cancels everything still pending for that tutor; opting back in
-- reschedules reminders for their upcoming appointments.
create or replace function public.tutors_opt_out_reminders()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if new.reminders_opt_out and not old.reminders_opt_out then
    update reminders set status = 'cancelled'
     where clinic_id = new.clinic_id and tutor_id = new.id and status = 'pending';
  elsif old.reminders_opt_out and not new.reminders_opt_out then
    for v_id in
      select id from appointments
       where clinic_id = new.clinic_id and tutor_id = new.id
         and status in ('pending', 'confirmed') and starts_at > now()
    loop
      perform public._schedule_appointment_reminders(v_id);
    end loop;
  end if;
  return null;
end $$;

create trigger tutors_opt_out after update of reminders_opt_out on public.tutors
  for each row execute function public.tutors_opt_out_reminders();

revoke execute on function public._reminder_channels(uuid, uuid) from public, anon, authenticated;
revoke execute on function public._schedule_appointment_reminders(uuid) from public, anon, authenticated;

-- WhatsApp template names (not secret) for the admin settings page.
create or replace function public.get_whatsapp_templates(p_clinic_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select ci.whatsapp_templates
  from public.clinic_integrations ci
  where ci.clinic_id = p_clinic_id
    and public.has_clinic_role(p_clinic_id, '{clinic_admin}');
$$;
revoke all on function public.get_whatsapp_templates(uuid) from public, anon;
grant execute on function public.get_whatsapp_templates(uuid) to authenticated;
