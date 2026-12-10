import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { BookingRepository } from "./repository";
import {
  type Appointment,
  type BookAppointmentParams,
  BookingError,
  type Clinic,
  type NewPet,
  type NewTutor,
  type Pet,
  type ResourceType,
  type ScheduleData,
  type Service,
  type Tutor,
  type Vet,
} from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any -- rows are mapped explicitly below */
type Row = Record<string, any>;

function fail(error: PostgrestError): never {
  // Error contract of supabase/migrations/*_booking_functions.sql
  if (error.code === "23P01") throw new BookingError("slot_taken", error.message, { detail: error.details });
  if (error.code === "P0002") throw new BookingError("not_found", error.message, { detail: error.details });
  if (error.code === "P0001") {
    const known = ["surgery_requires_clearance", "hospitalization_not_bookable", "invalid_status"] as const;
    const code = known.find((k) => error.message.includes(k));
    if (code) throw new BookingError(code, error.message);
  }
  throw new Error(`Database error ${error.code}: ${error.message}`);
}

const hm = (t: string) => t.slice(0, 5);

const mapClinic = (r: Row): Clinic => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  phoneE164: r.phone_e164,
  email: r.email,
  address: r.address,
  about: r.about,
  timezone: r.timezone,
  slotStepMinutes: r.slot_step_minutes,
  minBookingLeadMinutes: r.min_booking_lead_minutes,
  bookingHorizonDays: r.booking_horizon_days,
  minCancelNoticeMinutes: r.min_cancel_notice_minutes,
  autoConfirmAssistantBookings: r.auto_confirm_assistant_bookings,
  privacyNoticeVersion: r.privacy_notice_version,
});

const mapService = (r: Row): Service => ({
  id: r.id,
  clinicId: r.clinic_id,
  name: r.name,
  description: r.description,
  category: r.category,
  durationMinutes: r.duration_minutes,
  priceCents: r.price_cents,
  bufferBeforeMinutes: r.buffer_before_minutes,
  bufferAfterMinutes: r.buffer_after_minutes,
  preparation: r.preparation,
  resourceType: r.resource_type,
  bookableByAssistant: r.bookable_by_assistant,
  active: r.active,
});

const mapTutor = (r: Row): Tutor => ({
  id: r.id,
  clinicId: r.clinic_id,
  phoneE164: r.phone_e164,
  name: r.name,
  email: r.email,
  remindersOptOut: r.reminders_opt_out,
  privacyConsentAt: r.privacy_consent_at ? new Date(r.privacy_consent_at) : null,
});

const mapPet = (r: Row): Pet => ({
  id: r.id,
  clinicId: r.clinic_id,
  tutorId: r.tutor_id,
  name: r.name,
  species: r.species,
  breed: r.breed,
  sex: r.sex,
  birthDate: r.birth_date,
  approxAgeMonths: r.approx_age_months,
  weightKg: r.weight_kg == null ? null : Number(r.weight_kg),
  neutered: r.neutered,
  surgeryClearedUntil: r.surgery_cleared_until,
});

const mapAppointment = (r: Row): Appointment => ({
  id: r.id,
  clinicId: r.clinic_id,
  vetId: r.vet_id,
  serviceId: r.service_id,
  tutorId: r.tutor_id,
  petId: r.pet_id,
  resourceId: r.resource_id,
  startsAt: new Date(r.starts_at),
  endsAt: new Date(r.ends_at),
  blockedStart: new Date(r.blocked_start),
  blockedEnd: new Date(r.blocked_end),
  status: r.status,
  source: r.source,
  notes: r.notes,
});

/**
 * Supabase implementation. Must be constructed with the service-role client
 * (server only); every query filters by clinic_id explicitly.
 */
export class SupabaseBookingRepository implements BookingRepository {
  constructor(private readonly db: SupabaseClient) {}

  async getClinicBySlug(slug: string) {
    const { data, error } = await this.db.from("clinics").select("*").eq("slug", slug).eq("active", true).maybeSingle();
    if (error) fail(error);
    return data ? mapClinic(data) : null;
  }

  async getClinic(clinicId: string) {
    const { data, error } = await this.db.from("clinics").select("*").eq("id", clinicId).eq("active", true).maybeSingle();
    if (error) fail(error);
    return data ? mapClinic(data) : null;
  }

