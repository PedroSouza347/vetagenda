import { beforeEach, describe, expect, it } from "vitest";
import { MemoryBookingRepository } from "@/lib/booking/memory-repository";
import { BookingService } from "@/lib/booking/service";
import { BookingError, type Clinic, type Service } from "@/lib/booking/types";
import { type ToolContext, type ToolResult, executeTool } from "./handlers";
import { toolDefinitions } from "./schemas";

const CLINIC = "11111111-1111-4111-8111-111111111111";
const OTHER_CLINIC = "22222222-2222-4222-8222-222222222222";
const VET_A = "a1111111-1111-4111-8111-111111111111";
const VET_B = "a2222222-2222-4222-8222-222222222222";
const SVC_CONSULT = "c1111111-1111-4111-8111-111111111111";
const SVC_SURGERY = "c2222222-2222-4222-8222-222222222222";
const SVC_PRE = "c3333333-3333-4333-8333-333333333333";
const SVC_HOSP = "c4444444-4444-4444-8444-444444444444";
const PHONE = "+5511988887777";

// "Now" is Friday 2026-12-11 10:00 in São Paulo; Monday 2026-12-14 is free.
const NOW = new Date("2026-12-11T10:00:00-03:00");
const MONDAY = "2026-12-14";

function clinic(id: string, slug: string): Clinic {
  return {
    id, slug, name: `Clínica ${slug}`, phoneE164: "+5511999990000", email: null, address: "Rua A, 1", about: null,
    timezone: "America/Sao_Paulo", slotStepMinutes: 30, minBookingLeadMinutes: 60, bookingHorizonDays: 60,
    minCancelNoticeMinutes: 120, autoConfirmAssistantBookings: true, privacyNoticeVersion: "2026-01",
  };
}

function service(id: string, over: Partial<Service>): Service {
  return {
    id, clinicId: CLINIC, name: "Serviço", description: null, category: "consultation", durationMinutes: 30,
    priceCents: 15000, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, preparation: null, resourceType: "consult_room",
    bookableByAssistant: true, active: true, ...over,
  };
}

function setup(): MemoryBookingRepository {
  const repo = new MemoryBookingRepository();
  repo.clinics.push(clinic(CLINIC, "demo"), clinic(OTHER_CLINIC, "outra"));
  repo.services.push(
    service(SVC_CONSULT, { name: "Consulta clínica" }),
    service(SVC_SURGERY, { name: "Castração", category: "surgery", durationMinutes: 120, bufferBeforeMinutes: 30, bufferAfterMinutes: 30, resourceType: "surgery_room", preparation: "Jejum de 12 horas" }),
    service(SVC_PRE, { name: "Avaliação pré-cirúrgica", category: "pre_surgical", durationMinutes: 30 }),
    service(SVC_HOSP, { name: "Internação", category: "hospitalization", durationMinutes: 720, resourceType: "hospital_bed", bookableByAssistant: false }),
  );
  repo.vets.push(
    { id: VET_A, clinicId: CLINIC, name: "Dra. Ana", active: true, serviceIds: [SVC_CONSULT, SVC_PRE] },
    { id: VET_B, clinicId: CLINIC, name: "Dr. Bruno", active: true, serviceIds: [SVC_CONSULT, SVC_SURGERY] },
  );
  for (const weekday of [1, 2, 3, 4, 5]) {
    repo.rules.push({ clinicId: CLINIC, vetId: VET_A, weekday, start: "08:00", end: "10:00" });
    repo.rules.push({ clinicId: CLINIC, vetId: VET_B, weekday, start: "09:00", end: "13:00" });
  }
  repo.resources.push(
    { id: "r1", clinicId: CLINIC, type: "consult_room", name: "Consultório 1", active: true },
    { id: "r2", clinicId: CLINIC, type: "consult_room", name: "Consultório 2", active: true },
    { id: "r3", clinicId: CLINIC, type: "surgery_room", name: "Centro cirúrgico", active: true },
  );
  return repo;
}

