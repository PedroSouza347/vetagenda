import type {
  Appointment,
  BookAppointmentParams,
  Clinic,
  NewPet,
  NewTutor,
  Pet,
  ResourceType,
  ScheduleData,
  Service,
  Tutor,
  Vet,
} from "./types";

/**
 * Data access used by the booking service and the assistant tools.
 * Every method takes clinicId and must never return rows from another clinic.
 *
 * Write methods that touch the agenda (book/reschedule/cancel) must be atomic
 * and enforce no-overlap at the storage level, throwing BookingError
 * ("slot_taken", "surgery_requires_clearance", "not_found", "invalid_status").
 */
export interface BookingRepository {
  getClinic(clinicId: string): Promise<Clinic | null>;
  listServices(clinicId: string): Promise<Service[]>;
  getService(clinicId: string, serviceId: string): Promise<Service | null>;
  listVets(clinicId: string): Promise<Vet[]>;

  getScheduleData(
    clinicId: string,
    params: {
      vetIds: string[];
      resourceType: ResourceType | null;
      from: Date;
      to: Date;
      excludeAppointmentId?: string;
    },
  ): Promise<ScheduleData>;

  findTutorByPhone(clinicId: string, phoneE164: string): Promise<Tutor | null>;
  createTutor(clinicId: string, data: NewTutor): Promise<Tutor>;
  listPets(clinicId: string, tutorId: string): Promise<Pet[]>;
  getPet(clinicId: string, petId: string): Promise<Pet | null>;
  createPet(clinicId: string, tutorId: string, data: NewPet): Promise<Pet>;

  getAppointment(clinicId: string, appointmentId: string): Promise<Appointment | null>;
  listTutorAppointments(clinicId: string, tutorId: string, params: { from?: Date }): Promise<Appointment[]>;

  bookAppointment(params: BookAppointmentParams): Promise<Appointment>;
  rescheduleAppointment(clinicId: string, appointmentId: string, newStartsAt: Date, newVetId?: string): Promise<Appointment>;
  cancelAppointment(clinicId: string, appointmentId: string, reason: string | null): Promise<Appointment>;
}
