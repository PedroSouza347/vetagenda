import type { AvailabilityException, WeeklyRule } from "@/lib/availability/engine";

export type ServiceCategory =
  | "consultation"
  | "follow_up"
  | "vaccine"
  | "exam_lab"
  | "exam_imaging"
  | "pre_surgical"
  | "surgery"
  | "hospitalization";

export type ResourceType = "consult_room" | "surgery_room" | "imaging_room" | "hospital_bed";
export type AppointmentStatus = "pending" | "confirmed" | "completed" | "cancelled" | "no_show";
export type AppointmentSource = "assistant_web" | "assistant_voice" | "whatsapp" | "dashboard";
export type ConversationChannel = "web_text" | "web_voice" | "whatsapp";
export type PetSpecies = "dog" | "cat" | "bird" | "rabbit" | "rodent" | "reptile" | "other";
export type PetSex = "male" | "female" | "unknown";

export const ACTIVE_STATUSES: readonly AppointmentStatus[] = ["pending", "confirmed"];

export interface Clinic {
  id: string;
  slug: string;
  name: string;
  phoneE164: string | null;
  email: string | null;
  address: string | null;
  about: string | null;
  timezone: string;
  slotStepMinutes: number;
  minBookingLeadMinutes: number;
  bookingHorizonDays: number;
  minCancelNoticeMinutes: number;
  autoConfirmAssistantBookings: boolean;
  privacyNoticeVersion: string;
}

export interface Service {
  id: string;
  clinicId: string;
  name: string;
  description: string | null;
  category: ServiceCategory;
  durationMinutes: number;
  priceCents: number | null;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  preparation: string | null;
  resourceType: ResourceType | null;
  bookableByAssistant: boolean;
  active: boolean;
}

export interface Vet {
  id: string;
  clinicId: string;
  name: string;
  active: boolean;
  serviceIds: string[];
}

export interface Tutor {
  id: string;
  clinicId: string;
  phoneE164: string;
  name: string;
  email: string | null;
  remindersOptOut: boolean;
  privacyConsentAt: Date | null;
}

export interface Pet {
  id: string;
  clinicId: string;
  tutorId: string;
  name: string;
  species: PetSpecies;
  breed: string | null;
  sex: PetSex;
  birthDate: string | null;
  approxAgeMonths: number | null;
  weightKg: number | null;
  neutered: boolean | null;
  /** Local date "yyyy-MM-dd" up to which surgery may be booked. */
  surgeryClearedUntil: string | null;
}

export interface Appointment {
  id: string;
  clinicId: string;
  vetId: string;
  serviceId: string;
  tutorId: string;
  petId: string;
  resourceId: string | null;
  startsAt: Date;
  endsAt: Date;
  blockedStart: Date;
  blockedEnd: Date;
  status: AppointmentStatus;
  source: AppointmentSource;
  notes: string | null;
}

export interface TimeRange {
  startsAt: Date;
  endsAt: Date;
}

export interface ScheduleData {
  rulesByVet: Record<string, WeeklyRule[]>;
  /** Exceptions per vet, already including clinic-wide blocks. */
  exceptionsByVet: Record<string, AvailabilityException[]>;
  /** Blocked ranges of active appointments plus external busy blocks. */
  busyByVet: Record<string, TimeRange[]>;
  resources: Array<{ id: string; busy: TimeRange[] }>;
}

export interface NewTutor {
  phoneE164: string;
  name: string;
  email: string | null;
  privacyNoticeVersion: string;
  remindersConsent: boolean;
  channel: ConversationChannel;
}

export interface NewPet {
  name: string;
  species: PetSpecies;
  breed: string | null;
  sex: PetSex;
  birthDate: string | null;
  approxAgeMonths: number | null;
  weightKg: number | null;
  neutered: boolean | null;
}

export interface BookAppointmentParams {
  clinicId: string;
  vetId: string;
  serviceId: string;
  tutorId: string;
  petId: string;
  startsAt: Date;
  source: AppointmentSource;
  status: "pending" | "confirmed";
  notes: string | null;
  createdBy: string | null;
}

export type BookingErrorCode =
  | "slot_taken"
  | "surgery_requires_clearance"
  | "hospitalization_not_bookable"
  | "not_bookable_by_assistant"
  | "outside_availability"
  | "outside_booking_horizon"
  | "cancel_notice_too_short"
  | "not_found"
  | "invalid_status"
  | "forbidden"
  | "phone_not_verified"
  | "consent_required"
  | "validation";

export class BookingError extends Error {
  constructor(
    public readonly code: BookingErrorCode,
    message?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
    this.name = "BookingError";
  }
}
