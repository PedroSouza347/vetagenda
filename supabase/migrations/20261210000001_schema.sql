-- VetAgenda: core schema.
-- Every table holding clinic data carries clinic_id. RLS policies live in the next migration.

create extension if not exists btree_gist;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.app_role as enum ('clinic_admin', 'veterinarian', 'staff');

create type public.service_category as enum (
  'consultation', 'follow_up', 'vaccine', 'exam_lab', 'exam_imaging',
  'pre_surgical', 'surgery', 'hospitalization'
);

create type public.resource_type as enum ('consult_room', 'surgery_room', 'imaging_room', 'hospital_bed');

create type public.appointment_status as enum ('pending', 'confirmed', 'completed', 'cancelled', 'no_show');

create type public.appointment_source as enum ('assistant_web', 'assistant_voice', 'whatsapp', 'dashboard');

create type public.pet_species as enum ('dog', 'cat', 'bird', 'rabbit', 'rodent', 'reptile', 'other');

create type public.pet_sex as enum ('male', 'female', 'unknown');

create type public.hospitalization_status as enum ('scheduled', 'active', 'discharged', 'cancelled');

create type public.exception_kind as enum ('block', 'extra');

create type public.reminder_kind as enum ('appointment', 'vaccine_booster');

create type public.notify_channel as enum ('email', 'sms', 'whatsapp');

create type public.reminder_status as enum ('pending', 'sent', 'failed', 'skipped', 'cancelled');

create type public.conversation_channel as enum ('web_text', 'web_voice', 'whatsapp');

create type public.message_role as enum ('user', 'assistant', 'tool');

-- ---------------------------------------------------------------------------
-- updated_at helper
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Tenants and users
-- ---------------------------------------------------------------------------
create table public.clinics (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{3,60}$'),
  name text not null,
  legal_name text,
  phone_e164 text,
  email text,
  address text,
  about text,
  timezone text not null default 'America/Sao_Paulo',
  -- Scheduling settings
  slot_step_minutes int not null default 15 check (slot_step_minutes between 5 and 120),
  min_booking_lead_minutes int not null default 60 check (min_booking_lead_minutes >= 0),
  booking_horizon_days int not null default 60 check (booking_horizon_days between 1 and 365),
  min_cancel_notice_minutes int not null default 0 check (min_cancel_notice_minutes >= 0),
  auto_confirm_assistant_bookings boolean not null default true,
  reminder_offsets_minutes int[] not null default '{1440,120}',
  -- Subscription (managed by platform admins)
  subscription_plan text not null default 'trial',
  subscription_status text not null default 'trialing'
    check (subscription_status in ('trialing', 'active', 'past_due', 'cancelled')),
  active boolean not null default true,
  privacy_notice_version text not null default '2026-01',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger clinics_touch before update on public.clinics
  for each row execute function public.touch_updated_at();

create table public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.clinic_members (
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.app_role not null,
  created_at timestamptz not null default now(),
  primary key (clinic_id, user_id)
);
create index clinic_members_user_idx on public.clinic_members (user_id);

-- ---------------------------------------------------------------------------
-- Veterinarians, services, resources
-- ---------------------------------------------------------------------------
create table public.veterinarians (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  name text not null,
  crmv text,
  email text,
  color text not null default '#0f766e',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (clinic_id, id)
);
create index veterinarians_clinic_idx on public.veterinarians (clinic_id);
create unique index veterinarians_user_clinic_uidx on public.veterinarians (clinic_id, user_id) where user_id is not null;

create table public.services (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  name text not null,
  description text,
  category public.service_category not null,
  duration_minutes int not null check (duration_minutes between 5 and 720),
  price_cents int check (price_cents >= 0),
  buffer_before_minutes int not null default 0 check (buffer_before_minutes between 0 and 240),
  buffer_after_minutes int not null default 0 check (buffer_after_minutes between 0 and 240),
  preparation text,                      -- e.g. "Jejum de 12 horas"
  resource_type public.resource_type,    -- room the service occupies, if any
  bookable_by_assistant boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (clinic_id, id),
  check (category <> 'hospitalization' or bookable_by_assistant = false)
);
create index services_clinic_idx on public.services (clinic_id);

create table public.vet_services (
  clinic_id uuid not null,
  vet_id uuid not null,
  service_id uuid not null,
  primary key (vet_id, service_id),
  foreign key (clinic_id, vet_id) references public.veterinarians (clinic_id, id) on delete cascade,
  foreign key (clinic_id, service_id) references public.services (clinic_id, id) on delete cascade
);
create index vet_services_clinic_idx on public.vet_services (clinic_id);

create table public.resources (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  type public.resource_type not null,
  name text not null,
  active boolean not null default true,
  unique (clinic_id, id),
  unique (clinic_id, name)
);

-- Weekly working hours per vet, in the clinic's local time.
create table public.availability_rules (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  vet_id uuid not null,
  weekday smallint not null check (weekday between 1 and 7),  -- ISO: 1 = Monday, 7 = Sunday
  start_time time not null,
  end_time time not null,
  check (end_time > start_time),
  foreign key (clinic_id, vet_id) references public.veterinarians (clinic_id, id) on delete cascade
);
create index availability_rules_vet_idx on public.availability_rules (vet_id);

-- Holidays, time off (block) or extra hours (extra). vet_id null = whole clinic.
create table public.availability_exceptions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  vet_id uuid,
  kind public.exception_kind not null default 'block',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text,
  check (ends_at > starts_at),
  check (kind = 'block' or vet_id is not null),
  foreign key (clinic_id, vet_id) references public.veterinarians (clinic_id, id) on delete cascade
);
create index availability_exceptions_range_idx on public.availability_exceptions
  using gist (clinic_id, tstzrange(starts_at, ends_at));

