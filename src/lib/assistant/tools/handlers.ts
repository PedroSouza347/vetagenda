import { DateTime } from "luxon";
import type { BookingRepository } from "@/lib/booking/repository";
import { BookingService } from "@/lib/booking/service";
import {
  type Appointment,
  type AppointmentSource,
  type AppointmentStatus,
  BookingError,
  type BookingErrorCode,
  type Clinic,
  type ConversationChannel,
  type Pet,
  type Tutor,
} from "@/lib/booking/types";
import { formatBRL, formatDateTimeBR, toLocalISO } from "@/lib/util/format";
import { normalizePhone } from "@/lib/util/phone";
import { type ToolInput, type ToolName, toolSchemas } from "./schemas";

export interface ToolContext {
  /** Resolved by the server from the URL slug or the WhatsApp phone_number_id. */
  clinicId: string;
  /** E.164 phone proven by the channel (WhatsApp sender or SMS code). Null until verified. */
  verifiedPhone: string | null;
  channel: ConversationChannel;
  /** True when the tutor accepted the privacy notice through the channel UI (web form). */
  privacyConsentGiven?: boolean;
  repo: BookingRepository;
  now?: () => Date;
}

export type ToolResult =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: BookingErrorCode | "internal_error"; message: string; details?: unknown } };

/** Messages in pt-BR so the model can relay them to the tutor. */
const ERROR_MESSAGES: Record<BookingErrorCode | "internal_error", string> = {
  slot_taken: "Esse horário acabou de ser ocupado. Consulte a disponibilidade novamente e ofereça outro horário.",
  surgery_requires_clearance:
    "A cirurgia só pode ser agendada após avaliação pré-cirúrgica com liberação do veterinário. Ofereça a consulta de avaliação pré-cirúrgica.",
  hospitalization_not_bookable: "Internações são agendadas somente pela equipe da clínica. Oriente o tutor a falar com a recepção.",
  not_bookable_by_assistant: "Este serviço não pode ser agendado pelo assistente. Oriente o tutor a falar com a recepção.",
  outside_availability: "Esse horário não está disponível. Consulte a disponibilidade e ofereça apenas horários retornados.",
  outside_booking_horizon: "A agenda ainda não está aberta para essa data.",
  cancel_notice_too_short: "O prazo mínimo para alterar ou cancelar pelo assistente já passou. Oriente o tutor a ligar para a clínica.",
  not_found: "Registro não encontrado.",
  invalid_status: "Este agendamento não pode mais ser alterado.",
  forbidden: "Operação não permitida para este telefone.",
  phone_not_verified: "O telefone do tutor ainda não foi verificado nesta conversa.",
  consent_required: "É necessário que o tutor aceite o aviso de privacidade antes do cadastro.",
  validation: "Dados inválidos.",
  internal_error: "Erro interno. Peça desculpas e sugira tentar novamente em instantes.",
};

const STATUS_LABELS: Record<AppointmentStatus, string> = {
  pending: "aguardando confirmação",
  confirmed: "confirmado",
  completed: "realizado",
  cancelled: "cancelado",
  no_show: "não compareceu",
};

const PERIODS = {
  morning: { from: "06:00", to: "12:00" },
  afternoon: { from: "12:00", to: "18:00" },
  evening: { from: "18:00", to: "23:59" },
} as const;

const MAX_RANGE_DAYS = 14;
const MAX_SLOTS = 12;

function sourceFor(channel: ConversationChannel): AppointmentSource {
  return channel === "whatsapp" ? "whatsapp" : channel === "web_voice" ? "assistant_voice" : "assistant_web";
}

function petView(p: Pet) {
  return {
    id: p.id,
    name: p.name,
    species: p.species,
    breed: p.breed,
    surgery_cleared_until: p.surgeryClearedUntil,
  };
}

async function requireTutor(ctx: ToolContext): Promise<Tutor> {
  if (!ctx.verifiedPhone) throw new BookingError("phone_not_verified");
  const tutor = await ctx.repo.findTutorByPhone(ctx.clinicId, ctx.verifiedPhone);
  if (!tutor) throw new BookingError("not_found", "tutor_not_registered");
  return tutor;
}

async function appointmentView(ctx: ToolContext, clinic: Clinic, a: Appointment) {
  const [services, vets, pet] = await Promise.all([
    ctx.repo.listServices(ctx.clinicId),
    ctx.repo.listVets(ctx.clinicId),
    ctx.repo.getPet(ctx.clinicId, a.petId),
  ]);
  const service = services.find((s) => s.id === a.serviceId);
  return {
    id: a.id,
    service: service?.name ?? null,
    preparation: service?.preparation ?? null,
    pet: pet?.name ?? null,
    vet: vets.find((v) => v.id === a.vetId)?.name ?? null,
    starts_at: toLocalISO(a.startsAt, clinic.timezone),
    label: formatDateTimeBR(a.startsAt, clinic.timezone),
    status: a.status,
    status_label: STATUS_LABELS[a.status],
  };
}

