-- Tenant isolation and role limits, tested as a signed-in user calling the
-- Supabase API directly (without the dashboard in between).
-- Run against a database with the migrations and seed applied:
--   docker exec -i <db-container> psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/tenant_isolation.sql
-- Everything runs in one transaction that is rolled back. All failures are
-- listed before the script stops.
--
-- Clinic A is the seeded demo clinic; clinic B is created here.
begin;

create temp table failures (id int generated always as identity, message text) on commit drop;

-- Runs a statement as a user (null = anonymous visitor), undoes it, and returns
-- the number of rows it reached or 'denied'. Unexpected errors are returned as
-- text, so a typo in a test can never pass for a refusal.
create function pg_temp.attempt(p_user uuid, p_sql text) returns text
language plpgsql as $$
declare n bigint;
begin
  begin
    perform set_config('request.jwt.claims',
      case when p_user is null then '{"role":"anon"}'
           else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
    execute 'set local role ' || case when p_user is null then 'anon' else 'authenticated' end;
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'ZZ001', message = n::text;
  exception
    when sqlstate 'ZZ001' then return sqlerrm;          -- undoes the statement and the role
    when insufficient_privilege then return 'denied';   -- grants, policies and guards
    when others then return sqlstate || ' ' || sqlerrm;
  end;
end $$;

create function pg_temp.blocked(p_label text, p_user uuid, p_sql text) returns void
language plpgsql as $$
declare r text := pg_temp.attempt(p_user, p_sql);
begin
  if r not in ('denied', '0') then
    insert into failures (message) values (format('NOT BLOCKED: %s (%s)', p_label, r));
  end if;
end $$;

create function pg_temp.allowed(p_label text, p_user uuid, p_sql text) returns void
language plpgsql as $$
declare r text := pg_temp.attempt(p_user, p_sql);
begin
  if r !~ '^[1-9][0-9]*$' then
    insert into failures (message) values (format('SHOULD WORK: %s (%s)', p_label, r));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, aud, role) values
  ('aa000000-0000-4000-8000-00000000000a', 'staff.a@test.invalid', 'authenticated', 'authenticated'),
  ('aa000000-0000-4000-8000-00000000000b', 'vet.a@test.invalid',   'authenticated', 'authenticated'),
  ('bb000000-0000-4000-8000-00000000000a', 'admin.b@test.invalid', 'authenticated', 'authenticated'),
  ('bb000000-0000-4000-8000-00000000000b', 'staff.b@test.invalid', 'authenticated', 'authenticated'),
  ('bb000000-0000-4000-8000-00000000000c', 'vet.b@test.invalid',   'authenticated', 'authenticated');

insert into clinics (id, slug, name) values ('cb000000-0000-4000-8000-000000000001', 'isolation-b', 'Clinic B');
insert into clinic_members (clinic_id, user_id, role) values
  ('c0000000-0000-4000-8000-000000000001', 'aa000000-0000-4000-8000-00000000000a', 'staff'),
  ('c0000000-0000-4000-8000-000000000001', 'aa000000-0000-4000-8000-00000000000b', 'veterinarian'),
  ('cb000000-0000-4000-8000-000000000001', 'bb000000-0000-4000-8000-00000000000a', 'clinic_admin'),
  ('cb000000-0000-4000-8000-000000000001', 'bb000000-0000-4000-8000-00000000000b', 'staff'),
  ('cb000000-0000-4000-8000-000000000001', 'bb000000-0000-4000-8000-00000000000c', 'veterinarian');
-- The second seeded vet signs in as vet.a.
update veterinarians set user_id = 'aa000000-0000-4000-8000-00000000000b' where id = 'd0000000-0000-4000-8000-000000000002';
insert into veterinarians (id, clinic_id, name, user_id) values
  ('db000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000001', 'Vet B', 'bb000000-0000-4000-8000-00000000000c');

-- The seeded holidays could fall on the dates used below.
delete from availability_exceptions where clinic_id = 'c0000000-0000-4000-8000-000000000001';
insert into availability_exceptions (clinic_id, vet_id, kind, starts_at, ends_at)
values ('c0000000-0000-4000-8000-000000000001', null, 'block', now() + interval '60 days', now() + interval '61 days');

-- One appointment per vet of clinic A, plus a cancelled one.
create temp table appts on commit drop as
select 'ana' as label, (book_appointment('c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001',
  'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000001',
  now() + interval '40 days', 'dashboard', 'confirmed')).id
union all
select 'bruno', (book_appointment('c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000002',
  'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000001',
  now() + interval '41 days', 'dashboard', 'confirmed')).id
union all
select 'cancelled', (book_appointment('c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000002',
  'f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000001',
  now() + interval '42 days', 'dashboard', 'confirmed')).id;
