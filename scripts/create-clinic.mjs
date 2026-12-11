#!/usr/bin/env node
/**
 * Onboards a clinic: clinic row, admin and vet logins (temporary passwords),
 * rooms and beds, a starter service catalog and weekday working hours.
 *
 *   node --env-file=.env.local scripts/create-clinic.mjs \
 *     --slug clinica-sao-francisco --name "Clínica São Francisco" \
 *     --admin-email dono@clinica.com.br \
 *     --vet "Dra. Ana Souza|ana@clinica.com.br" --vet "Dr. Bruno Lima" \
 *     --consult-rooms 2 --surgery --imaging --beds 4 \
 *     --hours "08:00-12:00,13:00-18:00" --phone "+551133334444"
 *
 * Vets given with an email also get a login (role veterinarian). Everything is
 * removed again if a step fails. Uses SUPABASE_SERVICE_ROLE_KEY: run it only
 * from a trusted machine.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";

const { values: a } = parseArgs({
  options: {
    slug: { type: "string" },
    name: { type: "string" },
    "admin-email": { type: "string" },
    "admin-name": { type: "string" },
    vet: { type: "string", multiple: true, default: [] },
    "consult-rooms": { type: "string", default: "1" },
    surgery: { type: "boolean", default: false },
    imaging: { type: "boolean", default: false },
    beds: { type: "string", default: "0" },
    hours: { type: "string", default: "08:00-12:00,13:00-18:00" },
    saturday: { type: "string" },
    phone: { type: "string" },
    email: { type: "string" },
    address: { type: "string" },
    timezone: { type: "string", default: "America/Sao_Paulo" },
  },
});

function die(msg) {
  console.error(`Erro: ${msg}`);
  process.exit(1);
}

if (!a.slug || !/^[a-z0-9-]{3,60}$/.test(a.slug)) die("--slug é obrigatório (letras minúsculas, números e hífen, 3 a 60).");
if (!a.name) die("--name é obrigatório.");
if (!a["admin-email"]) die("--admin-email é obrigatório.");
if (a.vet.length === 0) die("informe ao menos um --vet \"Nome|email\".");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) die("defina NEXT_PUBLIC_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (use --env-file).");

const parseShifts = (s) =>
  s.split(",").map((part) => {
    const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(part.trim());
    if (!m || m[1] >= m[2]) die(`turno inválido: "${part}" (use 08:00-12:00).`);
    return { start: m[1], end: m[2] };
  });
const weekdayShifts = parseShifts(a.hours);
const saturdayShifts = a.saturday ? parseShifts(a.saturday) : [];
const consultRooms = Number(a["consult-rooms"]);
const beds = Number(a.beds);
if (!Number.isInteger(consultRooms) || consultRooms < 1) die("--consult-rooms deve ser 1 ou mais.");
if (!Number.isInteger(beds) || beds < 0) die("--beds deve ser 0 ou mais.");

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const tempPassword = () => randomBytes(9).toString("base64url");
const createdUsers = [];
const logins = [];
let clinicId = null;

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

async function createLogin(email, role) {
  const password = tempPassword();
  const data = await must(db.auth.admin.createUser({ email, password, email_confirm: true }), `criar login ${email}`);
  createdUsers.push(data.user.id);
  logins.push({ email, role, password });
  return data.user.id;
}

const COLORS = ["#0f766e", "#7c3aed", "#b45309", "#be123c", "#1d4ed8", "#4d7c0f"];

try {
  const clinic = await must(
    db
      .from("clinics")
      .insert({ slug: a.slug, name: a.name, phone_e164: a.phone ?? null, email: a.email ?? null, address: a.address ?? null, timezone: a.timezone })
      .select("id")
      .single(),
    "criar clínica",
  );
  clinicId = clinic.id;
  await must(db.from("clinic_integrations").insert({ clinic_id: clinicId }), "criar integrações");

  const adminId = await createLogin(a["admin-email"], "clinic_admin");
  await must(db.from("clinic_members").insert({ clinic_id: clinicId, user_id: adminId, role: "clinic_admin" }), "vincular admin");

  // Rooms and beds: one row each.
  const resources = [];
  for (let i = 1; i <= consultRooms; i++) resources.push({ type: "consult_room", name: `Consultório ${i}` });
  if (a.surgery) resources.push({ type: "surgery_room", name: "Centro cirúrgico" });
  if (a.imaging) resources.push({ type: "imaging_room", name: "Sala de imagem" });
  for (let i = 1; i <= beds; i++) resources.push({ type: "hospital_bed", name: `Leito ${i}` });
  await must(db.from("resources").insert(resources.map((r) => ({ ...r, clinic_id: clinicId }))), "criar salas");

  // Starter catalog without prices ("sob consulta"); the admin adjusts it under Serviços.
  const catalog = [
    { name: "Consulta clínica", category: "consultation", duration_minutes: 30, buffer_after_minutes: 10, resource_type: "consult_room" },
    { name: "Retorno", category: "follow_up", duration_minutes: 20, buffer_after_minutes: 5, resource_type: "consult_room" },
    { name: "Vacina", category: "vaccine", duration_minutes: 15, buffer_after_minutes: 5, resource_type: "consult_room" },
    { name: "Coleta de exames laboratoriais", category: "exam_lab", duration_minutes: 15, resource_type: null, preparation: "Jejum alimentar de 8 horas." },
    { name: "Avaliação pré-cirúrgica", category: "pre_surgical", duration_minutes: 40, buffer_after_minutes: 10, resource_type: "consult_room", preparation: "Trazer exames anteriores, se houver." },
    ...(a.imaging ? [{ name: "Ultrassonografia abdominal", category: "exam_imaging", duration_minutes: 40, buffer_after_minutes: 10, resource_type: "imaging_room", preparation: "Jejum alimentar de 8 horas." }] : []),
    ...(a.surgery ? [{ name: "Castração", category: "surgery", duration_minutes: 120, buffer_before_minutes: 30, buffer_after_minutes: 30, resource_type: "surgery_room", preparation: "Jejum alimentar de 12 horas e hídrico de 6 horas." }] : []),
    ...(beds > 0 ? [{ name: "Internação (diária)", category: "hospitalization", duration_minutes: 720, resource_type: "hospital_bed", bookable_by_assistant: false }] : []),
  ];
  // Bulk inserts send null for keys missing in a row, so every row gets every column.
  const rows = catalog.map((s) => ({
    buffer_before_minutes: 0,
    buffer_after_minutes: 0,
    preparation: null,
    bookable_by_assistant: true,
    ...s,
    clinic_id: clinicId,
  }));
  const services = await must(db.from("services").insert(rows).select("id, category"), "criar serviços");

  for (const [i, spec] of a.vet.entries()) {
    const [name, email] = spec.split("|").map((s) => s?.trim());
    if (!name) die(`--vet inválido: "${spec}"`);
    const userId = email ? await createLogin(email, "veterinarian") : null;
    if (userId) await must(db.from("clinic_members").insert({ clinic_id: clinicId, user_id: userId, role: "veterinarian" }), `vincular ${name}`);
    const vet = await must(
      db.from("veterinarians").insert({ clinic_id: clinicId, name, email: email ?? null, user_id: userId, color: COLORS[i % COLORS.length] }).select("id").single(),
      `criar ${name}`,
    );
    await must(
      db.from("vet_services").insert(services.filter((s) => s.category !== "hospitalization").map((s) => ({ clinic_id: clinicId, vet_id: vet.id, service_id: s.id }))),
      `serviços de ${name}`,
    );
    const rules = [];
    for (const weekday of [1, 2, 3, 4, 5]) for (const s of weekdayShifts) rules.push({ weekday, start_time: s.start, end_time: s.end });
    for (const s of saturdayShifts) rules.push({ weekday: 6, start_time: s.start, end_time: s.end });
    await must(db.from("availability_rules").insert(rules.map((r) => ({ ...r, clinic_id: clinicId, vet_id: vet.id }))), `horários de ${name}`);
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  console.log(`\nClínica criada: ${a.name}`);
  console.log(`Página pública: ${appUrl}/c/${a.slug}`);
  console.log(`Painel:         ${appUrl}/painel\n`);
  console.log("Logins (senhas temporárias, mostradas só agora; troque em Minha conta):");
  for (const l of logins) console.log(`  ${l.role.padEnd(13)} ${l.email.padEnd(32)} ${l.password}`);
  console.log("\nRevise preços em Serviços e o expediente em Horários antes de divulgar a página.");
} catch (e) {
  console.error(`Falhou: ${e.message}\nDesfazendo o que foi criado...`);
  if (clinicId) await db.from("clinics").delete().eq("id", clinicId);
  for (const id of createdUsers) await db.auth.admin.deleteUser(id);
  process.exit(1);
}
