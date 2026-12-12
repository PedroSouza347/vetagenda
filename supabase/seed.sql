-- Demo data: one clinic, two vets, services, rooms, beds, a tutor with two pets.
-- Local development only. Demo login: admin@demo.vet / demo-admin-123 (change it).
-- Demo platform admin: plataforma@demo.vet / demo-plataforma-123.

-- ---------------------------------------------------------------------------
-- Auth user for the clinic admin (local Supabase only)
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values (
  '00000000-0000-0000-0000-000000000000',
  'a0000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'admin@demo.vet',
  crypt('demo-admin-123', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}', '{"name":"Admin Demo"}', now(), now(),
  '', '', '', ''
);

insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
values (
  gen_random_uuid(), 'a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
  '{"sub":"a0000000-0000-4000-8000-000000000001","email":"admin@demo.vet"}', 'email', now(), now(), now()
);

-- Platform super admin (manages clinics at /plataforma)
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values (
  '00000000-0000-0000-0000-000000000000',
  'a0000000-0000-4000-8000-000000000002',
  'authenticated', 'authenticated', 'plataforma@demo.vet',
  crypt('demo-plataforma-123', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}', '{"name":"Plataforma Demo"}', now(), now(),
  '', '', '', ''
);

insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
values (
  gen_random_uuid(), 'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002',
  '{"sub":"a0000000-0000-4000-8000-000000000002","email":"plataforma@demo.vet"}', 'email', now(), now(), now()
);
insert into public.platform_admins (user_id) values ('a0000000-0000-4000-8000-000000000002');

-- ---------------------------------------------------------------------------
-- Clinic
-- ---------------------------------------------------------------------------
insert into public.clinics (id, slug, name, phone_e164, email, address, about, timezone)
values (
  'c0000000-0000-4000-8000-000000000001', 'demo', 'Clínica Veterinária Demo',
  '+5511999990000', 'contato@demo.vet', 'Rua das Acácias, 100 - Pinheiros, São Paulo - SP',
  'Atendimento clínico, vacinação, exames e cirurgias para cães e gatos.',
  'America/Sao_Paulo'
);

insert into public.clinic_members (clinic_id, user_id, role)
values ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'clinic_admin');

insert into public.clinic_integrations (clinic_id, email_enabled, sms_enabled)
values ('c0000000-0000-4000-8000-000000000001', true, false);

