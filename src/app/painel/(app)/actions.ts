"use server";

import { DateTime } from "luxon";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { type DashboardContext, type Role, getDashboardContext, requireRole } from "@/lib/auth/dashboard";
import { BookingService } from "@/lib/booking/service";
import { SupabaseBookingRepository } from "@/lib/booking/supabase-repository";
import { BookingError } from "@/lib/booking/types";
import { kickGoogleSync } from "@/lib/google/kick";
import { revokeToken } from "@/lib/google/oauth";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";
import { decryptSecret, encryptSecret } from "@/lib/util/crypto";
import { formatDateTimeBR, toLocalISO } from "@/lib/util/format";
import { normalizePhone } from "@/lib/util/phone";

/**
 * Dashboard server actions.
 *
 * Plain reads/writes use the user's Supabase client, so RLS decides. Agenda
 * writes go through BookingService + the atomic SQL functions with the service
 * role, after the membership and role checks below.
 */

export type ActionResult<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

const BOOKING_ERRORS: Record<string, string> = {
  slot_taken: "Esse horário já está ocupado (agenda, sala ou bloqueio).",
  outside_availability: "Horário indisponível: fora do expediente, bloqueado ou o veterinário não atende esse serviço.",
  surgery_requires_clearance: "O pet não tem liberação cirúrgica válida para essa data.",
  hospitalization_not_bookable: "Internações são registradas na aba Internações.",
  not_found: "Registro não encontrado.",
  invalid_status: "Esse agendamento não pode mais ser alterado.",
};

function fail(e: unknown): { ok: false; error: string } {
  if (e instanceof BookingError) return { ok: false, error: BOOKING_ERRORS[e.code] ?? e.message };
  if (e instanceof z.ZodError) return { ok: false, error: "Confira os campos do formulário." };
  if (e instanceof Error && /permiss/i.test(e.message)) return { ok: false, error: e.message };
  console.error("[painel]", e);
  return { ok: false, error: "Algo deu errado. Tente de novo." };
}

function booking() {
  return new BookingService(new SupabaseBookingRepository(supabaseAdmin()));
}

/** Vets may only act on their own agenda; admins and staff on any. */
function assertVetScope(ctx: DashboardContext, vetId: string) {
  if (ctx.role === "veterinarian" && ctx.vetId !== vetId) {
    throw new Error("Você não tem permissão para alterar a agenda de outro veterinário.");
  }
}

/** The appointment must be visible to the user through RLS. */
async function visibleAppointment(id: string) {
  const supabase = await supabaseServer();
  const { data } = await supabase.from("appointments").select("id, vet_id, clinic_id").eq("id", id).maybeSingle();
  if (!data) throw new BookingError("not_found");
  return data;
}

function localToDate(date: string, minutes: number, tz: string): Date {
  const d = DateTime.fromISO(date, { zone: tz }).startOf("day").plus({ minutes });
  if (!d.isValid) throw new z.ZodError([]);
  return d.toJSDate();
}

// ---------------------------------------------------------------------------
// Agenda
// ---------------------------------------------------------------------------

export async function rescheduleAppointmentAction(input: {
  appointmentId: string;
  date: string;
  minutes: number;
  vetId: string;
}): Promise<ActionResult<{ label: string }>> {
  try {
    const p = z.object({ appointmentId: z.uuid(), date: z.iso.date(), minutes: z.number().int().min(0).max(1439), vetId: z.uuid() }).parse(input);
    const ctx = await getDashboardContext();
    const appt = await visibleAppointment(p.appointmentId);
    assertVetScope(ctx, appt.vet_id);
    assertVetScope(ctx, p.vetId);
    const startsAt = localToDate(p.date, p.minutes, ctx.timezone);
    const updated = await booking().reschedule({
      clinicId: ctx.clinicId,
      appointmentId: p.appointmentId,
      newStartsAt: startsAt,
      vetId: p.vetId,
      now: new Date(),
      actor: "staff",
    });
    kickGoogleSync(ctx.clinicId);

    revalidatePath("/painel");
    return { ok: true, data: { label: formatDateTimeBR(updated.startsAt, ctx.timezone) } };
  } catch (e) {
    return fail(e);
  }
}