-- ---------------------------------------------------------------------------
-- Tutors and pets
-- ---------------------------------------------------------------------------
create table public.tutors (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  name text not null,
  email text,
  reminders_opt_out boolean not null default false,
  whatsapp_opt_in boolean not null default false,
  privacy_consent_at timestamptz,
  privacy_consent_version text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (clinic_id, id),
  unique (clinic_id, phone_e164)
);
create trigger tutors_touch before update on public.tutors
  for each row execute function public.touch_updated_at();

create table public.pets (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  tutor_id uuid not null,
  name text not null,
  species public.pet_species not null,
  breed text,
  sex public.pet_sex not null default 'unknown',
  birth_date date,
  approx_age_months int check (approx_age_months >= 0),
  weight_kg numeric(6, 2) check (weight_kg > 0),
  neutered boolean,
  -- Pre-surgical evaluation: surgery can be booked only up to this date.
  surgery_cleared_until date,
  surgery_cleared_by uuid,
  surgery_cleared_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (clinic_id, id),
  foreign key (clinic_id, tutor_id) references public.tutors (clinic_id, id) on delete cascade,
  foreign key (clinic_id, surgery_cleared_by) references public.veterinarians (clinic_id, id) on delete set null (surgery_cleared_by),
  check (surgery_cleared_until is null or surgery_cleared_at is not null)
);
create index pets_tutor_idx on public.pets (tutor_id);
create trigger pets_touch before update on public.pets
  for each row execute function public.touch_updated_at();

-- Minimal vaccine record used only to compute booster reminders (not a medical record).
create table public.vaccinations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  pet_id uuid not null,
  vaccine_name text not null,
  applied_on date not null,
  booster_due_on date,
  appointment_id uuid,
  created_at timestamptz not null default now(),
  foreign key (clinic_id, pet_id) references public.pets (clinic_id, id) on delete cascade
);
create index vaccinations_due_idx on public.vaccinations (clinic_id, booster_due_on);

