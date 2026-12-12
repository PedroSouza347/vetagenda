import { beforeEach, describe, expect, it } from "vitest";
import { MemoryBookingRepository } from "@/lib/booking/memory-repository";
import type { Clinic, Service } from "@/lib/booking/types";
import type { AppendMessage } from "@/lib/conversations/store";
import { assistantModel, demoModel } from "./demo";
import { type ConversationPersistence, runAssistantTurn } from "./runtime";

const CLINIC = "11111111-1111-4111-8111-111111111111";
const VET = "a1111111-1111-4111-8111-111111111111";
const PHONE = "+5511988887777";
const NOW = new Date("2026-12-11T10:00:00-03:00"); // Friday

const clinic: Clinic = {
  id: CLINIC, slug: "demo", name: "Clínica Demo", phoneE164: "+5511999990000", email: null, address: null, about: null,
  timezone: "America/Sao_Paulo", slotStepMinutes: 30, minBookingLeadMinutes: 60, bookingHorizonDays: 60,
  minCancelNoticeMinutes: 0, autoConfirmAssistantBookings: true, privacyNoticeVersion: "2026-01",
};
const service = (id: string, name: string, over: Partial<Service>): Service => ({
  id: `${id}1111111-1111-4111-8111-111111111111`, clinicId: CLINIC, name, description: null, category: "consultation", durationMinutes: 30,
  priceCents: 15000, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, preparation: null, resourceType: null, bookableByAssistant: true, active: true, ...over,
});

let repo: MemoryBookingRepository;
let say: (text: string, opts?: { verified?: boolean; voice?: boolean }) => Promise<{ reply: string; needsVerification: boolean }>;

beforeEach(async () => {
  repo = new MemoryBookingRepository();
  repo.clinics.push(clinic);
  repo.services.push(
    service("b", "Consulta clínica", {}),
    service("c", "Vacina V10 (cães)", { category: "vaccine", priceCents: 12000 }),
    service("d", "Vacina antirrábica", { category: "vaccine", priceCents: 8000 }),
    service("e", "Avaliação pré-cirúrgica", { category: "pre_surgical" }),
    service("f", "Castração", { category: "surgery", preparation: "Jejum de 12 horas." }),
  );
  repo.vets.push({ id: VET, clinicId: CLINIC, name: "Dra. Ana", active: true, serviceIds: repo.services.map((s) => s.id) });
  for (const weekday of [1, 2, 3, 4, 5]) repo.rules.push({ clinicId: CLINIC, vetId: VET, weekday, start: "08:00", end: "12:00" });
  const tutor = await repo.createTutor(CLINIC, { phoneE164: PHONE, name: "Carla", email: null, privacyNoticeVersion: "2026-01", remindersConsent: true, channel: "web_text" });
  for (const name of ["Thor", "Mia"]) {
    await repo.createPet(CLINIC, tutor.id, { name, species: "dog", breed: null, sex: "unknown", birthDate: null, approxAgeMonths: null, weightKg: null, neutered: null });
  }

  const rows: AppendMessage[] = [];
  const conversations: ConversationPersistence = {
    loadModelHistory: async () => rows.filter((r) => r.raw).map((r) => ({ role: r.role === "assistant" ? "assistant" : "user", content: r.raw! })),
    append: async (_c, _id, msgs) => void rows.push(...msgs),
  };
  say = (userText, { verified = true, voice = false } = {}) =>
    runAssistantTurn(
      { clinic, conversationId: "c", channel: voice ? "web_voice" : "web_text", modality: voice ? "voice" : "text", verifiedPhone: verified ? PHONE : null, privacyConsentGiven: false, userText, now: NOW },
      { model: demoModel, conversations, repo },
    );
});

describe("demo assistant", () => {
  it("asks for the phone, then books the chosen time for the chosen pet", async () => {
    const first = await say("Quero marcar a vacina antirrábica", { verified: false });
    expect(first).toMatchObject({ needsVerification: true });

    expect((await say("Confirmei meu telefone.")).reply).toMatch(/Vacina antirrábica:\n1\. segunda-feira, 14\/12\/2026 às 08:00/);
    expect((await say("2")).reply).toMatch(/Para qual pet/);
    expect((await say("Mia")).reply).toMatch(/Mia, Vacina antirrábica com Dra\. Ana, .*08:30\. Valor: R\$\s80,00\. Posso confirmar\?/);
    expect(repo.appointments).toHaveLength(0);
    expect((await say("sim")).reply).toMatch(/Agendado!/);
    expect(repo.appointments).toHaveLength(1);
    expect((await say("Ver meus agendamentos")).reply).toMatch(/Mia: Vacina antirrábica/);
    await say("sim");
    expect(repo.appointments).toHaveLength(1);
  });

  it("does not book without a yes", async () => {
    await say("consulta pro Thor");
    await say("o primeiro");
    expect((await say("não")).reply).toMatch(/não marquei/);
    expect(repo.appointments).toHaveLength(0);
  });

  it("offers the pre-surgical visit when the pet has no clearance", async () => {
    expect((await say("Quero castrar, castração")).reply).toMatch(/Para qual pet é a cirurgia/);
    expect((await say("Thor")).reply).toMatch(/procure horários para Avaliação pré-cirúrgica\?/);
    expect((await say("sim")).reply).toMatch(/Horários para Avaliação pré-cirúrgica/);
  });

  it("answers prices and emergencies without the phone", async () => {
    const prices = (await say("Quanto custa a vacina?", { verified: false })).reply;
    expect(prices).toMatch(/V10.*120,00[\s\S]*antirrábica.*80,00/);
    expect(prices).not.toMatch(/Consulta/);
    expect((await say("Ele está sangrando muito", { verified: false })).reply).toContain("+5511999990000");
  });

  it("speaks without lists and offers two times on voice", async () => {
    const reply = (await say("consulta", { voice: true })).reply;
    expect(reply).toMatch(/Prefere o primeiro ou o segundo\?/);
    expect(reply).not.toContain("\n");
    expect((await say("o segundo", { voice: true })).reply).toMatch(/Para qual pet/);
  });

  it("is never used in production or when there is a key", () => {
    const pick = (env: object) => assistantModel(env as NodeJS.ProcessEnv) === demoModel;
    expect(pick({ NODE_ENV: "development" })).toBe(true);
    expect(pick({ NODE_ENV: "development", ANTHROPIC_API_KEY: "k" })).toBe(false);
  });
});
