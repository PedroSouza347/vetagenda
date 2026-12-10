import { randomUUID } from "node:crypto";
import type { WeeklyRule } from "@/lib/availability/engine";
import { localDate } from "@/lib/util/format";
import type { BookingRepository } from "./repository";
import {
  ACTIVE_STATUSES,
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
  type TimeRange,
  type Tutor,
  type Vet,
} from "./types";

interface Rule extends WeeklyRule {
  clinicId: string;
  vetId: string;
}
interface Exception {
  clinicId: string;
  vetId: string | null;
  kind: "block" | "extra";
  startsAt: Date;
  endsAt: Date;
}
interface Resource {
  id: string;
  clinicId: string;
  type: ResourceType;
  name: string;
  active: boolean;
}
interface BusyBlock {
  clinicId: string;
  vetId: string;
  startsAt: Date;
  endsAt: Date;
}

const overlap = (a: TimeRange, b: TimeRange) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;
const MIN = 60_000;

/**
 * In-memory implementation with the same semantics as the SQL functions
 * (exclusion constraints, external busy blocks, block exceptions, room pool,
 * surgery clearance). Used by tests and local demos without a database.
 */
export class MemoryBookingRepository implements BookingRepository {
  clinics: Clinic[] = [];
  services: Service[] = [];
  vets: Vet[] = [];
  rules: Rule[] = [];
  exceptions: Exception[] = [];
  resources: Resource[] = [];
  busyBlocks: BusyBlock[] = [];
  tutors: Tutor[] = [];
  pets: Pet[] = [];
  appointments: Appointment[] = [];
  consents: Array<{ clinicId: string; tutorId: string; purpose: string; granted: boolean }> = [];

  async getClinic(clinicId: string) {
    return this.clinics.find((c) => c.id === clinicId) ?? null;
  }
  async listServices(clinicId: string) {
    return this.services.filter((s) => s.clinicId === clinicId && s.active);
  }
  async getService(clinicId: string, serviceId: string) {
    return this.services.find((s) => s.clinicId === clinicId && s.id === serviceId && s.active) ?? null;
  }
  async listVets(clinicId: string) {
    return this.vets.filter((v) => v.clinicId === clinicId && v.active);
  }

  async getScheduleData(
    clinicId: string,
    p: { vetIds: string[]; resourceType: ResourceType | null; from: Date; to: Date; excludeAppointmentId?: string },
  ): Promise<ScheduleData> {
    const window: TimeRange = { startsAt: p.from, endsAt: p.to };
    const active = this.appointments.filter(
      (a) =>
        a.clinicId === clinicId &&
        ACTIVE_STATUSES.includes(a.status) &&
        a.id !== p.excludeAppointmentId &&
        overlap({ startsAt: a.blockedStart, endsAt: a.blockedEnd }, window),
    );
    const data: ScheduleData = { rulesByVet: {}, exceptionsByVet: {}, busyByVet: {}, resources: [] };
    for (const vetId of p.vetIds) {
      data.rulesByVet[vetId] = this.rules
        .filter((r) => r.clinicId === clinicId && r.vetId === vetId)
        .map(({ weekday, start, end }) => ({ weekday, start, end }));
      data.exceptionsByVet[vetId] = this.exceptions
        .filter((e) => e.clinicId === clinicId && (e.vetId === null || e.vetId === vetId) && overlap(e, window))
        .map(({ kind, startsAt, endsAt }) => ({ kind, startsAt, endsAt }));
      data.busyByVet[vetId] = [
        ...active.filter((a) => a.vetId === vetId).map((a) => ({ startsAt: a.blockedStart, endsAt: a.blockedEnd })),
        ...this.busyBlocks
          .filter((b) => b.clinicId === clinicId && b.vetId === vetId && overlap(b, window))
          .map(({ startsAt, endsAt }) => ({ startsAt, endsAt })),
      ];
    }
    if (p.resourceType) {
      data.resources = this.resources
        .filter((r) => r.clinicId === clinicId && r.type === p.resourceType && r.active)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((r) => ({
          id: r.id,
          busy: active.filter((a) => a.resourceId === r.id).map((a) => ({ startsAt: a.blockedStart, endsAt: a.blockedEnd })),
        }));
    }
    return data;
  }