do $$ begin
  perform cancel_appointment('c0000000-0000-4000-8000-000000000001', id) from appts where label = 'cancelled';
end $$;
grant select on appts to authenticated;

insert into hospitalizations (clinic_id, pet_id, tutor_id, bed_id, admitted_at, expected_discharge_at, created_by)
values ('c0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001',
  'e0000000-0000-4000-8000-000000000014', now() + interval '40 days', now() + interval '41 days', 'a0000000-0000-4000-8000-000000000001');
insert into google_calendar_connections (vet_id, clinic_id, refresh_token_enc)
values ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'secret')
on conflict (vet_id) do update set refresh_token_enc = 'secret';
insert into external_busy_blocks (clinic_id, vet_id, external_id, starts_at, ends_at)
values ('c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', 'isolation', now() + interval '50 days', now() + interval '51 days');
insert into conversations (id, clinic_id, channel) values ('ca000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'web_text');
insert into conversation_messages (clinic_id, conversation_id, role, content)
values ('c0000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001', 'user', 'oi');
insert into data_subject_requests (clinic_id, phone_e164, kind) values ('c0000000-0000-4000-8000-000000000001', '+5511988887777', 'export');
insert into whatsapp_inbound_messages (message_id, clinic_id) values ('isolation', 'c0000000-0000-4000-8000-000000000001');

-- ---------------------------------------------------------------------------
-- Every table, including ones added later
-- ---------------------------------------------------------------------------
do $$
declare
  t record;
  u record;
  n bigint;
  a constant text := quote_literal('c0000000-0000-4000-8000-000000000001');
begin
  for t in
    select c.relname, c.relrowsecurity,
           exists (select 1 from pg_attribute k where k.attrelid = c.oid and k.attname = 'clinic_id' and not k.attisdropped) as has_clinic
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
  loop
    if not t.relrowsecurity then
      insert into failures (message) values (format('RLS is off on %s', t.relname));
    end if;
    -- TRUNCATE ignores RLS, and visitors never touch the database directly.
    if has_table_privilege('anon', format('public.%I', t.relname), 'select, insert, update, delete, truncate') then
      insert into failures (message) values (format('anon has privileges on %s', t.relname));
    end if;
    if has_table_privilege('authenticated', format('public.%I', t.relname), 'truncate') then
      insert into failures (message) values (format('authenticated can truncate %s', t.relname));
    end if;
    if not t.has_clinic and t.relname not in ('clinics', 'platform_admins') then
      insert into failures (message) values (format('%s has no clinic_id: cover it here explicitly', t.relname));
    end if;
    continue when not t.has_clinic;

    -- Without rows in clinic A the checks below would pass for nothing.
    execute format('select count(*) from public.%I where clinic_id = %s', t.relname, a) into n;
    if n = 0 then
      insert into failures (message) values (format('no clinic A rows in %s: add a fixture', t.relname));
    end if;

    for u in select * from (values
      ('admin B', 'bb000000-0000-4000-8000-00000000000a'::uuid),
      ('staff B', 'bb000000-0000-4000-8000-00000000000b'::uuid),
      ('vet B',   'bb000000-0000-4000-8000-00000000000c'::uuid)) v(label, id)
    loop
      perform pg_temp.blocked(format('%s reads %s of clinic A', u.label, t.relname), u.id,
        format('select 1 from public.%I where clinic_id = %s', t.relname, a));
      perform pg_temp.blocked(format('%s updates %s of clinic A', u.label, t.relname), u.id,
        format('update public.%I set clinic_id = clinic_id where clinic_id = %s', t.relname, a));
      perform pg_temp.blocked(format('%s deletes %s of clinic A', u.label, t.relname), u.id,
        format('delete from public.%I where clinic_id = %s', t.relname, a));
    end loop;
  end loop;
end $$;

-- Booking functions and account lookup are for the server only.
do $$
declare f record;
begin
  for f in select p.oid, p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.proname in ('book_appointment', 'reschedule_appointment', 'cancel_appointment', 'account_by_email') or p.proname like '\_%')
  loop
    if has_function_privilege('anon', f.oid, 'execute') or has_function_privilege('authenticated', f.oid, 'execute') then
      insert into failures (message) values (format('%s can be called from the API', f.proname));
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Specific attacks
-- ---------------------------------------------------------------------------
do $$
declare
  clinic_a constant text := 'c0000000-0000-4000-8000-000000000001';
  clinic_b constant text := 'cb000000-0000-4000-8000-000000000001';
  admin_a constant uuid := 'a0000000-0000-4000-8000-000000000001';
  staff_a constant uuid := 'aa000000-0000-4000-8000-00000000000a';
  vet_a   constant uuid := 'aa000000-0000-4000-8000-00000000000b';
  admin_b constant uuid := 'bb000000-0000-4000-8000-00000000000a';
  staff_b constant uuid := 'bb000000-0000-4000-8000-00000000000b';
  platform constant uuid := 'a0000000-0000-4000-8000-000000000002';
  tutor constant text := 'b0000000-0000-4000-8000-000000000001';
  surgery text;