-- ---------------------------------------------------------------------------
-- Appointments (anti-double-booking lives here)
-- ---------------------------------------------------------------------------
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  vet_id uuid not null,
  service_id uuid not null,
  tutor_id uuid not null,
  pet_id uuid not null,
  resource_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- Interval actually blocked on the vet's agenda: service time plus buffers.
  blocked_start timestamptz not null,
  blocked_end timestamptz not null,
  status public.appointment_status not null default 'pending',
  source public.appointment_source not null,
  notes text,
  google_event_id text,
  created_by uuid references auth.users (id) on delete set null,
  cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (clinic_id, id),
  check (ends_at > starts_at),
  check (blocked_start <= starts_at and blocked_end >= ends_at),
  foreign key (clinic_id, vet_id) references public.veterinarians (clinic_id, id),
  foreign key (clinic_id, service_id) references public.services (clinic_id, id),
  foreign key (clinic_id, tutor_id) references public.tutors (clinic_id, id) on delete cascade,
  foreign key (clinic_id, pet_id) references public.pets (clinic_id, id) on delete cascade,
  foreign key (clinic_id, resource_id) references public.resources (clinic_id, id),
  -- A vet cannot have two active appointments whose blocked intervals overlap.
  constraint appointments_no_vet_overlap exclude using gist (
    vet_id with =,
    tstzrange(blocked_start, blocked_end, '[)') with &&
  ) where (status in ('pending', 'confirmed')),
  -- A room cannot be used by two active appointments at the same time.
  constraint appointments_no_resource_overlap exclude using gist (
    resource_id with =,
    tstzrange(blocked_start, blocked_end, '[)') with &&
  ) where (status in ('pending', 'confirmed') and resource_id is not null)
);
create index appointments_clinic_start_idx on public.appointments (clinic_id, starts_at);
create index appointments_tutor_idx on public.appointments (tutor_id, starts_at);
create trigger appointments_touch before update on public.appointments
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Hospitalizations: multi-day bed reservations, staff only.
-- ---------------------------------------------------------------------------
create table public.hospitalizations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  pet_id uuid not null,
  tutor_id uuid not null,
  bed_id uuid not null,
  vet_id uuid,
  admitted_at timestamptz not null,
  expected_discharge_at timestamptz not null,
  discharged_at timestamptz,
  status public.hospitalization_status not null default 'scheduled',
  reason text,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (expected_discharge_at > admitted_at),
  check (discharged_at is null or discharged_at > admitted_at),
  foreign key (clinic_id, pet_id) references public.pets (clinic_id, id) on delete cascade,
  foreign key (clinic_id, tutor_id) references public.tutors (clinic_id, id) on delete cascade,
  foreign key (clinic_id, bed_id) references public.resources (clinic_id, id),
  foreign key (clinic_id, vet_id) references public.veterinarians (clinic_id, id),
  constraint hospitalizations_no_bed_overlap exclude using gist (
    bed_id with =,
    tstzrange(admitted_at, coalesce(discharged_at, expected_discharge_at), '[)') with &&
  ) where (status in ('scheduled', 'active'))
);
create trigger hospitalizations_touch before update on public.hospitalizations
  for each row execute function public.touch_updated_at();

-- Bed must be a hospital_bed resource.
create or replace function public.check_hospitalization_bed() returns trigger
language plpgsql as $$
begin
  if not exists (
    select 1 from public.resources r
    where r.id = new.bed_id and r.clinic_id = new.clinic_id and r.type = 'hospital_bed'
  ) then
    raise exception 'bed_must_be_hospital_bed' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger hospitalizations_bed_check before insert or update of bed_id on public.hospitalizations
  for each row execute function public.check_hospitalization_bed();