  async findTutorByPhone(clinicId: string, phoneE164: string) {
    return this.tutors.find((t) => t.clinicId === clinicId && t.phoneE164 === phoneE164) ?? null;
  }

  async createTutor(clinicId: string, d: NewTutor) {
    if (await this.findTutorByPhone(clinicId, d.phoneE164)) throw new BookingError("validation", "tutor_exists");
    const tutor: Tutor = {
      id: randomUUID(),
      clinicId,
      phoneE164: d.phoneE164,
      name: d.name,
      email: d.email,
      remindersOptOut: !d.remindersConsent,
      privacyConsentAt: new Date(),
    };
    this.tutors.push(tutor);
    this.consents.push({ clinicId, tutorId: tutor.id, purpose: "privacy_notice", granted: true });
    this.consents.push({ clinicId, tutorId: tutor.id, purpose: "reminders", granted: d.remindersConsent });
    return tutor;
  }

  async listPets(clinicId: string, tutorId: string) {
    return this.pets.filter((p) => p.clinicId === clinicId && p.tutorId === tutorId);
  }
  async getPet(clinicId: string, petId: string) {
    return this.pets.find((p) => p.clinicId === clinicId && p.id === petId) ?? null;
  }
  async createPet(clinicId: string, tutorId: string, d: NewPet) {
    const pet: Pet = { id: randomUUID(), clinicId, tutorId, surgeryClearedUntil: null, ...d };
    this.pets.push(pet);
    return pet;
  }

  async getAppointment(clinicId: string, id: string) {
    return this.appointments.find((a) => a.clinicId === clinicId && a.id === id) ?? null;
  }
  async listTutorAppointments(clinicId: string, tutorId: string, p: { from?: Date }) {
    return this.appointments
      .filter((a) => a.clinicId === clinicId && a.tutorId === tutorId && (!p.from || a.endsAt >= p.from))
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  }

  // --- agenda writes: mirror supabase/migrations/*_booking_functions.sql ---

  private assertVetFree(clinicId: string, vetId: string, blocked: TimeRange, excludeId?: string) {
    const clash =
      this.appointments.some(
        (a) =>
          a.vetId === vetId &&
          a.id !== excludeId &&
          ACTIVE_STATUSES.includes(a.status) &&
          overlap({ startsAt: a.blockedStart, endsAt: a.blockedEnd }, blocked),
      ) ||
      this.busyBlocks.some((b) => b.vetId === vetId && overlap(b, blocked)) ||
      this.exceptions.some(
        (e) => e.clinicId === clinicId && e.kind === "block" && (e.vetId === null || e.vetId === vetId) && overlap(e, blocked),
      );
    if (clash) throw new BookingError("slot_taken");
  }

  private pickResource(clinicId: string, type: ResourceType | null, blocked: TimeRange, prefer?: string | null, excludeId?: string) {
    if (!type) return null;
    const candidates = this.resources
      .filter((r) => r.clinicId === clinicId && r.type === type && r.active)
      .sort((a, b) => Number(b.id === prefer) - Number(a.id === prefer) || a.name.localeCompare(b.name));
    const free = candidates.find(
      (r) =>
        !this.appointments.some(
          (a) =>
            a.resourceId === r.id &&
            a.id !== excludeId &&
            ACTIVE_STATUSES.includes(a.status) &&
            overlap({ startsAt: a.blockedStart, endsAt: a.blockedEnd }, blocked),
        ),
    );
    if (!free) throw new BookingError("slot_taken", "no_free_resource");
    return free.id;
  }

