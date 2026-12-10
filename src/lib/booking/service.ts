import { DateTime } from "luxon";
import { type Slot, computeAvailability } from "@/lib/availability/engine";
import { localDate } from "@/lib/util/format";
import type { BookingRepository } from "./repository";
import {
  ACTIVE_STATUSES,
  type Appointment,
  type AppointmentSource,
  BookingError,
  type Clinic,
  type Pet,
  type Service,
  type Vet,
} from "./types";

export type Actor = "assistant" | "staff";

export interface FindSlotsParams {
  clinicId: string;
  serviceId: string;
  fromDate: string;
  toDate: string;
  vetId?: string;
  timeOfDay?: { from: string; to: string };
  limit?: number;
  excludeAppointmentId?: string;
  now: Date;
  actor: Actor;
}

/**
 * Orchestrates the availability engine and the repository. Used by the
 * assistant tools and by dashboard server actions, so the rules live in one place.
 */
export class BookingService {
  constructor(private readonly repo: BookingRepository) {}

  async requireClinic(clinicId: string): Promise<Clinic> {
    const clinic = await this.repo.getClinic(clinicId);
    if (!clinic) throw new BookingError("not_found", "clinic");
    return clinic;
  }

  async requireService(clinicId: string, serviceId: string, actor: Actor): Promise<Service> {
    const service = await this.repo.getService(clinicId, serviceId);
    if (!service) throw new BookingError("not_found", "service");
    if (service.category === "hospitalization") throw new BookingError("hospitalization_not_bookable");
    if (actor === "assistant" && !service.bookableByAssistant) throw new BookingError("not_bookable_by_assistant");
    return service;
  }

  /** Surgery needs a valid pre-surgical clearance on the day of the procedure. */
  assertSurgeryAllowed(service: Service, pet: Pet, startsAt: Date, timezone: string) {
    if (service.category !== "surgery") return;
    const day = localDate(startsAt, timezone);
    if (!pet.surgeryClearedUntil || pet.surgeryClearedUntil < day) {
      throw new BookingError("surgery_requires_clearance");
    }
  }

  isSurgeryCleared(pet: Pet, onDate: string): boolean {
    return pet.surgeryClearedUntil != null && pet.surgeryClearedUntil >= onDate;
  }

  async findPreSurgicalService(clinicId: string): Promise<Service | null> {
    const services = await this.repo.listServices(clinicId);
    return services.find((s) => s.category === "pre_surgical" && s.bookableByAssistant) ?? null;
  }

  async findSlots(p: FindSlotsParams): Promise<{ clinic: Clinic; service: Service; vets: Vet[]; slots: Slot[] }> {
    const clinic = await this.requireClinic(p.clinicId);
    const service = await this.requireService(p.clinicId, p.serviceId, p.actor);

    const today = DateTime.fromJSDate(p.now, { zone: clinic.timezone }).startOf("day");
    let from = DateTime.fromISO(p.fromDate, { zone: clinic.timezone }).startOf("day");
    let to = DateTime.fromISO(p.toDate, { zone: clinic.timezone }).startOf("day");
    if (!from.isValid || !to.isValid || to < from) throw new BookingError("validation", "invalid_date_range");
    if (from < today) from = today;
    if (p.actor === "assistant") {
      const horizon = today.plus({ days: clinic.bookingHorizonDays });
      if (from > horizon) throw new BookingError("outside_booking_horizon", undefined, { maxDate: horizon.toISODate() });
      if (to > horizon) to = horizon;
    }
    if (to < from) return { clinic, service, vets: [], slots: [] };

    const vets = (await this.repo.listVets(p.clinicId)).filter(
      (v) => v.serviceIds.includes(service.id) && (!p.vetId || v.id === p.vetId),
    );
    if (vets.length === 0) return { clinic, service, vets, slots: [] };

    const schedule = await this.repo.getScheduleData(p.clinicId, {
      vetIds: vets.map((v) => v.id),
      resourceType: service.resourceType,
      // Pad by one day so buffers and multi-hour blocks at the edges are seen.
      from: from.minus({ days: 1 }).toJSDate(),
      to: to.plus({ days: 2 }).toJSDate(),
      excludeAppointmentId: p.excludeAppointmentId,
    });

    const slots = computeAvailability({
      timezone: clinic.timezone,
      fromDate: from.toISODate()!,
      toDate: to.toISODate()!,
      service: {
        durationMinutes: service.durationMinutes,
        bufferBeforeMinutes: service.bufferBeforeMinutes,
        bufferAfterMinutes: service.bufferAfterMinutes,
        requiresResource: service.resourceType !== null,
      },
      vets: vets.map((v) => ({
        vetId: v.id,
        rules: schedule.rulesByVet[v.id] ?? [],
        exceptions: schedule.exceptionsByVet[v.id] ?? [],
        busy: schedule.busyByVet[v.id] ?? [],
      })),
      resources: schedule.resources.map((r) => ({ resourceId: r.id, busy: r.busy })),
      slotStepMinutes: clinic.slotStepMinutes,
      minLeadMinutes: p.actor === "assistant" ? clinic.minBookingLeadMinutes : 0,
      now: p.now,
      timeOfDay: p.timeOfDay,
      limit: p.limit,
    });

    return { clinic, service, vets, slots };
  }