  async listServices(clinicId: string) {
    const { data, error } = await this.db.from("services").select("*").eq("clinic_id", clinicId).eq("active", true).order("name");
    if (error) fail(error);
    return (data ?? []).map(mapService);
  }

  async getService(clinicId: string, serviceId: string) {
    const { data, error } = await this.db
      .from("services").select("*").eq("clinic_id", clinicId).eq("id", serviceId).eq("active", true).maybeSingle();
    if (error) fail(error);
    return data ? mapService(data) : null;
  }

  async listVets(clinicId: string): Promise<Vet[]> {
    const { data, error } = await this.db
      .from("veterinarians")
      .select("id, clinic_id, name, active, vet_services(service_id)")
      .eq("clinic_id", clinicId)
      .eq("active", true)
      .order("name");
    if (error) fail(error);
    return (data ?? []).map((r: Row) => ({
      id: r.id,
      clinicId: r.clinic_id,
      name: r.name,
      active: r.active,
      serviceIds: (r.vet_services ?? []).map((vs: Row) => vs.service_id),
    }));
  }

  async getScheduleData(
    clinicId: string,
    p: { vetIds: string[]; resourceType: ResourceType | null; from: Date; to: Date; excludeAppointmentId?: string },
  ): Promise<ScheduleData> {
    const from = p.from.toISOString();
    const to = p.to.toISOString();

    const [rules, exceptions, appts, blocks, resources] = await Promise.all([
      this.db.from("availability_rules").select("vet_id, weekday, start_time, end_time")
        .eq("clinic_id", clinicId).in("vet_id", p.vetIds),
      this.db.from("availability_exceptions").select("vet_id, kind, starts_at, ends_at")
        .eq("clinic_id", clinicId).lt("starts_at", to).gt("ends_at", from),
      this.db.from("appointments").select("id, vet_id, resource_id, blocked_start, blocked_end")
        .eq("clinic_id", clinicId).in("status", ["pending", "confirmed"])
        .lt("blocked_start", to).gt("blocked_end", from),
      this.db.from("external_busy_blocks").select("vet_id, starts_at, ends_at")
        .eq("clinic_id", clinicId).in("vet_id", p.vetIds).lt("starts_at", to).gt("ends_at", from),
      p.resourceType
        ? this.db.from("resources").select("id, name").eq("clinic_id", clinicId)
            .eq("type", p.resourceType).eq("active", true).order("name")
        : Promise.resolve({ data: [] as Row[], error: null }),
    ]);
    for (const r of [rules, exceptions, appts, blocks, resources]) if (r.error) fail(r.error);

    const activeAppts = (appts.data ?? []).filter((a: Row) => a.id !== p.excludeAppointmentId);
    const range = (s: string, e: string) => ({ startsAt: new Date(s), endsAt: new Date(e) });

    const out: ScheduleData = { rulesByVet: {}, exceptionsByVet: {}, busyByVet: {}, resources: [] };
    for (const vetId of p.vetIds) {
      out.rulesByVet[vetId] = (rules.data ?? [])
        .filter((r: Row) => r.vet_id === vetId)
        .map((r: Row) => ({ weekday: r.weekday, start: hm(r.start_time), end: hm(r.end_time) }));
      out.exceptionsByVet[vetId] = (exceptions.data ?? [])
        .filter((e: Row) => e.vet_id === null || e.vet_id === vetId)
        .map((e: Row) => ({ kind: e.kind, ...range(e.starts_at, e.ends_at) }));
      out.busyByVet[vetId] = [
        ...activeAppts.filter((a: Row) => a.vet_id === vetId).map((a: Row) => range(a.blocked_start, a.blocked_end)),
        ...(blocks.data ?? []).filter((b: Row) => b.vet_id === vetId).map((b: Row) => range(b.starts_at, b.ends_at)),
      ];
    }
    out.resources = (resources.data ?? []).map((r: Row) => ({
      id: r.id,
      busy: activeAppts.filter((a: Row) => a.resource_id === r.id).map((a: Row) => range(a.blocked_start, a.blocked_end)),
    }));
    return out;
  }

