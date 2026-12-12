-- Reminder and sync triggers. Run against a database with the migrations and seed applied:
--   docker exec -i <db-container> psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/reminder_triggers.sql
-- Everything runs in one transaction that is rolled back.
begin;

-- The seeded holidays could fall on the dates used below.
delete from availability_exceptions where clinic_id = 'c0000000-0000-4000-8000-000000000001';

-- Known settings, whatever was changed in the local dashboard.
update clinics set notify_on_confirmation = true, reminder_offsets_minutes = '{1440,120}' where id = 'c0000000-0000-4000-8000-000000000001';
update clinic_integrations set whatsapp_enabled = false, email_enabled = true where clinic_id = 'c0000000-0000-4000-8000-000000000001';
insert into clinic_integrations (clinic_id, sms_enabled) values ('c0000000-0000-4000-8000-000000000001', true)
  on conflict (clinic_id) do update set sms_enabled = true;

do $$
declare
  v_appt uuid;
  v_vacc uuid;
  n int;
  v_first timestamptz;
begin
  v_appt := (book_appointment('c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000002',
    'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000001',
    now() + interval '3 days', 'dashboard', 'confirmed', null, null)).id;

  -- 24h and 2h before, on email (tutor has an address) and SMS (enabled above).
  select count(*) into n from reminders where appointment_id = v_appt and kind = 'appointment' and status = 'pending';
  assert n = 4, format('expected 4 pending reminders after booking, got %s', n);

  -- A confirmation per channel, due right away.
  select count(*) into n from reminders
   where appointment_id = v_appt and kind = 'appointment_confirmation' and status = 'pending' and send_at <= clock_timestamp();
  assert n = 2, format('expected 2 confirmations, got %s', n);

  -- Reschedule moves them.
  select min(send_at) into v_first from reminders where appointment_id = v_appt and kind = 'appointment' and status = 'pending';
  update appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day',
    blocked_start = blocked_start + interval '1 day', blocked_end = blocked_end + interval '1 day' where id = v_appt;
  select count(*) into n from reminders where appointment_id = v_appt and kind = 'appointment' and status = 'pending' and send_at = v_first + interval '1 day';
  assert n = 2, format('expected the 24h reminders to move one day, got %s', n);

  -- ...and replaces the unsent confirmation instead of adding another.
  select count(*) into n from reminders where appointment_id = v_appt and kind = 'appointment_confirmation' and status = 'pending';
  assert n = 2, format('expected 2 confirmations after rescheduling, got %s', n);

  -- Cancelling cancels them; confirming again restores them.
  update appointments set status = 'cancelled' where id = v_appt;
  select count(*) into n from reminders where appointment_id = v_appt and kind = 'appointment' and status = 'pending';
  assert n = 0, 'cancelled appointment still has pending reminders';
  update appointments set status = 'confirmed' where id = v_appt;
  select count(*) into n from reminders where appointment_id = v_appt and kind = 'appointment' and status = 'pending';
  assert n = 4, format('expected 4 pending reminders after reconfirming, got %s', n);

  -- Opt-out cancels; opting back in reschedules upcoming appointments.
  update tutors set reminders_opt_out = true where id = 'b0000000-0000-4000-8000-000000000001';
  select count(*) into n from reminders where tutor_id = 'b0000000-0000-4000-8000-000000000001' and status = 'pending';
  assert n = 0, 'opted-out tutor still has pending reminders';
  update tutors set reminders_opt_out = false where id = 'b0000000-0000-4000-8000-000000000001';
  select count(*) into n from reminders where appointment_id = v_appt and kind = 'appointment' and status = 'pending';
  assert n = 4, format('expected reminders back after opting in, got %s', n);

  -- Vaccine booster: one reminder per channel, 7 days before at 10:00 clinic time.
  insert into vaccinations (clinic_id, pet_id, vaccine_name, applied_on, booster_due_on)
  values ('c0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000001', 'Antirrábica',
          current_date - 340, current_date + 30)
  returning id into v_vacc;
  select count(*) into n from reminders
   where vaccination_id = v_vacc and status = 'pending'
     and (send_at at time zone 'America/Sao_Paulo') = (current_date + 23) + time '10:00';
  assert n = 2, format('expected 2 booster reminders at 10:00 seven days before, got %s', n);

  -- Opting out and back in restores the booster.
  update tutors set reminders_opt_out = true where id = 'b0000000-0000-4000-8000-000000000001';
  update tutors set reminders_opt_out = false where id = 'b0000000-0000-4000-8000-000000000001';
  select count(*) into n from reminders where vaccination_id = v_vacc and status = 'pending';
  assert n = 2, format('expected booster reminders back after opting in, got %s', n);

  -- Clinics can turn confirmations off.
  update clinics set notify_on_confirmation = false where id = 'c0000000-0000-4000-8000-000000000001';
  update reminders set status = 'cancelled' where appointment_id = v_appt and kind = 'appointment_confirmation';
  update appointments set status = 'pending' where id = v_appt;
  update appointments set status = 'confirmed' where id = v_appt;
  select count(*) into n from reminders where appointment_id = v_appt and kind = 'appointment_confirmation' and status = 'pending';
  assert n = 0, 'confirmation scheduled although the clinic turned it off';

  -- Calendar changes flag the appointment for Google sync.
  update appointments set google_sync_needed = false where id = v_appt;
  update appointments set notes = 'Trazer exames' where id = v_appt;
  assert (select google_sync_needed from appointments where id = v_appt), 'notes change did not flag Google sync';

  raise notice 'reminder trigger tests passed';
end $$;

rollback;
