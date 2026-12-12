-- * Reminders are leased while being sent, so overlapping runs never pick the same row.
-- * Tutors get a confirmation message when an appointment is confirmed or moved.
-- * Opting back in also restores vaccine booster reminders.
-- * Account lookup by email for the team and platform pages (service role only).

alter table public.reminders add column claimed_at timestamptz;

alter table public.reminders drop constraint reminders_check;
alter table public.reminders add constraint reminders_appointment_check
  check ((kind in ('appointment', 'appointment_confirmation')) = (appointment_id is not null));

alter table public.clinics add column notify_on_confirmation boolean not null default true;

-- A revived or cancelled reminder starts without a lease.
create or replace function public.reminders_reset_claim()
returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status then
    new.claimed_at := null;
  end if;
  return new;
end $$;
create trigger reminders_reset_claim before update of status on public.reminders
  for each row execute function public.reminders_reset_claim();

-- ---------------------------------------------------------------------------
-- Confirmations
-- ---------------------------------------------------------------------------
create or replace function public.appointments_schedule_reminders()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_channel public.notify_channel;
begin
  -- Also cancels a confirmation that was not sent yet, so quick successive changes send one message.
  perform public._schedule_appointment_reminders(new.id);

  if new.status = 'confirmed' and new.starts_at > now()
     and (select notify_on_confirmation from clinics where id = new.clinic_id) then
    foreach v_channel in array public._reminder_channels(new.clinic_id, new.tutor_id) loop
      -- Booked inside the WhatsApp chat: the assistant already confirmed it there.
      continue when tg_op = 'INSERT' and new.source = 'whatsapp' and v_channel = 'whatsapp';
      insert into reminders (clinic_id, kind, channel, tutor_id, appointment_id, send_at)
      values (new.clinic_id, 'appointment_confirmation', v_channel, new.tutor_id, new.id, clock_timestamp())
      on conflict (appointment_id, vaccination_id, channel, send_at) do nothing;
    end loop;
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Opt-in restores vaccine boosters too
-- ---------------------------------------------------------------------------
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
    -- Fires vaccinations_schedule_reminders. Boosters already notified are left alone.
    update vaccinations v set booster_due_on = v.booster_due_on
      from pets p
     where p.clinic_id = v.clinic_id and p.id = v.pet_id
       and p.clinic_id = new.clinic_id and p.tutor_id = new.id
       and v.booster_due_on >= current_date
       and not exists (select 1 from reminders r where r.vaccination_id = v.id and r.status = 'sent');
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------
create or replace function public.account_by_email(p_email text)
returns table (user_id uuid, memberships bigint, platform_admin boolean)
language sql stable security definer set search_path = public as $$
  select u.id,
         (select count(*) from public.clinic_members m where m.user_id = u.id),
         exists (select 1 from public.platform_admins a where a.user_id = u.id)
    from auth.users u
   where lower(u.email) = lower(p_email)
$$;
revoke all on function public.account_by_email(text) from public, anon, authenticated;
grant execute on function public.account_by_email(text) to service_role;