export async function setAppointmentStatusAction(input: {
  appointmentId: string;
  status: "confirmed" | "completed" | "no_show" | "cancelled";
  reason?: string;
}): Promise<ActionResult> {
  try {
    const p = z
      .object({ appointmentId: z.uuid(), status: z.enum(["confirmed", "completed", "no_show", "cancelled"]), reason: z.string().max(300).optional() })
      .parse(input);
    const ctx = await getDashboardContext();
    const appt = await visibleAppointment(p.appointmentId);
    assertVetScope(ctx, appt.vet_id);
    if (p.status === "cancelled") {
      await booking().cancel({ clinicId: ctx.clinicId, appointmentId: p.appointmentId, reason: p.reason ?? null, now: new Date(), actor: "staff" });
    } else {
      const supabase = await supabaseServer();
      const { error } = await supabase.from("appointments").update({ status: p.status }).eq("id", p.appointmentId);
      if (error?.message === "appointment_is_closed") {
        return { ok: false, error: "Esse agendamento já foi encerrado. Atualize a página." };
      }
      if (error) throw error;
    }
    kickGoogleSync(ctx.clinicId);

    revalidatePath("/painel");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function findSlotsAction(input: { serviceId: string; date: string; vetId?: string }): Promise<
  ActionResult<Array<{ startsAt: string; label: string; vetId: string; vetName: string }>>
> {
  try {
    const p = z.object({ serviceId: z.uuid(), date: z.iso.date(), vetId: z.uuid().optional() }).parse(input);
    const ctx = await getDashboardContext();
    const vetId = ctx.role === "veterinarian" ? (ctx.vetId ?? undefined) : p.vetId;
    const { slots, vets } = await booking().findSlots({
      clinicId: ctx.clinicId,
      serviceId: p.serviceId,
      fromDate: p.date,
      toDate: p.date,
      vetId,
      now: new Date(),
      actor: "staff",
    });
    const names = new Map(vets.map((v) => [v.id, v.name]));
    return {
      ok: true,
      data: slots.map((s) => ({
        startsAt: toLocalISO(s.startsAt, ctx.timezone),
        label: toLocalISO(s.startsAt, ctx.timezone).slice(11, 16),
        vetId: s.vetId,
        vetName: names.get(s.vetId) ?? "",
      })),
    };
  } catch (e) {
    return fail(e);
  }
}

export async function bookAppointmentAction(input: {
  serviceId: string;
  vetId: string;
  tutorId: string;
  petId: string;
  startsAt: string;
  notes?: string;
}): Promise<ActionResult<{ id: string }>> {
  try {
    const p = z
      .object({
        serviceId: z.uuid(),
        vetId: z.uuid(),
        tutorId: z.uuid(),
        petId: z.uuid(),
        startsAt: z.iso.datetime({ offset: true }),
        notes: z.string().max(500).optional(),
      })
      .parse(input);
    const ctx = await getDashboardContext();
    assertVetScope(ctx, p.vetId);
    const appt = await booking().book({
      clinicId: ctx.clinicId,
      serviceId: p.serviceId,
      vetId: p.vetId,
      tutorId: p.tutorId,
      petId: p.petId,
      startsAt: new Date(p.startsAt),
      source: "dashboard",
      notes: p.notes ?? null,
      createdBy: ctx.userId,
      now: new Date(),
      actor: "staff",
    });
    kickGoogleSync(ctx.clinicId);

    revalidatePath("/painel");
    return { ok: true, data: { id: appt.id } };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// Tutors and pets
// ---------------------------------------------------------------------------

export async function searchTutorsAction(query: string): Promise<
  ActionResult<Array<{ id: string; name: string; phone: string; pets: Array<{ id: string; name: string; species: string; surgeryClearedUntil: string | null }> }>>
> {
  try {
    const q = z.string().trim().min(2).max(60).parse(query);
    const supabase = await supabaseServer();
    const ctx = await getDashboardContext();
    const digits = q.replace(/\D/g, "");
    let req = supabase.from("tutors").select("id, name, phone_e164, pets(id, name, species, surgery_cleared_until)").eq("clinic_id", ctx.clinicId).limit(10);
    req = digits.length >= 4 ? req.ilike("phone_e164", `%${digits}%`) : req.ilike("name", `%${q.replace(/[%_]/g, "")}%`);
    const { data, error } = await req;
    if (error) throw error;
    return {
      ok: true,
      data: (data ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        phone: t.phone_e164,
        pets: (t.pets ?? []).map((p) => ({ id: p.id, name: p.name, species: p.species, surgeryClearedUntil: p.surgery_cleared_until })),
      })),
    };
  } catch (e) {
    return fail(e);
  }
}

const NewPet = z.object({
  name: z.string().trim().min(1).max(60),
  species: z.enum(["dog", "cat", "bird", "rabbit", "rodent", "reptile", "other"]),
  breed: z.string().trim().max(60).optional(),
  sex: z.enum(["male", "female", "unknown"]).default("unknown"),
  birthDate: z.iso.date().optional(),
  weightKg: z.number().positive().max(500).optional(),
  neutered: z.boolean().optional(),
});

export async function createTutorWithPetAction(input: {
  name: string;
  phone: string;
  email?: string;
  consentConfirmed: boolean;
  pet: z.input<typeof NewPet>;
}): Promise<ActionResult<{ tutorId: string; petId: string }>> {
  try {
    const p = z
      .object({ name: z.string().trim().min(2).max(120), phone: z.string(), email: z.email().optional(), consentConfirmed: z.literal(true), pet: NewPet })
      .parse(input);
    const phone = normalizePhone(p.phone);
    if (!phone) return { ok: false, error: "Telefone inválido." };
    const ctx = await getDashboardContext();
    const supabase = await supabaseServer();
    const { data: clinic } = await supabase.from("clinics").select("privacy_notice_version").eq("id", ctx.clinicId).single();

    let tutorId: string;
    const { data: existing } = await supabase.from("tutors").select("id").eq("clinic_id", ctx.clinicId).eq("phone_e164", phone).maybeSingle();
    if (existing) {
      tutorId = existing.id;
    } else {
      const { data: tutor, error } = await supabase
        .from("tutors")
        .insert({
          clinic_id: ctx.clinicId,
          phone_e164: phone,
          name: p.name,
          email: p.email ?? null,
          privacy_consent_at: new Date().toISOString(),
          privacy_consent_version: clinic?.privacy_notice_version,
        })
        .select("id")
        .single();
      if (error) throw error;
      tutorId = tutor.id;
      // Consent given in person at the front desk, recorded by the staff member.
      await supabaseAdmin().from("consents").insert({
        clinic_id: ctx.clinicId,
        tutor_id: tutorId,
        purpose: "privacy_notice",
        granted: true,
        notice_version: clinic?.privacy_notice_version ?? "unknown",
      });
    }
    const { data: pet, error: petError } = await supabase
      .from("pets")
      .insert({
        clinic_id: ctx.clinicId,
        tutor_id: tutorId,
        name: p.pet.name,
        species: p.pet.species,
        breed: p.pet.breed ?? null,
        sex: p.pet.sex,
        birth_date: p.pet.birthDate ?? null,
        weight_kg: p.pet.weightKg ?? null,
        neutered: p.pet.neutered ?? null,
      })
      .select("id")
      .single();
    if (petError) throw petError;
    revalidatePath("/painel/tutores");
    return { ok: true, data: { tutorId, petId: pet.id } };
  } catch (e) {
    return fail(e);
  }
}

/** Pre-surgical clearance: veterinarians (their own name) or clinic admins. */
export async function setSurgeryClearanceAction(input: { petId: string; until: string | null }): Promise<ActionResult> {
  try {
    const p = z.object({ petId: z.uuid(), until: z.iso.date().nullable() }).parse(input);
    const ctx = await requireRole(["clinic_admin", "veterinarian"]);
    if (p.until && !ctx.vetId) return { ok: false, error: "Só um veterinário cadastrado pode liberar para cirurgia." };
    const supabase = await supabaseServer();
    const { error } = await supabase
      .from("pets")
      .update(
        p.until
          ? { surgery_cleared_until: p.until, surgery_cleared_by: ctx.vetId, surgery_cleared_at: new Date().toISOString() }
          : { surgery_cleared_until: null, surgery_cleared_by: null, surgery_cleared_at: null },
      )
      .eq("id", p.petId);
    if (error) throw error;
    revalidatePath("/painel/tutores");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Staff turn reminders back on when the tutor asks; opting out happens through SAIR or the e-mail link. */
export async function resumeRemindersAction(tutorId: string): Promise<ActionResult> {
  try {
    const id = z.uuid().parse(tutorId);
    const ctx = await getDashboardContext();
    const supabase = await supabaseServer();
    const { error } = await supabase.from("tutors").update({ reminders_opt_out: false }).eq("clinic_id", ctx.clinicId).eq("id", id);
    if (error) throw error;
    revalidatePath("/painel/tutores");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function addVaccinationAction(input: {
  petId: string;
  vaccineName: string;
  appliedOn: string;
  boosterDueOn?: string;
}): Promise<ActionResult> {
  try {
    const p = z
      .object({
        petId: z.uuid(),
        vaccineName: z.string().trim().min(2).max(80),
        appliedOn: z.iso.date(),
        boosterDueOn: z.iso.date().optional(),
      })
      .refine((v) => !v.boosterDueOn || v.boosterDueOn > v.appliedOn, { path: ["boosterDueOn"] })
      .parse(input);
    const ctx = await getDashboardContext();
    const supabase = await supabaseServer();
    // The booster reminder is scheduled by a database trigger.
    const { error } = await supabase.from("vaccinations").insert({
      clinic_id: ctx.clinicId,
      pet_id: p.petId,
      vaccine_name: p.vaccineName,
      applied_on: p.appliedOn,
      booster_due_on: p.boosterDueOn ?? null,
    });
    if (error) throw error;
    revalidatePath("/painel/tutores");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// Configuration (clinic admin)
// ---------------------------------------------------------------------------

const ServiceForm = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2).max(80),
  category: z.enum(["consultation", "follow_up", "vaccine", "exam_lab", "exam_imaging", "pre_surgical", "surgery", "hospitalization"]),
  durationMinutes: z.coerce.number().int().min(5).max(720),
  priceReais: z.string().trim().optional(),
  bufferBeforeMinutes: z.coerce.number().int().min(0).max(240),
  bufferAfterMinutes: z.coerce.number().int().min(0).max(240),
  preparation: z.string().trim().max(500).optional(),
  resourceType: z.enum(["", "consult_room", "surgery_room", "imaging_room", "hospital_bed"]),
  bookableByAssistant: z.boolean(),
  active: z.boolean(),
  vetIds: z.array(z.uuid()),
});

export async function saveServiceAction(input: z.input<typeof ServiceForm>): Promise<ActionResult> {
  try {
    const p = ServiceForm.parse(input);
    const ctx = await requireRole(["clinic_admin"]);
    const supabase = await supabaseServer();
    const price = p.priceReais ? Math.round(Number(p.priceReais.replace(/\./g, "").replace(",", ".")) * 100) : null;
    if (price !== null && !Number.isFinite(price)) return { ok: false, error: "Preço inválido. Use o formato 150,00." };
    const row = {
      clinic_id: ctx.clinicId,
      name: p.name,
      category: p.category,
      duration_minutes: p.durationMinutes,
      price_cents: price,
      buffer_before_minutes: p.bufferBeforeMinutes,
      buffer_after_minutes: p.bufferAfterMinutes,
      preparation: p.preparation || null,
      resource_type: p.resourceType || null,
      bookable_by_assistant: p.category === "hospitalization" ? false : p.bookableByAssistant,
      active: p.active,
    };
    const { data, error } = p.id
      ? await supabase.from("services").update(row).eq("id", p.id).select("id").single()
      : await supabase.from("services").insert(row).select("id").single();
    if (error) throw error;
    await supabase.from("vet_services").delete().eq("service_id", data.id);
    if (p.vetIds.length) {
      const { error: vsError } = await supabase
        .from("vet_services")
        .insert(p.vetIds.map((vetId) => ({ clinic_id: ctx.clinicId, vet_id: vetId, service_id: data.id })));
      if (vsError) throw vsError;
    }
    revalidatePath("/painel/servicos");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function saveWeeklyHoursAction(input: {
  vetId: string;
  rules: Array<{ weekday: number; start: string; end: string }>;
}): Promise<ActionResult> {
  try {
    const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
    const p = z
      .object({ vetId: z.uuid(), rules: z.array(z.object({ weekday: z.number().int().min(1).max(7), start: hm, end: hm })).max(30) })
      .parse(input);
    if (p.rules.some((r) => r.end <= r.start)) return { ok: false, error: "O fim de cada turno precisa ser depois do início." };
    const ctx = await requireRole(["clinic_admin"]);
    const supabase = await supabaseServer();
    const { error: delError } = await supabase.from("availability_rules").delete().eq("vet_id", p.vetId).eq("clinic_id", ctx.clinicId);
    if (delError) throw delError;
    if (p.rules.length) {
      const { error } = await supabase.from("availability_rules").insert(
        p.rules.map((r) => ({ clinic_id: ctx.clinicId, vet_id: p.vetId, weekday: r.weekday, start_time: r.start, end_time: r.end })),
      );
      if (error) throw error;
    }
    revalidatePath("/painel/horarios");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function addExceptionAction(input: {
  vetId: string | null;
  kind: "block" | "extra";
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  reason?: string;
}): Promise<ActionResult> {
  try {
    const p = z
      .object({
        vetId: z.uuid().nullable(),
        kind: z.enum(["block", "extra"]),
        startDate: z.iso.date(),
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endDate: z.iso.date(),
        endTime: z.string().regex(/^\d{2}:\d{2}$/),
        reason: z.string().max(200).optional(),
      })
      .parse(input);
    const ctx = await getDashboardContext();
    const allowed: Role[] = ["clinic_admin"];
    if (!allowed.includes(ctx.role) && !(ctx.role === "veterinarian" && p.vetId === ctx.vetId)) {
      return { ok: false, error: "Você só pode registrar folgas na sua própria agenda." };
    }
    if (p.kind === "extra" && !p.vetId) return { ok: false, error: "Horário extra precisa de um veterinário." };
    const toDate = (d: string, t: string) => DateTime.fromISO(`${d}T${t}`, { zone: ctx.timezone }).toISO();
    const startsAt = toDate(p.startDate, p.startTime);
    const endsAt = toDate(p.endDate, p.endTime);
    if (!startsAt || !endsAt || endsAt <= startsAt) return { ok: false, error: "O fim precisa ser depois do início." };
    const supabase = await supabaseServer();
    const { error } = await supabase.from("availability_exceptions").insert({
      clinic_id: ctx.clinicId,
      vet_id: p.vetId,
      kind: p.kind,
      starts_at: startsAt,
      ends_at: endsAt,
      reason: p.reason || null,
    });
    if (error) throw error;
    revalidatePath("/painel/horarios");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteExceptionAction(id: string): Promise<ActionResult> {
  try {
    z.uuid().parse(id);
    const supabase = await supabaseServer();
    const { error } = await supabase.from("availability_exceptions").delete().eq("id", id);
    if (error) throw error;
    revalidatePath("/painel/horarios");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// Hospitalizations (staff only; never through the assistant)
// ---------------------------------------------------------------------------

export async function createHospitalizationAction(input: {
  petId: string;
  bedId: string;
  vetId?: string;
  admittedAt: string;
  expectedDischargeAt: string;
  reason?: string;
}): Promise<ActionResult> {
  try {
    const p = z
      .object({
        petId: z.uuid(),
        bedId: z.uuid(),
        vetId: z.uuid().optional(),
        admittedAt: z.string(),
        expectedDischargeAt: z.string(),
        reason: z.string().max(300).optional(),
      })
      .parse(input);
    const ctx = await getDashboardContext();
    const parse = (v: string) => DateTime.fromISO(v, { zone: ctx.timezone });
    const admitted = parse(p.admittedAt);
    const discharge = parse(p.expectedDischargeAt);
    if (!admitted.isValid || !discharge.isValid || discharge <= admitted) {
      return { ok: false, error: "A alta prevista precisa ser depois da entrada." };
    }
    const supabase = await supabaseServer();
    const { data: pet } = await supabase.from("pets").select("tutor_id").eq("id", p.petId).single();
    if (!pet) return { ok: false, error: "Pet não encontrado." };
    const { error } = await supabase.from("hospitalizations").insert({
      clinic_id: ctx.clinicId,
      pet_id: p.petId,
      tutor_id: pet.tutor_id,
      bed_id: p.bedId,
      vet_id: p.vetId ?? null,
      admitted_at: admitted.toISO(),
      expected_discharge_at: discharge.toISO(),
      status: admitted <= DateTime.now() ? "active" : "scheduled",
      reason: p.reason || null,
      created_by: ctx.userId,
    });
    if (error) {
      if (error.code === "23P01") return { ok: false, error: "Esse leito já está reservado nesse período." };
      throw error;
    }
    revalidatePath("/painel/internacoes");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function updateHospitalizationAction(input: { id: string; action: "admit" | "discharge" | "cancel" }): Promise<ActionResult> {
  try {
    const p = z.object({ id: z.uuid(), action: z.enum(["admit", "discharge", "cancel"]) }).parse(input);
    const supabase = await supabaseServer();
    const patch =
      p.action === "admit"
        ? { status: "active" }
        : p.action === "discharge"
          ? { status: "discharged", discharged_at: new Date().toISOString() }
          : { status: "cancelled" };
    const { error } = await supabase.from("hospitalizations").update(patch).eq("id", p.id);
    if (error) throw error;
    revalidatePath("/painel/internacoes");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// Clinic settings and integrations (clinic admin)
// ---------------------------------------------------------------------------

export async function saveClinicSettingsAction(input: {
  phone: string;
  email: string;
  address: string;
  about: string;
  timezone: string;
  slotStepMinutes: number;
  minBookingLeadMinutes: number;
  minCancelNoticeMinutes: number;
  reminderOffsetsHours: string;
  autoConfirm: boolean;
  notifyOnConfirmation: boolean;
}): Promise<ActionResult> {
  try {
    const p = z
      .object({
        phone: z.string().max(30),
        email: z.union([z.literal(""), z.email()]),
        address: z.string().max(200),
        about: z.string().max(600),
        timezone: z.string().refine((tz) => DateTime.local().setZone(tz).isValid, "fuso inválido"),
        slotStepMinutes: z.number().int().min(5).max(120),
        minBookingLeadMinutes: z.number().int().min(0).max(10080),
        minCancelNoticeMinutes: z.number().int().min(0).max(10080),
        reminderOffsetsHours: z.string().max(60),
        autoConfirm: z.boolean(),
        notifyOnConfirmation: z.boolean(),
      })
      .parse(input);
    const offsets = p.reminderOffsetsHours
      .split(/[,;\s]+/)
      .filter(Boolean)
      .map((h) => Math.round(Number(h) * 60));
    if (offsets.some((m) => !Number.isFinite(m) || m <= 0 || m > 30 * 24 * 60)) {
      return { ok: false, error: "Lembretes: informe horas separadas por vírgula, por exemplo 24, 2." };
    }
    const ctx = await requireRole(["clinic_admin"]);
    const supabase = await supabaseServer();
    const { error } = await supabase
      .from("clinics")
      .update({
        phone_e164: p.phone ? normalizePhone(p.phone) : null,
        email: p.email || null,
        address: p.address || null,
        about: p.about || null,
        timezone: p.timezone,
        slot_step_minutes: p.slotStepMinutes,
        min_booking_lead_minutes: p.minBookingLeadMinutes,
        min_cancel_notice_minutes: p.minCancelNoticeMinutes,
        reminder_offsets_minutes: [...new Set(offsets)].sort((a, b) => b - a),
        auto_confirm_assistant_bookings: p.autoConfirm,
        notify_on_confirmation: p.notifyOnConfirmation,
      })
      .eq("id", ctx.clinicId);
    if (error) throw error;
    revalidatePath("/painel/integracoes");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Stores WhatsApp credentials encrypted; the token never goes back to the browser. */
export async function saveWhatsAppAction(input: {
  enabled: boolean;
  phoneNumberId: string;
  businessAccountId: string;
  displayNumber: string;
  accessToken?: string;
  emailEnabled: boolean;
  smsEnabled: boolean;
}): Promise<ActionResult> {
  try {
    const p = z
      .object({
        enabled: z.boolean(),
        phoneNumberId: z.string().regex(/^\d*$/).max(30),
        businessAccountId: z.string().regex(/^\d*$/).max(30),
        displayNumber: z.string().max(30),
        accessToken: z.string().max(1000).optional(),
        emailEnabled: z.boolean(),
        smsEnabled: z.boolean(),
      })
      .parse(input);
    const ctx = await requireRole(["clinic_admin"]);
    // Blank fields keep the stored value.
    const { data: current } = await supabaseAdmin()
      .from("clinic_integrations")
      .select("whatsapp_phone_number_id, whatsapp_business_account_id, whatsapp_access_token_enc")
      .eq("clinic_id", ctx.clinicId)
      .maybeSingle();
    const phoneNumberId = p.phoneNumberId || current?.whatsapp_phone_number_id || null;
    const businessAccountId = p.businessAccountId || current?.whatsapp_business_account_id || null;
    if (p.enabled && (!phoneNumberId || !businessAccountId || !(p.accessToken || current?.whatsapp_access_token_enc))) {
      return { ok: false, error: "Para ativar o WhatsApp, informe o Phone number ID, o WhatsApp Business Account ID e o token." };
    }
    const row: Record<string, unknown> = {
      clinic_id: ctx.clinicId,
      whatsapp_enabled: p.enabled,
      whatsapp_phone_number_id: phoneNumberId,
      whatsapp_business_account_id: businessAccountId,
      whatsapp_display_number: p.displayNumber || null,
      email_enabled: p.emailEnabled,
      sms_enabled: p.smsEnabled,
      updated_at: new Date().toISOString(),
    };
    if (p.accessToken) row.whatsapp_access_token_enc = encryptSecret(p.accessToken);
    const { error } = await supabaseAdmin().from("clinic_integrations").upsert(row, { onConflict: "clinic_id" });
    if (error) {
      if (error.code === "23505") return { ok: false, error: "Esse número de WhatsApp já está ligado a outra clínica." };
      throw error;
    }
    revalidatePath("/painel/integracoes");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function disconnectGoogleAction(vetId: string): Promise<ActionResult> {
  try {
    const id = z.uuid().parse(vetId);
    const ctx = await getDashboardContext();
    if (!(ctx.role === "clinic_admin" || ctx.vetId === id)) throw new Error("Você não tem permissão para esta ação.");
    const db = supabaseAdmin();
    const { data: conn } = await db
      .from("google_calendar_connections")
      .select("refresh_token_enc")
      .eq("clinic_id", ctx.clinicId)
      .eq("vet_id", id)
      .maybeSingle();
    if (conn?.refresh_token_enc) await revokeToken(decryptSecret(conn.refresh_token_enc));
    await db.from("google_calendar_connections").delete().eq("clinic_id", ctx.clinicId).eq("vet_id", id);
    await db.from("external_busy_blocks").delete().eq("clinic_id", ctx.clinicId).eq("vet_id", id).eq("source", "google");
    revalidatePath("/painel/integracoes");
    revalidatePath("/painel/horarios");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function signOutAction() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut();
  redirect("/painel/entrar");
}