let repo: MemoryBookingRepository;
const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  clinicId: CLINIC, verifiedPhone: PHONE, channel: "web_text", repo, now: () => NOW, ...over,
});

function data<T = any>(r: ToolResult): T {
  if (!r.ok) throw new Error(`Expected ok, got ${JSON.stringify(r.error)}`);
  return r.data as T;
}

async function registerThor() {
  const r = await executeTool(
    "register_tutor_and_pet",
    { tutor_name: "Carla Mendes", privacy_consent: true, pet: { name: "Thor", species: "dog", sex: "male" } },
    ctx(),
  );
  return data(r).pet.id as string;
}

beforeEach(() => {
  repo = setup();
});

describe("tool definitions", () => {
  it("exposes the eight tools with object JSON schemas", () => {
    const defs = toolDefinitions();
    expect(defs.map((d) => d.name).sort()).toEqual([
      "cancel_appointment", "check_availability", "create_appointment", "find_tutor_by_phone",
      "get_clinic_info", "list_tutor_appointments", "register_tutor_and_pet", "reschedule_appointment",
    ]);
    for (const d of defs) {
      expect(d.input_schema.type).toBe("object");
      expect(d.input_schema.additionalProperties).toBe(false);
    }
    const create = defs.find((d) => d.name === "create_appointment")!;
    expect(create.input_schema.required).toEqual(["service_id", "pet_id", "starts_at"]);
  });
});

describe("input validation", () => {
  it("rejects unknown tools and malformed arguments", async () => {
    expect((await executeTool("drop_tables", {}, ctx())).ok).toBe(false);
    const r = await executeTool("create_appointment", { service_id: "x", pet_id: "y" }, ctx());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("validation");
  });

  it("rejects extra properties such as a tutor id injected by the model", async () => {
    const r = await executeTool("list_tutor_appointments", { tutor_id: "someone-else" }, ctx());
    expect(r.ok).toBe(false);
  });
});

describe("get_clinic_info", () => {
  it("returns services with BRL prices and marks hospitalization as not bookable", async () => {
    const info = data(await executeTool("get_clinic_info", {}, ctx()));
    expect(info.name).toBe("Clínica demo");
    const consult = info.services.find((s: any) => s.id === SVC_CONSULT);
    expect(consult.price).toMatch(/R\$\s?150,00/);
    expect(info.services.find((s: any) => s.id === SVC_HOSP).bookable_by_assistant).toBe(false);
  });
});

describe("tutor identification and registration", () => {
  it("requires a verified phone", async () => {
    const r = await executeTool("find_tutor_by_phone", { phone: PHONE }, ctx({ verifiedPhone: null }));
    expect(!r.ok && r.error.code).toBe("phone_not_verified");
  });

  it("refuses to look up a phone other than the verified one", async () => {
    const r = await executeTool("find_tutor_by_phone", { phone: "(21) 99999-0000" }, ctx());
    expect(!r.ok && r.error.code).toBe("forbidden");
  });

  it("uses the verified phone when the model does not know it", async () => {
    await registerThor();
    expect(data(await executeTool("find_tutor_by_phone", {}, ctx())).pets[0].name).toBe("Thor");
  });

  it("normalizes Brazilian numbers when matching", async () => {
    expect(data(await executeTool("find_tutor_by_phone", { phone: "(11) 98888-7777" }, ctx())).found).toBe(false);
  });

  it("requires explicit privacy consent for new tutors", async () => {
    const r = await executeTool(
      "register_tutor_and_pet",
      { tutor_name: "Carla", privacy_consent: false, pet: { name: "Thor", species: "dog" } },
      ctx(),
    );
    expect(!r.ok && r.error.code).toBe("consent_required");
    expect(repo.tutors).toHaveLength(0);
  });

  it("registers tutor and pet, records consent and does not duplicate the pet", async () => {
    const petId = await registerThor();
    expect(repo.tutors[0]!.phoneE164).toBe(PHONE);
    expect(repo.consents.some((c) => c.purpose === "privacy_notice" && c.granted)).toBe(true);

    const again = data(
      await executeTool("register_tutor_and_pet", { privacy_consent: true, pet: { name: "thor", species: "dog" } }, ctx()),
    );
    expect(again.pet_already_registered).toBe(true);
    expect(again.pet.id).toBe(petId);

    const found = data(await executeTool("find_tutor_by_phone", { phone: PHONE }, ctx()));
    expect(found.found).toBe(true);
    expect(found.pets).toHaveLength(1);
  });
});