-- ---------------------------------------------------------------------------
-- Vets
-- ---------------------------------------------------------------------------
insert into public.veterinarians (id, clinic_id, name, crmv, email, color) values
  ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Dra. Ana Souza', 'CRMV-SP 12345', 'ana@demo.vet', '#0f766e'),
  ('d0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'Dr. Bruno Lima', 'CRMV-SP 67890', 'bruno@demo.vet', '#7c3aed');

-- ---------------------------------------------------------------------------
-- Resources: each room or bed is one row
-- ---------------------------------------------------------------------------
insert into public.resources (id, clinic_id, type, name) values
  ('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'consult_room', 'Consultório 1'),
  ('e0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'consult_room', 'Consultório 2'),
  ('e0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'surgery_room', 'Centro cirúrgico'),
  ('e0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'imaging_room', 'Sala de imagem'),
  ('e0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000001', 'hospital_bed', 'Leito 1'),
  ('e0000000-0000-4000-8000-000000000012', 'c0000000-0000-4000-8000-000000000001', 'hospital_bed', 'Leito 2'),
  ('e0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001', 'hospital_bed', 'Leito 3'),
  ('e0000000-0000-4000-8000-000000000014', 'c0000000-0000-4000-8000-000000000001', 'hospital_bed', 'Leito 4');

-- ---------------------------------------------------------------------------
-- Services
-- ---------------------------------------------------------------------------
insert into public.services
  (id, clinic_id, name, category, duration_minutes, price_cents, buffer_before_minutes, buffer_after_minutes, preparation, resource_type, bookable_by_assistant)
values
  ('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Consulta clínica', 'consultation', 30, 15000, 0, 10, null, 'consult_room', true),
  ('f0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'Retorno', 'follow_up', 20, 0, 0, 5, null, 'consult_room', true),
  ('f0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Vacina V10 (cães)', 'vaccine', 15, 12000, 0, 5, null, 'consult_room', true),
  ('f0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'Vacina antirrábica', 'vaccine', 15, 8000, 0, 5, null, 'consult_room', true),
  ('f0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000001', 'Hemograma completo', 'exam_lab', 15, 9000, 0, 0, 'Jejum alimentar de 8 horas.', null, true),
  ('f0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000001', 'Ultrassonografia abdominal', 'exam_imaging', 40, 25000, 0, 10, 'Jejum alimentar de 8 horas e bexiga cheia (não deixar urinar 2 horas antes).', 'imaging_room', true),
  ('f0000000-0000-4000-8000-000000000007', 'c0000000-0000-4000-8000-000000000001', 'Avaliação pré-cirúrgica', 'pre_surgical', 40, 18000, 0, 10, 'Trazer exames anteriores, se houver.', 'consult_room', true),
  ('f0000000-0000-4000-8000-000000000008', 'c0000000-0000-4000-8000-000000000001', 'Castração', 'surgery', 120, 90000, 30, 30, 'Jejum alimentar de 12 horas e hídrico de 6 horas.', 'surgery_room', true),
  ('f0000000-0000-4000-8000-000000000009', 'c0000000-0000-4000-8000-000000000001', 'Internação (diária)', 'hospitalization', 720, 35000, 0, 0, null, 'hospital_bed', false);

insert into public.vet_services (clinic_id, vet_id, service_id)
select 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', id
from public.services where id in (
  'f0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000002',
  'f0000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000004',
  'f0000000-0000-4000-8000-000000000005', 'f0000000-0000-4000-8000-000000000007'
);
insert into public.vet_services (clinic_id, vet_id, service_id)
select 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000002', id
from public.services where id in (
  'f0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000002',
  'f0000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000007',
  'f0000000-0000-4000-8000-000000000008'
);

-- ---------------------------------------------------------------------------
-- Working hours (clinic local time)
-- Dra. Ana: Mon-Fri 08-12 and 13-18, Sat 08-12. Dr. Bruno: Mon-Fri 09-17.
-- ---------------------------------------------------------------------------
insert into public.availability_rules (clinic_id, vet_id, weekday, start_time, end_time)
select 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', d, '08:00', '12:00'
from generate_series(1, 6) d;
insert into public.availability_rules (clinic_id, vet_id, weekday, start_time, end_time)
select 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', d, '13:00', '18:00'
from generate_series(1, 5) d;
insert into public.availability_rules (clinic_id, vet_id, weekday, start_time, end_time)
select 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000002', d, '09:00', '17:00'
from generate_series(1, 5) d;

-- Holidays (whole clinic)
insert into public.availability_exceptions (clinic_id, vet_id, kind, starts_at, ends_at, reason) values
  ('c0000000-0000-4000-8000-000000000001', null, 'block', '2026-12-25 00:00-03', '2026-12-26 00:00-03', 'Natal'),
  ('c0000000-0000-4000-8000-000000000001', null, 'block', '2027-01-01 00:00-03', '2027-01-02 00:00-03', 'Confraternização Universal');

-- ---------------------------------------------------------------------------
-- Tutor and pets
-- ---------------------------------------------------------------------------
insert into public.tutors (id, clinic_id, phone_e164, name, email, privacy_consent_at, privacy_consent_version)
values ('b0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001',
        '+5511988887777', 'Carla Mendes', 'carla@example.com', now(), '2026-01');

insert into public.consents (clinic_id, tutor_id, purpose, granted, notice_version, channel)
values ('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'privacy_notice', true, '2026-01', 'web_text');

insert into public.pets (id, clinic_id, tutor_id, name, species, breed, sex, birth_date, weight_kg, neutered) values
  ('90000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'Thor', 'dog', 'Labrador', 'male', '2021-03-10', 32.5, false),
  ('90000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'Mia', 'cat', 'SRD', 'female', '2023-08-01', 4.1, true);

insert into public.vaccinations (clinic_id, pet_id, vaccine_name, applied_on, booster_due_on)
values ('c0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000001', 'V10', '2025-12-20', '2026-12-20');