type Handler<N extends ToolName> = (input: ToolInput<N>, ctx: ToolContext, now: Date) => Promise<unknown>;

const handlers: { [N in ToolName]: Handler<N> } = {
  async get_clinic_info(_input, ctx) {
    const svc = new BookingService(ctx.repo);
    const clinic = await svc.requireClinic(ctx.clinicId);
    const [services, vets] = await Promise.all([ctx.repo.listServices(ctx.clinicId), ctx.repo.listVets(ctx.clinicId)]);
    return {
      name: clinic.name,
      address: clinic.address,
      phone: clinic.phoneE164,
      email: clinic.email,
      about: clinic.about,
      timezone: clinic.timezone,
      veterinarians: vets.map((v) => ({ id: v.id, name: v.name })),
      services: services.map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        duration_minutes: s.durationMinutes,
        price: formatBRL(s.priceCents),
        preparation: s.preparation,
        bookable_by_assistant: s.bookableByAssistant && s.category !== "hospitalization",
        requires_surgical_clearance: s.category === "surgery",
      })),
    };
  },

  async find_tutor_by_phone(input, ctx) {
    if (!ctx.verifiedPhone) throw new BookingError("phone_not_verified");
    if (input.phone) {
      const requested = normalizePhone(input.phone);
      if (!requested) throw new BookingError("validation", "invalid_phone");
      // The model cannot look up anyone other than the verified caller.
      if (requested !== ctx.verifiedPhone) throw new BookingError("forbidden");
    }
    const tutor = await ctx.repo.findTutorByPhone(ctx.clinicId, ctx.verifiedPhone);
    if (!tutor) return { found: false };
    const pets = await ctx.repo.listPets(ctx.clinicId, tutor.id);
    return {
      found: true,
      tutor: { name: tutor.name, has_email: tutor.email != null, reminders_opt_out: tutor.remindersOptOut },
      pets: pets.map(petView),
    };
  },

  async register_tutor_and_pet(input, ctx) {
    if (!ctx.verifiedPhone) throw new BookingError("phone_not_verified");
    const svc = new BookingService(ctx.repo);
    const clinic = await svc.requireClinic(ctx.clinicId);

    let tutor = await ctx.repo.findTutorByPhone(ctx.clinicId, ctx.verifiedPhone);
    let tutorCreated = false;
    if (!tutor) {
      if (input.privacy_consent !== true && ctx.privacyConsentGiven !== true) throw new BookingError("consent_required");
      if (!input.tutor_name) throw new BookingError("validation", "tutor_name_required");
      tutor = await ctx.repo.createTutor(ctx.clinicId, {
        phoneE164: ctx.verifiedPhone,
        name: input.tutor_name,
        email: input.email ?? null,
        privacyNoticeVersion: clinic.privacyNoticeVersion,
        remindersConsent: input.reminders_consent,
        channel: ctx.channel,
      });
      tutorCreated = true;
    }

    const existing = (await ctx.repo.listPets(ctx.clinicId, tutor.id)).find(
      (p) => p.name.localeCompare(input.pet.name, "pt-BR", { sensitivity: "base" }) === 0 && p.species === input.pet.species,
    );
    if (existing) return { tutor_created: tutorCreated, pet_already_registered: true, pet: petView(existing) };

    const pet = await ctx.repo.createPet(ctx.clinicId, tutor.id, {
      name: input.pet.name,
      species: input.pet.species,
      breed: input.pet.breed ?? null,
      sex: input.pet.sex,
      birthDate: input.pet.birth_date ?? null,
      approxAgeMonths: input.pet.approx_age_months ?? null,
      weightKg: input.pet.weight_kg ?? null,
      neutered: input.pet.neutered ?? null,
    });
    return { tutor_created: tutorCreated, pet_already_registered: false, pet: petView(pet) };
  },

  async check_availability(input, ctx, now) {
    const svc = new BookingService(ctx.repo);
    const clinic = await svc.requireClinic(ctx.clinicId);
    const service = await svc.requireService(ctx.clinicId, input.service_id, "assistant");

    const dateTo = input.date_to ?? input.date_from;
    const span = DateTime.fromISO(dateTo).diff(DateTime.fromISO(input.date_from), "days").days;
    if (span < 0) throw new BookingError("validation", "date_to_before_date_from");
    if (span > MAX_RANGE_DAYS) throw new BookingError("validation", `max_range_${MAX_RANGE_DAYS}_days`);

    let clearedUntil: string | null = null;
    if (service.category === "surgery") {
      if (!input.pet_id) throw new BookingError("validation", "pet_id_required_for_surgery");
      const tutor = await requireTutor(ctx);
      const pet = await ctx.repo.getPet(ctx.clinicId, input.pet_id);
      if (!pet || pet.tutorId !== tutor.id) throw new BookingError("not_found", "pet");
      if (!svc.isSurgeryCleared(pet, input.date_from)) {
        const alt = await svc.findPreSurgicalService(ctx.clinicId);
        throw new BookingError("surgery_requires_clearance", undefined, {
          alternative_service: alt ? { id: alt.id, name: alt.name, duration_minutes: alt.durationMinutes } : null,
        });
      }
      clearedUntil = pet.surgeryClearedUntil;
    }

    const { slots, vets } = await svc.findSlots({
      clinicId: ctx.clinicId,
      serviceId: service.id,
      fromDate: input.date_from,
      toDate: clearedUntil && clearedUntil < dateTo ? clearedUntil : dateTo,
      vetId: input.vet_id ?? undefined,
      timeOfDay: input.period === "any" ? undefined : PERIODS[input.period],
      limit: MAX_SLOTS,
      now,
      actor: "assistant",
    });
    const vetName = new Map(vets.map((v) => [v.id, v.name]));

    return {
      service: {
        id: service.id,
        name: service.name,
        duration_minutes: service.durationMinutes,
        price: formatBRL(service.priceCents),
        preparation: service.preparation,
      },
      timezone: clinic.timezone,
      slots: slots.map((s) => ({
        starts_at: toLocalISO(s.startsAt, clinic.timezone),
        label: formatDateTimeBR(s.startsAt, clinic.timezone),
        vet_id: s.vetId,
        vet_name: vetName.get(s.vetId) ?? null,
      })),
      truncated: slots.length === MAX_SLOTS,
    };
  },

  async create_appointment(input, ctx, now) {
    const tutor = await requireTutor(ctx);
    const svc = new BookingService(ctx.repo);
    const clinic = await svc.requireClinic(ctx.clinicId);
    const appt = await svc.book({
      clinicId: ctx.clinicId,
      serviceId: input.service_id,
      tutorId: tutor.id,
      petId: input.pet_id,
      startsAt: new Date(input.starts_at),
      vetId: input.vet_id ?? undefined,
      source: sourceFor(ctx.channel),
      notes: input.notes ?? null,
      now,
      actor: "assistant",
    });
    return { appointment: await appointmentView(ctx, clinic, appt) };
  },

  async reschedule_appointment(input, ctx, now) {
    const tutor = await requireTutor(ctx);
    const svc = new BookingService(ctx.repo);
    const clinic = await svc.requireClinic(ctx.clinicId);
    const appt = await svc.reschedule({
      clinicId: ctx.clinicId,
      appointmentId: input.appointment_id,
      newStartsAt: new Date(input.new_starts_at),
      vetId: input.vet_id ?? undefined,
      tutorId: tutor.id,
      now,
      actor: "assistant",
    });
    return { appointment: await appointmentView(ctx, clinic, appt) };
  },

  async cancel_appointment(input, ctx, now) {
    const tutor = await requireTutor(ctx);
    const svc = new BookingService(ctx.repo);
    const clinic = await svc.requireClinic(ctx.clinicId);
    const appt = await svc.cancel({
      clinicId: ctx.clinicId,
      appointmentId: input.appointment_id,
      reason: input.reason ?? null,
      tutorId: tutor.id,
      now,
      actor: "assistant",
    });
    return { appointment: await appointmentView(ctx, clinic, appt) };
  },

  async list_tutor_appointments(input, ctx, now) {
    const tutor = await requireTutor(ctx);
    const svc = new BookingService(ctx.repo);
    const clinic = await svc.requireClinic(ctx.clinicId);
    const list = await ctx.repo.listTutorAppointments(ctx.clinicId, tutor.id, { from: input.include_past ? undefined : now });
    const visible = input.include_past ? list : list.filter((a) => a.status === "pending" || a.status === "confirmed");
    return { appointments: await Promise.all(visible.map((a) => appointmentView(ctx, clinic, a))) };
  },
};

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(toolSchemas, name);
}

/**
 * Single entry point used by the assistant runtime (web text, voice, WhatsApp).
 * Validates the model's arguments, runs the handler and returns a JSON-safe result.
 */
export async function executeTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolResult> {
  if (!isToolName(name)) {
    return { ok: false, error: { code: "validation", message: `Ferramenta desconhecida: ${name}` } };
  }
  const parsed = toolSchemas[name].input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation",
        message: ERROR_MESSAGES.validation,
        details: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    };
  }
  const now = ctx.now?.() ?? new Date();
  try {
    const handler = handlers[name] as Handler<typeof name>;
    return { ok: true, data: await handler(parsed.data as never, ctx, now) };
  } catch (e) {
    if (e instanceof BookingError) {
      // On a conflict, Postgres describes the other booking: keep that out of the conversation.
      const details = e.code === "slot_taken" ? undefined : (e.details ?? (e.message !== e.code ? e.message : undefined));
      return { ok: false, error: { code: e.code, message: ERROR_MESSAGES[e.code], details } };
    }
    console.error(`[tool:${name}]`, e);
    return { ok: false, error: { code: "internal_error", message: ERROR_MESSAGES.internal_error } };
  }
}