describe("check_availability", () => {
  it("returns slots in local time with vet names", async () => {
    const r = data(await executeTool("check_availability", { service_id: SVC_CONSULT, date_from: MONDAY }, ctx()));
    expect(r.slots[0]).toMatchObject({ starts_at: "2026-12-14T08:00:00-03:00", vet_name: "Dra. Ana" });
    expect(r.slots[0].label).toBe("segunda-feira, 14/12/2026 às 08:00");
    expect(r.slots.length).toBeLessThanOrEqual(12);
  });

  it("filters by period and vet", async () => {
    const r = data(
      await executeTool("check_availability", { service_id: SVC_CONSULT, date_from: MONDAY, period: "afternoon" }, ctx()),
    );
    expect(r.slots.every((s: any) => s.starts_at >= "2026-12-14T12:00")).toBe(true);
    const b = data(await executeTool("check_availability", { service_id: SVC_CONSULT, date_from: MONDAY, vet_id: VET_B }, ctx()));
    expect(b.slots.every((s: any) => s.vet_id === VET_B)).toBe(true);
  });

  it("refuses hospitalization", async () => {
    const r = await executeTool("check_availability", { service_id: SVC_HOSP, date_from: MONDAY }, ctx());
    expect(!r.ok && r.error.code).toBe("hospitalization_not_bookable");
  });

  it("does not see services of another clinic", async () => {
    const r = await executeTool("check_availability", { service_id: SVC_CONSULT, date_from: MONDAY }, ctx({ clinicId: OTHER_CLINIC }));
    expect(!r.ok && r.error.code).toBe("not_found");
  });

  it("offers a pre-surgical consultation when the pet is not cleared", async () => {
    const petId = await registerThor();
    const r = await executeTool("check_availability", { service_id: SVC_SURGERY, date_from: MONDAY, pet_id: petId }, ctx());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("surgery_requires_clearance");
      expect(r.error.details).toMatchObject({ alternative_service: { id: SVC_PRE } });
    }
  });

  it("lists surgery slots once the pet is cleared", async () => {
    const petId = await registerThor();
    repo.pets[0]!.surgeryClearedUntil = "2026-12-31";
    const r = data(await executeTool("check_availability", { service_id: SVC_SURGERY, date_from: MONDAY, pet_id: petId }, ctx()));
    // Vet B works 09-13; the 30 min preparation buffer may start before working hours.
    expect(r.slots[0].starts_at).toBe("2026-12-14T09:00:00-03:00");
    // 120 min must end by 13:00.
    expect(r.slots.at(-1).starts_at).toBe("2026-12-14T11:00:00-03:00");
  });
});

