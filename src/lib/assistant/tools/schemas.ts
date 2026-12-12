import { z } from "zod";

/**
 * Typed input schemas for the assistant tools. The same zod schemas validate
 * LLM output at runtime and generate the JSON Schema sent to the model.
 *
 * The tutor is never an argument: tools act on the tutor bound to the
 * conversation's verified phone number (see ToolContext).
 */

const uuid = z.uuid();
const localDate = z.iso.date().describe("Local date in the clinic timezone, format yyyy-MM-dd");
const isoDateTime = z.iso
  .datetime({ offset: true })
  .describe("Exact slot start as returned by check_availability (ISO 8601 with offset)");

export const getClinicInfoInput = z.object({}).strict();

export const findTutorByPhoneInput = z
  .object({
    phone: z
      .string()
      .min(8)
      .max(20)
      .nullish()
      .describe("Leave out: the phone verified for this conversation is used. If given, it must match that phone."),
  })
  .strict();

export const petInput = z
  .object({
    name: z.string().trim().min(1).max(60),
    species: z.enum(["dog", "cat", "bird", "rabbit", "rodent", "reptile", "other"]),
    breed: z.string().trim().max(60).nullish(),
    sex: z.enum(["male", "female", "unknown"]).default("unknown"),
    birth_date: localDate.nullish().describe("Birth date if known (yyyy-MM-dd)"),
    approx_age_months: z.number().int().min(0).max(400).nullish().describe("Approximate age in months when birth date is unknown"),
    weight_kg: z.number().positive().max(500).nullish(),
    neutered: z.boolean().nullish(),
  })
  .strict();

export const registerTutorAndPetInput = z
  .object({
    tutor_name: z.string().trim().min(2).max(120).nullish().describe("Required when the tutor is not registered yet"),
    email: z.email().nullish(),
    privacy_consent: z
      .boolean()
      .describe("True only after the tutor explicitly accepted the privacy notice in this conversation"),
    reminders_consent: z.boolean().default(true).describe("Whether the tutor agreed to receive reminders"),
    pet: petInput,
  })
  .strict();

export const checkAvailabilityInput = z
  .object({
    service_id: uuid,
    date_from: localDate,
    date_to: localDate.nullish().describe("Inclusive end date; defaults to date_from. Max 14 days after date_from."),
    vet_id: uuid.nullish().describe("Only when the tutor asked for a specific veterinarian"),
    period: z.enum(["morning", "afternoon", "evening", "any"]).default("any"),
    pet_id: uuid.nullish().describe("Pet the visit is for; required for surgeries"),
  })
  .strict();

export const createAppointmentInput = z
  .object({
    service_id: uuid,
    pet_id: uuid,
    starts_at: isoDateTime,
    vet_id: uuid.nullish().describe("Vet of the chosen slot, as returned by check_availability"),
    notes: z.string().max(500).nullish().describe("Short reason for the visit in the tutor's words"),
  })
  .strict();

export const rescheduleAppointmentInput = z
  .object({
    appointment_id: uuid,
    new_starts_at: isoDateTime,
    vet_id: uuid.nullish(),
  })
  .strict();

export const cancelAppointmentInput = z
  .object({
    appointment_id: uuid,
    reason: z.string().max(300).nullish(),
  })
  .strict();

export const listTutorAppointmentsInput = z
  .object({
    include_past: z.boolean().default(false),
  })
  .strict();

export const toolSchemas = {
  get_clinic_info: {
    input: getClinicInfoInput,
    description:
      "Returns the clinic's name, address, contact, opening hours and the list of services with category, duration, price (BRL) and preparation instructions. Call before discussing services or to get service ids.",
  },
  find_tutor_by_phone: {
    input: findTutorByPhoneInput,
    description:
      "Looks up the tutor registered with the conversation's verified phone and returns their pets. Call at the start of a booking flow.",
  },
  register_tutor_and_pet: {
    input: registerTutorAndPetInput,
    description:
      "Registers the tutor (if new) with the verified phone and adds a pet. Requires that the tutor explicitly accepted the privacy notice. Ask only for the data listed in the schema.",
  },
  check_availability: {
    input: checkAvailabilityInput,
    description:
      "Lists free slots for a service between two dates. Always call before offering times; never invent times. For surgeries, pass pet_id: if the pet is not cleared the result suggests a pre-surgical consultation instead.",
  },
  create_appointment: {
    input: createAppointmentInput,
    description:
      "Books a slot returned by check_availability for one of the tutor's pets. Confirm service, pet, date and time with the tutor before calling.",
  },
  reschedule_appointment: {
    input: rescheduleAppointmentInput,
    description:
      "Moves one of the tutor's upcoming appointments to a new slot returned by check_availability. Confirm with the tutor before calling.",
  },
  cancel_appointment: {
    input: cancelAppointmentInput,
    description: "Cancels one of the tutor's upcoming appointments. Confirm with the tutor before calling.",
  },
  list_tutor_appointments: {
    input: listTutorAppointmentsInput,
    description: "Lists the tutor's appointments (upcoming by default) with ids, service, pet, vet, date and status.",
  },
} as const;

export type ToolName = keyof typeof toolSchemas;
export type ToolInput<N extends ToolName> = z.infer<(typeof toolSchemas)[N]["input"]>;

export interface ToolDefinition {
  name: ToolName;
  description: string;
  input_schema: Record<string, unknown>;
}

/** Provider-neutral tool definitions ({name, description, input_schema}). */
export function toolDefinitions(): ToolDefinition[] {
  return (Object.keys(toolSchemas) as ToolName[]).map((name) => {
    const { $schema: _ignored, ...schema } = z.toJSONSchema(toolSchemas[name].input, { io: "input" }) as Record<string, unknown>;
    return { name, description: toolSchemas[name].description, input_schema: schema };
  });
}