  async findTutorByPhone(clinicId: string, phoneE164: string) {
    const { data, error } = await this.db
      .from("tutors").select("*").eq("clinic_id", clinicId).eq("phone_e164", phoneE164).maybeSingle();
    if (error) fail(error);
    return data ? mapTutor(data) : null;
  }

  async createTutor(clinicId: string, d: NewTutor) {
    const { data, error } = await this.db
      .from("tutors")
      .insert({
        clinic_id: clinicId,
        phone_e164: d.phoneE164,
        name: d.name,
        email: d.email,
        reminders_opt_out: !d.remindersConsent,
        whatsapp_opt_in: d.channel === "whatsapp",
        privacy_consent_at: new Date().toISOString(),
        privacy_consent_version: d.privacyNoticeVersion,
      })
      .select("*")
      .single();
    if (error) fail(error);
    const consents = [
      { purpose: "privacy_notice", granted: true },
      { purpose: "reminders", granted: d.remindersConsent },
    ].map((c) => ({ ...c, clinic_id: clinicId, tutor_id: data.id, notice_version: d.privacyNoticeVersion, channel: d.channel }));
    const { error: consentError } = await this.db.from("consents").insert(consents);
    if (consentError) fail(consentError);
    return mapTutor(data);
  }

  async listPets(clinicId: string, tutorId: string) {
    const { data, error } = await this.db.from("pets").select("*").eq("clinic_id", clinicId).eq("tutor_id", tutorId).order("name");
    if (error) fail(error);
    return (data ?? []).map(mapPet);
  }

  async getPet(clinicId: string, petId: string) {
    const { data, error } = await this.db.from("pets").select("*").eq("clinic_id", clinicId).eq("id", petId).maybeSingle();
    if (error) fail(error);
    return data ? mapPet(data) : null;
  }

  async createPet(clinicId: string, tutorId: string, d: NewPet) {
    const { data, error } = await this.db
      .from("pets")
      .insert({
        clinic_id: clinicId,
        tutor_id: tutorId,
        name: d.name,
        species: d.species,
        breed: d.breed,
        sex: d.sex,
        birth_date: d.birthDate,
        approx_age_months: d.approxAgeMonths,
        weight_kg: d.weightKg,
        neutered: d.neutered,
      })
      .select("*")
      .single();
    if (error) fail(error);
    return mapPet(data);
  }

  async getAppointment(clinicId: string, id: string) {
    const { data, error } = await this.db.from("appointments").select("*").eq("clinic_id", clinicId).eq("id", id).maybeSingle();
    if (error) fail(error);
    return data ? mapAppointment(data) : null;
  }

  async listTutorAppointments(clinicId: string, tutorId: string, p: { from?: Date }) {
    let q = this.db.from("appointments").select("*").eq("clinic_id", clinicId).eq("tutor_id", tutorId);
    if (p.from) q = q.gte("ends_at", p.from.toISOString());
    const { data, error } = await q.order("starts_at").limit(50);
    if (error) fail(error);
    return (data ?? []).map(mapAppointment);
  }

  async bookAppointment(p: BookAppointmentParams) {
    const { data, error } = await this.db.rpc("book_appointment", {
      p_clinic_id: p.clinicId,
      p_vet_id: p.vetId,
      p_service_id: p.serviceId,
      p_tutor_id: p.tutorId,
      p_pet_id: p.petId,
      p_starts_at: p.startsAt.toISOString(),
      p_source: p.source,
      p_status: p.status,
      p_notes: p.notes,
      p_created_by: p.createdBy,
    });
    if (error) fail(error);
    return mapAppointment(data as Row);
  }

  async rescheduleAppointment(clinicId: string, id: string, newStartsAt: Date, newVetId?: string) {
    const { data, error } = await this.db.rpc("reschedule_appointment", {
      p_clinic_id: clinicId,
      p_appointment_id: id,
      p_new_starts_at: newStartsAt.toISOString(),
      p_new_vet_id: newVetId ?? null,
    });
    if (error) fail(error);
    return mapAppointment(data as Row);
  }

  async cancelAppointment(clinicId: string, id: string, reason: string | null) {
    const { data, error } = await this.db.rpc("cancel_appointment", {
      p_clinic_id: clinicId,
      p_appointment_id: id,
      p_reason: reason,
    });
    if (error) fail(error);
    return mapAppointment(data as Row);
  }
}