begin
  -- Across clinics
  perform pg_temp.blocked('admin B reads clinic A', admin_b, format('select 1 from clinics where id = %L', clinic_a));
  perform pg_temp.blocked('admin B edits clinic A', admin_b, format('update clinics set name = %L where id = %L', 'x', clinic_a));
  perform pg_temp.blocked('staff B adds a tutor to clinic A', staff_b,
    format('insert into tutors (clinic_id, phone_e164, name) values (%L, %L, %L)', clinic_a, '+5511900000001', 'x'));
  perform pg_temp.blocked('admin A moves a tutor to clinic B', admin_a,
    format('update tutors set clinic_id = %L where id = %L', clinic_b, tutor));
  perform pg_temp.blocked('admin B joins clinic A', admin_b,
    format('insert into clinic_members (clinic_id, user_id, role) values (%L, %L, %L)', clinic_a, admin_b, 'clinic_admin'));
  perform pg_temp.blocked('admin B pulls a user of clinic A into clinic B', admin_b,
    format('insert into clinic_members (clinic_id, user_id, role) values (%L, %L, %L)', clinic_b, staff_a, 'staff'));
  perform pg_temp.blocked('admin B reads integration status of clinic A', admin_b, format('select * from get_integration_status(%L)', clinic_a));
  perform pg_temp.blocked('admin B reads calendars of clinic A', admin_b, format('select * from get_calendar_connections(%L)', clinic_a));

  -- Secrets stay on the server, even for the clinic's own admin
  perform pg_temp.blocked('admin A reads integration secrets', admin_a, 'select * from clinic_integrations');
  perform pg_temp.blocked('admin A reads calendar tokens', admin_a, 'select * from google_calendar_connections');

  -- Roles inside a clinic
  perform pg_temp.blocked('staff becomes admin', staff_a, format('update clinic_members set role = %L where user_id = %L', 'clinic_admin', staff_a));
  perform pg_temp.blocked('staff changes prices', staff_a, 'update services set price_cents = 1');
  perform pg_temp.blocked('staff deletes tutors', staff_a, 'delete from tutors');
  perform pg_temp.blocked('vet reads a colleague''s agenda', vet_a, 'select 1 from appointments a join appts x on x.id = a.id where x.label = ''ana''');
  perform pg_temp.blocked('vet reads conversations', vet_a, 'select 1 from conversations');
  perform pg_temp.blocked('admin changes the subscription', admin_a, format('update clinics set subscription_plan = %L where id = %L', 'x', clinic_a));
  perform pg_temp.blocked('admin becomes platform admin', admin_a, format('insert into platform_admins (user_id) values (%L)', admin_a));
  perform pg_temp.blocked('admin creates a clinic', admin_a, 'insert into clinics (slug, name) values (''x-y-z'', ''x'')');

  -- Surgery needs a vet's clearance, and times go through the booking functions
  perform pg_temp.blocked('staff clears a pet for surgery', staff_a,
    format('update pets set surgery_cleared_until = current_date + 90, surgery_cleared_at = now() where clinic_id = %L', clinic_a));
  perform pg_temp.blocked('staff creates a pet already cleared', staff_a,
    format('insert into pets (clinic_id, tutor_id, name, species, surgery_cleared_until, surgery_cleared_at) values (%L, %L, %L, %L, current_date + 90, now())',
      clinic_a, tutor, 'x', 'dog'));
  surgery := format('insert into appointments (clinic_id, vet_id, service_id, tutor_id, pet_id, starts_at, ends_at, blocked_start, blocked_end, status, source)
    select %L, %L, %L, %L, %L, t, t + interval ''2 hours'', t, t + interval ''2 hours'', ''confirmed'', ''dashboard'' from (select now() + interval ''45 days'' as t) x',
    clinic_a, 'd0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000008', tutor, '90000000-0000-4000-8000-000000000001');
  perform pg_temp.blocked('staff books surgery without clearance', staff_a, surgery);
  perform pg_temp.blocked('vet books surgery without clearance', vet_a, surgery);
  perform pg_temp.blocked('staff moves an appointment around the booking checks', staff_a,
    'update appointments set starts_at = starts_at + interval ''10 minutes'', ends_at = ends_at + interval ''10 minutes'', blocked_end = blocked_end + interval ''10 minutes'' where id in (select id from appts where label = ''ana'')');
  perform pg_temp.blocked('staff turns a consultation into surgery', staff_a,
    format('update appointments set service_id = %L where id in (select id from appts where label = ''bruno'')', 'f0000000-0000-4000-8000-000000000008'));
  perform pg_temp.blocked('staff reopens a cancelled appointment', staff_a,
    'update appointments set status = ''confirmed'' where id in (select id from appts where label = ''cancelled'')');
  perform pg_temp.blocked('staff signs a hospitalization as someone else', staff_a,
    format('insert into hospitalizations (clinic_id, pet_id, tutor_id, bed_id, admitted_at, expected_discharge_at, created_by) values (%L, %L, %L, %L, now(), now() + interval ''1 day'', %L)',
      clinic_a, '90000000-0000-4000-8000-000000000001', tutor, 'e0000000-0000-4000-8000-000000000013', admin_a));

  -- What the dashboard needs keeps working
  perform pg_temp.allowed('admin reads the clinic', admin_a, format('select 1 from clinics where id = %L', clinic_a));
  perform pg_temp.allowed('admin reads the team', admin_a, format('select 1 from clinic_members where clinic_id = %L', clinic_a));
  perform pg_temp.allowed('admin edits the clinic', admin_a, format('update clinics set about = %L where id = %L', 'x', clinic_a));
  perform pg_temp.allowed('admin edits services', admin_a, 'update services set price_cents = price_cents');
  perform pg_temp.allowed('admin adds a vet', admin_a, format('insert into veterinarians (clinic_id, name) values (%L, %L)', clinic_a, 'x'));
  perform pg_temp.allowed('staff reads the whole agenda', staff_a, 'select 1 from appointments a join appts x on x.id = a.id where x.label = ''ana''');
  perform pg_temp.allowed('staff completes an appointment', staff_a, 'update appointments set status = ''completed'' where id in (select id from appts where label = ''ana'')');
  perform pg_temp.allowed('vet completes own appointment', vet_a, 'update appointments set status = ''completed'' where id in (select id from appts where label = ''bruno'')');
  perform pg_temp.allowed('staff adds a tutor', staff_a,
    format('insert into tutors (clinic_id, phone_e164, name) values (%L, %L, %L)', clinic_a, '+5511900000001', 'x'));
  perform pg_temp.allowed('staff adds a pet', staff_a,
    format('insert into pets (clinic_id, tutor_id, name, species) values (%L, %L, %L, %L)', clinic_a, tutor, 'x', 'dog'));
  perform pg_temp.allowed('vet clears a pet for surgery', vet_a,
    format('update pets set surgery_cleared_until = current_date + 90, surgery_cleared_at = now(), surgery_cleared_by = %L where id = %L',
      'd0000000-0000-4000-8000-000000000002', '90000000-0000-4000-8000-000000000001'));
  perform pg_temp.allowed('vet records own time off', vet_a,
    format('insert into availability_exceptions (clinic_id, vet_id, kind, starts_at, ends_at) values (%L, %L, %L, now(), now() + interval ''1 hour'')',
      clinic_a, 'd0000000-0000-4000-8000-000000000002', 'block'));
  perform pg_temp.allowed('staff admits a pet', staff_a,
    format('insert into hospitalizations (clinic_id, pet_id, tutor_id, bed_id, admitted_at, expected_discharge_at, created_by) values (%L, %L, %L, %L, now(), now() + interval ''1 day'', %L)',
      clinic_a, '90000000-0000-4000-8000-000000000001', tutor, 'e0000000-0000-4000-8000-000000000013', staff_a));
  perform pg_temp.allowed('platform admin suspends a clinic', platform, format('update clinics set active = false where id = %L', clinic_a));

  -- A suspended clinic loses the data, not only the dashboard
  update clinics set active = false where id = clinic_a::uuid;
  perform pg_temp.allowed('suspended admin still sees the clinic is suspended', admin_a, format('select 1 from clinics where id = %L and not active', clinic_a));
  perform pg_temp.allowed('suspended admin still sees own membership', admin_a, format('select 1 from clinic_members where user_id = %L', admin_a));
  perform pg_temp.blocked('suspended admin reads tutors', admin_a, 'select 1 from tutors');
  perform pg_temp.blocked('suspended admin edits the clinic', admin_a, format('update clinics set about = %L where id = %L', 'x', clinic_a));
  perform pg_temp.blocked('suspended staff reads the agenda', staff_a, 'select 1 from appointments');
  perform pg_temp.blocked('suspended vet reads own agenda', vet_a, 'select 1 from appointments');
  perform pg_temp.allowed('platform admin reactivates it', platform, format('update clinics set active = true where id = %L', clinic_a));
end $$;

do $$
declare m text; n int;
begin
  select count(*), string_agg(message, E'\n  ' order by id) into n, m from failures;
  if n > 0 then raise exception E'% isolation checks failed:\n  %', n, m; end if;
  raise notice 'tenant isolation tests passed';
end $$;
rollback;