  private ranges(s: Service, startsAt: Date) {
    const endsAt = new Date(startsAt.getTime() + s.durationMinutes * MIN);
    return {
      endsAt,
      blocked: {
        startsAt: new Date(startsAt.getTime() - s.bufferBeforeMinutes * MIN),
        endsAt: new Date(endsAt.getTime() + s.bufferAfterMinutes * MIN),
      },
    };
  }

  private async assertSurgeryCleared(clinicId: string, s: Service, petId: string, startsAt: Date) {
    if (s.category !== "surgery") return;
    const clinic = await this.getClinic(clinicId);
    const pet = await this.getPet(clinicId, petId);
    const day = localDate(startsAt, clinic?.timezone ?? "America/Sao_Paulo");
    if (!pet?.surgeryClearedUntil || pet.surgeryClearedUntil < day) throw new BookingError("surgery_requires_clearance");
  }

  async bookAppointment(p: BookAppointmentParams) {
    const s = await this.getService(p.clinicId, p.serviceId);
    if (!s) throw new BookingError("not_found", "service");
    if (s.category === "hospitalization") throw new BookingError("hospitalization_not_bookable");
    const vet = this.vets.find((v) => v.clinicId === p.clinicId && v.id === p.vetId && v.active && v.serviceIds.includes(s.id));
    if (!vet) throw new BookingError("not_found", "vet");
    const pet = await this.getPet(p.clinicId, p.petId);
    if (!pet || pet.tutorId !== p.tutorId) throw new BookingError("not_found", "pet");
    await this.assertSurgeryCleared(p.clinicId, s, p.petId, p.startsAt);

    const { endsAt, blocked } = this.ranges(s, p.startsAt);
    this.assertVetFree(p.clinicId, p.vetId, blocked);
    const resourceId = this.pickResource(p.clinicId, s.resourceType, blocked);

    const appt: Appointment = {
      id: randomUUID(),
      clinicId: p.clinicId,
      vetId: p.vetId,
      serviceId: p.serviceId,
      tutorId: p.tutorId,
      petId: p.petId,
      resourceId,
      startsAt: p.startsAt,
      endsAt,
      blockedStart: blocked.startsAt,
      blockedEnd: blocked.endsAt,
      status: p.status,
      source: p.source,
      notes: p.notes,
    };
    this.appointments.push(appt);
    return appt;
  }

  async rescheduleAppointment(clinicId: string, id: string, newStartsAt: Date, newVetId?: string) {
    const a = await this.getAppointment(clinicId, id);
    if (!a) throw new BookingError("not_found", "appointment");
    if (!ACTIVE_STATUSES.includes(a.status)) throw new BookingError("invalid_status");
    const s = this.services.find((x) => x.id === a.serviceId)!;
    const vetId = newVetId ?? a.vetId;
    if (vetId !== a.vetId && !this.vets.some((v) => v.clinicId === clinicId && v.id === vetId && v.active && v.serviceIds.includes(s.id))) {
      throw new BookingError("not_found", "vet");
    }
    await this.assertSurgeryCleared(clinicId, s, a.petId, newStartsAt);
    const { endsAt, blocked } = this.ranges(s, newStartsAt);
    this.assertVetFree(clinicId, vetId, blocked, a.id);
    const resourceId = this.pickResource(clinicId, s.resourceType, blocked, a.resourceId, a.id);
    Object.assign(a, { vetId, resourceId, startsAt: newStartsAt, endsAt, blockedStart: blocked.startsAt, blockedEnd: blocked.endsAt });
    return a;
  }

  async cancelAppointment(clinicId: string, id: string, _reason: string | null) {
    const a = await this.getAppointment(clinicId, id);
    if (!a) throw new BookingError("not_found", "appointment");
    if (!ACTIVE_STATUSES.includes(a.status)) throw new BookingError("invalid_status");
    a.status = "cancelled";
    return a;
  }
}