-- ---------------------------------------------------------------------------
-- Integrations (secrets encrypted by the application, AES-256-GCM)
-- ---------------------------------------------------------------------------
create table public.clinic_integrations (
  clinic_id uuid primary key references public.clinics (id) on delete cascade,
  whatsapp_enabled boolean not null default false,
  whatsapp_phone_number_id text unique,
  whatsapp_business_account_id text,
  whatsapp_display_number text,
  whatsapp_access_token_enc text,
  whatsapp_templates jsonb not null default '{
    "confirmation": {"name": "confirmacao_agendamento", "language": "pt_BR"},
    "reminder": {"name": "lembrete_agendamento", "language": "pt_BR"},
    "vaccine_booster": {"name": "lembrete_reforco_vacina", "language": "pt_BR"}
  }'::jsonb,
  email_enabled boolean not null default true,
  sms_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.google_calendar_connections (
  vet_id uuid primary key,
  clinic_id uuid not null,
  google_email text,
  calendar_id text not null default 'primary',
  refresh_token_enc text,
  access_token_enc text,
  access_token_expires_at timestamptz,
  sync_token text,
  status text not null default 'active' check (status in ('active', 'revoked', 'error')),
  last_error text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (clinic_id, vet_id) references public.veterinarians (clinic_id, id) on delete cascade
);

-- Busy times read from external calendars. Treated as blocked by the engine and by book_appointment.
create table public.external_busy_blocks (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  vet_id uuid not null,
  source text not null default 'google',
  external_id text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  unique (vet_id, source, external_id),
  foreign key (clinic_id, vet_id) references public.veterinarians (clinic_id, id) on delete cascade
);
create index external_busy_blocks_range_idx on public.external_busy_blocks
  using gist (vet_id, tstzrange(starts_at, ends_at));

-- ---------------------------------------------------------------------------
-- Reminders
-- ---------------------------------------------------------------------------
create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  kind public.reminder_kind not null,
  channel public.notify_channel not null,
  tutor_id uuid not null,
  appointment_id uuid,
  vaccination_id uuid references public.vaccinations (id) on delete cascade,
  send_at timestamptz not null,
  status public.reminder_status not null default 'pending',
  attempts int not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (clinic_id, tutor_id) references public.tutors (clinic_id, id) on delete cascade,
  foreign key (clinic_id, appointment_id) references public.appointments (clinic_id, id) on delete cascade,
  check ((kind = 'appointment') = (appointment_id is not null)),
  unique nulls not distinct (appointment_id, vaccination_id, channel, send_at)
);
create index reminders_due_idx on public.reminders (send_at) where status = 'pending';

-- ---------------------------------------------------------------------------
-- Conversations, consent, LGPD requests
-- ---------------------------------------------------------------------------
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  tutor_id uuid,
  channel public.conversation_channel not null,
  verified_phone_e164 text,
  external_ref text,               -- WhatsApp wa_id
  started_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  unique (clinic_id, id),
  foreign key (clinic_id, tutor_id) references public.tutors (clinic_id, id) on delete set null (tutor_id)
);
create index conversations_clinic_recent_idx on public.conversations (clinic_id, last_message_at desc);
create index conversations_external_idx on public.conversations (clinic_id, external_ref);

create table public.conversation_messages (
  id bigint generated always as identity primary key,
  clinic_id uuid not null,
  conversation_id uuid not null,
  role public.message_role not null,
  modality text not null default 'text' check (modality in ('text', 'voice')),
  content text,
  tool_name text,
  tool_input jsonb,
  tool_output jsonb,
  created_at timestamptz not null default now(),
  foreign key (clinic_id, conversation_id) references public.conversations (clinic_id, id) on delete cascade
);
create index conversation_messages_conv_idx on public.conversation_messages (conversation_id, id);

create table public.consents (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  tutor_id uuid not null,
  purpose text not null check (purpose in ('privacy_notice', 'reminders', 'whatsapp')),
  granted boolean not null,
  notice_version text not null,
  channel public.conversation_channel,
  created_at timestamptz not null default now(),
  foreign key (clinic_id, tutor_id) references public.tutors (clinic_id, id) on delete cascade
);

create table public.data_subject_requests (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  phone_e164 text not null,
  kind text not null check (kind in ('export', 'deletion')),
  status text not null default 'pending' check (status in ('pending', 'completed', 'rejected')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