describe("create / reschedule / cancel", () => {
  it("books a free slot and confirms automatically", async () => {
    const petId = await registerThor();
    const r = data(
      await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00" }, ctx()),
    );
    expect(r.appointment).toMatchObject({ status: "confirmed", vet: "Dra. Ana", pet: "Thor", service: "Consulta clínica" });
    expect(repo.appointments[0]!.source).toBe("assistant_web");
    expect(repo.appointments[0]!.resourceId).toBe("r1");
  });

  it("rejects times that are not offered by the engine", async () => {
    const petId = await registerThor();
    const r = await executeTool(
      "create_appointment",
      { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T07:00:00-03:00" },
      ctx(),
    );
    expect(!r.ok && r.error.code).toBe("outside_availability");
  });

  it("prevents double booking of the same vet", async () => {
    const petId = await registerThor();
    const args = { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00", vet_id: VET_A };
    expect((await executeTool("create_appointment", args, ctx())).ok).toBe(true);
    const second = await executeTool("create_appointment", args, ctx());
    expect(!second.ok && second.error.code).toBe("outside_availability");
  });

  it("maps a storage-level conflict (race) to slot_taken", async () => {
    const petId = await registerThor();
    // Simulate a concurrent booking that lands between the engine check and the insert.
    const original = repo.bookAppointment.bind(repo);
    repo.bookAppointment = async (p) => {
      await original({ ...p, petId, notes: "concurrent" });
      return original(p);
    };
    const r = await executeTool(
      "create_appointment",
      { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00", vet_id: VET_A },
      ctx(),
    );
    expect(!r.ok && r.error.code).toBe("slot_taken");
    expect(repo.appointments).toHaveLength(1);
  });

  it("does not hand the model database details about the other booking", async () => {
    const petId = await registerThor();
    repo.bookAppointment = async () => {
      throw new BookingError("slot_taken", "conflicting key value violates exclusion constraint", {
        detail: "Key (vet_id, tstzrange) conflicts with existing key",
      });
    };
    const r = await executeTool(
      "create_appointment",
      { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00", vet_id: VET_A },
      ctx(),
    );
    expect(!r.ok && r.error.code).toBe("slot_taken");
    expect(JSON.stringify(r)).not.toMatch(/conflict|constraint/);
  });

  it("assigns the second room when two vets book the same time", async () => {
    const petId = await registerThor();
    await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T09:00:00-03:00", vet_id: VET_A }, ctx());
    await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T09:00:00-03:00", vet_id: VET_B }, ctx());
    expect(repo.appointments.map((a) => a.resourceId)).toEqual(["r1", "r2"]);
  });

  it("blocks surgery booking without clearance even if the model skips check_availability", async () => {
    const petId = await registerThor();
    const r = await executeTool(
      "create_appointment",
      { service_id: SVC_SURGERY, pet_id: petId, starts_at: "2026-12-14T09:30:00-03:00" },
      ctx(),
    );
    expect(!r.ok && r.error.code).toBe("surgery_requires_clearance");
  });

  it("does not let a tutor book for someone else's pet", async () => {
    await registerThor();
    const otherPhone = "+5521999990000";
    const petOfOther = data(
      await executeTool(
        "register_tutor_and_pet",
        { tutor_name: "Outro", privacy_consent: true, pet: { name: "Rex", species: "dog" } },
        ctx({ verifiedPhone: otherPhone }),
      ),
    ).pet.id;
    const r = await executeTool(
      "create_appointment",
      { service_id: SVC_CONSULT, pet_id: petOfOther, starts_at: "2026-12-14T08:00:00-03:00" },
      ctx(),
    );
    expect(!r.ok && r.error.code).toBe("not_found");
  });

  it("lists, reschedules and cancels the tutor's own appointments", async () => {
    const petId = await registerThor();
    const created = data(
      await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00" }, ctx()),
    );
    const id = created.appointment.id;

    const listed = data(await executeTool("list_tutor_appointments", {}, ctx()));
    expect(listed.appointments.map((a: any) => a.id)).toEqual([id]);

    // Moving by 30 min overlaps the old slot; the engine must ignore the appointment being moved.
    const moved = data(await executeTool("reschedule_appointment", { appointment_id: id, new_starts_at: "2026-12-14T08:30:00-03:00" }, ctx()));
    expect(moved.appointment.starts_at).toBe("2026-12-14T08:30:00-03:00");
    expect(moved.appointment.vet).toBe("Dra. Ana");

    const cancelled = data(await executeTool("cancel_appointment", { appointment_id: id, reason: "viagem" }, ctx()));
    expect(cancelled.appointment.status).toBe("cancelled");
    expect(data(await executeTool("list_tutor_appointments", {}, ctx())).appointments).toHaveLength(0);

    const again = await executeTool("cancel_appointment", { appointment_id: id }, ctx());
    expect(!again.ok && again.error.code).toBe("invalid_status");
  });

  it("reschedules to another vet when the original vet is not available", async () => {
    const petId = await registerThor();
    const id = data(
      await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00" }, ctx()),
    ).appointment.id;
    // Vet A stops at 10:00; 11:00 only exists for vet B.
    const moved = data(await executeTool("reschedule_appointment", { appointment_id: id, new_starts_at: "2026-12-14T11:00:00-03:00" }, ctx()));
    expect(moved.appointment.vet).toBe("Dr. Bruno");
  });

  it("hides appointments of other tutors", async () => {
    const petId = await registerThor();
    const id = data(
      await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00" }, ctx()),
    ).appointment.id;
    const intruder = ctx({ verifiedPhone: "+5521999990000" });
    await executeTool("register_tutor_and_pet", { tutor_name: "Outro", privacy_consent: true, pet: { name: "Rex", species: "dog" } }, intruder);
    const r = await executeTool("cancel_appointment", { appointment_id: id }, intruder);
    expect(!r.ok && r.error.code).toBe("not_found");
    expect(repo.appointments[0]!.status).toBe("confirmed");
  });

  it("enforces the clinic's minimum notice for changes", async () => {
    const petId = await registerThor();
    const id = data(
      await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00" }, ctx()),
    ).appointment.id;
    const lateCtx = ctx({ now: () => new Date("2026-12-14T07:00:00-03:00") });
    const r = await executeTool("cancel_appointment", { appointment_id: id }, lateCtx);
    expect(!r.ok && r.error.code).toBe("cancel_notice_too_short");
  });

  it("records the voice and WhatsApp channels as the appointment source", async () => {
    const petId = await registerThor();
    await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T08:00:00-03:00" }, ctx({ channel: "web_voice" }));
    await executeTool("create_appointment", { service_id: SVC_CONSULT, pet_id: petId, starts_at: "2026-12-14T09:00:00-03:00", vet_id: VET_A }, ctx({ channel: "whatsapp" }));
    expect(repo.appointments.map((a) => a.source)).toEqual(["assistant_voice", "whatsapp"]);
  });
});

describe("staff bookings (dashboard) also go through the availability engine", () => {
  beforeEach(() => {
    repo = setup();
  });

  async function staffBook(startsAt: string, vetId = VET_A) {
    const petId = await registerThor();
    const pet = await repo.getPet(CLINIC, petId);
    return new BookingService(repo).book({
      clinicId: CLINIC, serviceId: SVC_CONSULT, vetId, tutorId: pet!.tutorId, petId,
      startsAt: new Date(startsAt), source: "dashboard", now: NOW, actor: "staff",
    });
  }

  it("books inside working hours, without the assistant's lead time, and confirms", async () => {
    // 10:30 today is inside Bruno's hours and only 30 minutes from now.
    const appt = await staffBook("2026-12-11T10:30:00-03:00", VET_B);
    expect(appt.status).toBe("confirmed");
  });

  it("refuses a booking outside the vet's working hours", async () => {
    await expect(staffBook(`${MONDAY}T11:00:00-03:00`, VET_A)).rejects.toMatchObject({ code: "outside_availability" });
  });

  it("refuses a reschedule into the vet's off hours and accepts one inside them", async () => {
    const appt = await staffBook(`${MONDAY}T08:00:00-03:00`, VET_A);
    const svc = new BookingService(repo);
    await expect(
      svc.reschedule({ clinicId: CLINIC, appointmentId: appt.id, newStartsAt: new Date(`${MONDAY}T12:30:00-03:00`), now: NOW, actor: "staff" }),
    ).rejects.toMatchObject({ code: "outside_availability" });
    const moved = await svc.reschedule({
      clinicId: CLINIC, appointmentId: appt.id, newStartsAt: new Date(`${MONDAY}T11:00:00-03:00`), vetId: VET_B, now: NOW, actor: "staff",
    });
    expect(moved.vetId).toBe(VET_B);
  });
});