  /** Re-runs the engine for the day of `startsAt` and returns the matching slot. */
  private async resolveSlot(p: {
    clinic: Clinic;
    serviceId: string;
    startsAt: Date;
    vetId?: string;
    excludeAppointmentId?: string;
    now: Date;
    actor: Actor;
  }): Promise<Slot> {
    const day = localDate(p.startsAt, p.clinic.timezone);
    const { slots } = await this.findSlots({
      clinicId: p.clinic.id,
      serviceId: p.serviceId,
      fromDate: day,
      toDate: day,
      vetId: p.vetId,
      excludeAppointmentId: p.excludeAppointmentId,
      now: p.now,
      actor: p.actor,
    });
    const slot = slots.find((s) => s.startsAt.getTime() === p.startsAt.getTime());
    if (!slot) throw new BookingError("outside_availability");
    return slot;
  }

  async book(p: {
    clinicId: string;
    serviceId: string;
    tutorId: string;
    petId: string;
    startsAt: Date;
    vetId?: string;
    source: AppointmentSource;
    notes?: string | null;
    createdBy?: string | null;
    now: Date;
    actor: Actor;
  }): Promise<Appointment> {
    const clinic = await this.requireClinic(p.clinicId);
    const service = await this.requireService(p.clinicId, p.serviceId, p.actor);
    const pet = await this.repo.getPet(p.clinicId, p.petId);
    if (!pet || pet.tutorId !== p.tutorId) throw new BookingError("not_found", "pet");
    this.assertSurgeryAllowed(service, pet, p.startsAt, clinic.timezone);

    // The availability engine is the single source of truth for every actor; staff only skip the
    // lead time and booking horizon that apply to the assistant.
    const slot = await this.resolveSlot({ clinic, serviceId: service.id, startsAt: p.startsAt, vetId: p.vetId, now: p.now, actor: p.actor });
    const vetId = slot.vetId;

    const status = p.actor === "staff" || clinic.autoConfirmAssistantBookings ? "confirmed" : "pending";
    return this.repo.bookAppointment({
      clinicId: p.clinicId,
      vetId,
      serviceId: service.id,
      tutorId: p.tutorId,
      petId: p.petId,
      startsAt: p.startsAt,
      source: p.source,
      status,
      notes: p.notes ?? null,
      createdBy: p.createdBy ?? null,
    });
  }

  async reschedule(p: {
    clinicId: string;
    appointmentId: string;
    newStartsAt: Date;
    vetId?: string;
    /** When set, the appointment must belong to this tutor. */
    tutorId?: string;
    now: Date;
    actor: Actor;
  }): Promise<Appointment> {
    const clinic = await this.requireClinic(p.clinicId);
    const appt = await this.requireOwnedAppointment(p.clinicId, p.appointmentId, p.tutorId);
    if (!ACTIVE_STATUSES.includes(appt.status)) throw new BookingError("invalid_status");
    if (p.actor === "assistant") this.assertCancelNotice(clinic, appt, p.now);

    const service = await this.requireService(p.clinicId, appt.serviceId, p.actor);
    const pet = await this.repo.getPet(p.clinicId, appt.petId);
    if (!pet) throw new BookingError("not_found", "pet");
    this.assertSurgeryAllowed(service, pet, p.newStartsAt, clinic.timezone);

    let vetId: string;
    if (p.actor === "staff") {
      const slot = await this.resolveSlot({
        clinic, serviceId: service.id, startsAt: p.newStartsAt, vetId: p.vetId ?? appt.vetId,
        excludeAppointmentId: appt.id, now: p.now, actor: p.actor,
      });
      vetId = slot.vetId;
    } else {
      // Prefer the same vet; fall back to any vet if the tutor did not ask for one.
      const preferred = p.vetId ?? appt.vetId;
      const slot = await this.resolveSlot({
        clinic, serviceId: service.id, startsAt: p.newStartsAt, vetId: preferred,
        excludeAppointmentId: appt.id, now: p.now, actor: p.actor,
      }).catch(async (e) => {
        if (p.vetId || !(e instanceof BookingError)) throw e;
        return this.resolveSlot({
          clinic, serviceId: service.id, startsAt: p.newStartsAt, excludeAppointmentId: appt.id, now: p.now, actor: p.actor,
        });
      });
      vetId = slot.vetId;
    }
    return this.repo.rescheduleAppointment(p.clinicId, appt.id, p.newStartsAt, vetId === appt.vetId ? undefined : vetId);
  }

  async cancel(p: {
    clinicId: string;
    appointmentId: string;
    reason?: string | null;
    tutorId?: string;
    now: Date;
    actor: Actor;
  }): Promise<Appointment> {
    const clinic = await this.requireClinic(p.clinicId);
    const appt = await this.requireOwnedAppointment(p.clinicId, p.appointmentId, p.tutorId);
    if (!ACTIVE_STATUSES.includes(appt.status)) throw new BookingError("invalid_status");
    if (p.actor === "assistant") this.assertCancelNotice(clinic, appt, p.now);
    return this.repo.cancelAppointment(p.clinicId, appt.id, p.reason ?? null);
  }

  private async requireOwnedAppointment(clinicId: string, appointmentId: string, tutorId?: string) {
    const appt = await this.repo.getAppointment(clinicId, appointmentId);
    // Same error for "missing" and "not yours", so ids cannot be probed.
    if (!appt || (tutorId && appt.tutorId !== tutorId)) throw new BookingError("not_found", "appointment");
    return appt;
  }

  private assertCancelNotice(clinic: Clinic, appt: Appointment, now: Date) {
    if (appt.startsAt <= now) throw new BookingError("invalid_status", "appointment_in_past");
    const minutesLeft = (appt.startsAt.getTime() - now.getTime()) / 60_000;
    if (minutesLeft < clinic.minCancelNoticeMinutes) {
      throw new BookingError("cancel_notice_too_short", undefined, { minNoticeMinutes: clinic.minCancelNoticeMinutes });
    }
  }
}
