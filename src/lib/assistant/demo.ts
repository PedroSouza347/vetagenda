import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { anthropicModelClient, type ModelClient } from "./runtime";
import type { ToolName } from "./tools/schemas";

/**
 * Demo assistant: a small scripted receptionist for local use without an AI key.
 * It goes through the same runtime and tools as the real model, so prices, free
 * times and bookings are real. Free conversation needs the real model.
 */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
type Step = { say: string } | { call: ToolName; input: Json };

/** The real model, or the demo when there is no key. Production never falls back to the demo. */
export function assistantModel(env: NodeJS.ProcessEnv = process.env): ModelClient {
  const demo = env.NODE_ENV !== "production" && !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN;
  return demo ? demoModel : anthropicModelClient();
}

export const demoModel: ModelClient = {
  async create(params) {
    const step = nextStep(params);
    const content =
      "say" in step
        ? [{ type: "text", text: step.say, citations: null }]
        : [{ type: "tool_use", id: `toolu_demo_${randomUUID().replaceAll("-", "")}`, name: step.call, input: step.input }];
    return {
      id: `msg_demo_${randomUUID()}`, type: "message", role: "assistant", model: "demo", content,
      stop_reason: "say" in step ? "end_turn" : "tool_use",
    } as unknown as Anthropic.Beta.BetaMessage;
  },
};

const DEMO_NOTE = "(Modo demonstração: para conversa livre, configure a chave da IA.)";
const EMERGENCY = /convuls|sangr|envenen|veneno|atropel|falta de ar|desmai|nao (consegue|esta conseguindo) respirar/;
const YES = /^(sim|s|pode|confirmo|isso|ok|claro|quero)\b/;
const CATEGORY_WORDS: [RegExp, string][] = [
  [/vacin/, "vaccine"],
  [/retorno/, "follow_up"],
  [/raio|ultrass|imagem/, "exam_imaging"],
  [/exame|sangue/, "exam_lab"],
  [/pre-?cirurg|avaliacao/, "pre_surgical"],
  [/cirurg|castra/, "surgery"],
  [/consulta/, "consultation"],
];

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const words = (s: string) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 3);

/** The service a text asks for: by a word of its name, else the first one of the category. */
function findService(text: string, services: Json[]): Json | undefined {
  const t = norm(text);
  const category = CATEGORY_WORDS.find(([re]) => re.test(t))?.[1];
  const score = (s: Json) => words(s.name).filter((w) => t.includes(w)).length + (s.category === category ? 0.5 : 0);
  return services.filter((s) => score(s) > 0).sort((a, b) => score(b) - score(a))[0];
}

function findChoice(text: string): number | null {
  const t = norm(text);
  const digit = /^(?:o |a |opcao |numero )*([1-3])\b/.exec(t);
  if (digit) return Number(digit[1]);
  const i = [/\bprimeir/, /\bsegund[oa]\b(?!-)/, /\bterceir/].findIndex((re) => re.test(t));
  return i < 0 ? null : i + 1;
}

/** What was said and which tools ran, in order. */
function readConversation(messages: Params["messages"]) {
  const said: { at: number; text: string }[] = [];
  const replies: string[] = [];
  const calls: { at: number; name: string; input: Json; ok: boolean; data: Json }[] = [];
  const open = new Map<string, { name: string; input: Json }>();
  let context = "";
  messages.forEach((m, at) => {
    const blocks: Anthropic.Beta.BetaContentBlockParam[] = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : (m.content ?? []);
    const texts = blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
    if (m.role === "user" && texts.length > 0) {
      // Each tutor message comes after the context block of its turn (see buildTurnContext).
      if (texts.length > 1) context = texts[0]!;
      said.push({ at, text: texts.at(-1)! });
    } else if (texts.length > 0) replies.push(texts.join("\n"));
    for (const b of blocks) {
      if (b.type === "tool_use") open.set(b.id, { name: b.name, input: b.input as Json });
      if (b.type === "tool_result" && open.has(b.tool_use_id)) {
        calls.push({ at, ...open.get(b.tool_use_id)!, ok: !b.is_error, data: JSON.parse(String(b.content)) });
      }
    }
  });
  return { context, said, calls, lastReply: replies.at(-1) ?? "" };
}

function nextStep(params: Params): Step {
  const { context, said, calls, lastReply } = readConversation(params.messages);
  const voice = /Canal: voz/.test(context);
  const system = JSON.stringify(params.system ?? "");
  const phone = /call the clinic now \((.+?)\)/.exec(system)?.[1];
  const team = phone ? `ligue para ${phone}` : "fale com a clínica";
  const now = said.at(-1) ?? { at: -1, text: "" };
  const text = norm(now.text);
  const last = (name: ToolName, after = -1) => calls.filter((c) => c.name === name && c.ok && c.at > after).at(-1);

  // 1) React to the tool that just ran, when it ends the turn.
  const ran = calls.at(-1);
  if (ran && ran.at > now.at) {
    if (!ran.ok) return { say: explainError(ran.data, team) };
    if (ran.name === "check_availability") return { say: offer(ran.data, voice) };
    if (ran.name === "create_appointment") return { say: booked(ran.data.appointment) };
    if (ran.name === "list_tutor_appointments") return { say: listed(ran.data.appointments) };
  }

  if (EMERGENCY.test(text)) return { say: `Isso pode ser uma emergência: ${team} agora ou vá ao pronto atendimento 24h mais próximo.` };
  const LIST = /agendamentos|minhas consultas|meus horarios/;
  const confirmedPhone = /^confirmei/.test(text);
  if (LIST.test(text) || (confirmedPhone && LIST.test(norm(said.at(-2)?.text ?? "")))) return { call: "list_tutor_appointments", input: {} };
  if (/cancel|desmarc|remarc|reagend/.test(text)) return { say: `No modo demonstração não altero agendamentos. Para isso, ${team}.` };

  const info = last("get_clinic_info");
  if (!info) return { call: "get_clinic_info", input: {} };
  const services: Json[] = info.data.services.filter((s: Json) => s.bookable_by_assistant);

  // 2) Prices and preparation.
  if (/quanto|preco|valor|custa|preparo|jejum/.test(text)) {
    const asked = findService(now.text, services);
    const list = asked ? services.filter((s) => s.category === asked.category) : services;
    return { say: `${list.map((s) => `${s.name}: ${s.price ?? "consulte a clínica"}.${s.preparation ? ` Preparo: ${s.preparation}` : ""}`).join("\n")}\nQuer marcar algum?` };
  }

  // 3) A new request, or one waiting for the phone, the pet or the surgery alternative.
  const suggested = YES.test(text) ? /procure horários para (.+)\?/.exec(lastReply)?.[1] : undefined;
  const waiting = confirmedPhone || /^Para qual pet é a cirurgia/.test(lastReply);
  const lastBooking = last("create_appointment")?.at ?? -1;
  const candidates = waiting ? said.filter((s) => s.at > lastBooking) : said.slice(-1);
  const request = suggested ?? candidates.filter((s) => findService(s.text, services)).at(-1)?.text;
  const tutor = last("find_tutor_by_phone");
  const pets: Json[] = tutor?.data.pets ?? [];
  const petIn = (texts: string[]) => {
    const named = texts.flatMap((t) => pets.filter((p) => norm(t).split(/[^a-z0-9]+/).includes(norm(p.name)))).at(-1);
    return named ?? (pets.length === 1 ? pets[0] : undefined);
  };

  if (request) {
    if (!tutor?.data.found) {
      if (tutor && tutor.at > now.at) {
        return { say: "Não encontrei cadastro com esse telefone. No modo demonstração não cadastro novos tutores: use o telefone do tutor de exemplo, que está no README." };
      }
      return { call: "find_tutor_by_phone", input: {} };
    }
    const service = findService(request, services)!;
    const pet = petIn([request, now.text]);
    if (service.category === "surgery" && !pet) return { say: `Para qual pet é a cirurgia: ${pets.map((p) => p.name).join(" ou ")}?` };
    const [, dd, mm, yyyy] = /(\d{2})\/(\d{2})\/(\d{4})/.exec(context) ?? [];
    const day = (n: number) => new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd) + n)).toISOString().slice(0, 10);
    return { call: "check_availability", input: { service_id: service.id, date_from: day(1), date_to: day(7), ...(pet ? { pet_id: pet.id } : {}) } };
  }

  // 4) Choosing a time and confirming.
  const options = last("check_availability");
  if (options && !last("create_appointment", options.at)) {
    const since = said.filter((s) => s.at > options.at).map((s) => s.text);
    const choice = since.map(findChoice).filter((n) => n !== null).at(-1);
    const slot: Json | undefined = choice ? options.data.slots.slice(0, voice ? 2 : 3)[choice - 1] : undefined;
    if (slot) {
      const asked = said.filter((s) => s.at < options.at).at(-1)?.text ?? "";
      const pet = petIn([asked, ...since]);
      if (!pet) return { say: `Para qual pet é o atendimento: ${pets.map((p) => p.name).join(" ou ")}?` };
      if (/Posso confirmar\?$/.test(lastReply)) {
        if (YES.test(text)) {
          return { call: "create_appointment", input: { service_id: options.data.service.id, pet_id: pet.id, starts_at: slot.starts_at, vet_id: slot.vet_id } };
        }
        if (/^nao\b/.test(text)) return { say: "Tudo bem, não marquei. Escolha outro número ou diga outro serviço." };
      }
      const price = options.data.service.price ? ` Valor: ${options.data.service.price}.` : "";
      return { say: `${pet.name}, ${options.data.service.name} com ${slot.vet_name}, ${slot.label}.${price} Posso confirmar?` };
    }
  }

  return { say: `Olá! Posso marcar consulta, retorno, vacina, exame ou cirurgia, informar preços e mostrar seus agendamentos. O que você precisa?${voice ? "" : ` ${DEMO_NOTE}`}` };
}

function explainError(error: Json, team: string): string {
  switch (error.code) {
    case "phone_not_verified":
      return 'Para continuar, confirme seu telefone no botão "Confirmar telefone".';
    case "not_found":
      return "Não encontrei cadastro com esse telefone. No modo demonstração, use o telefone do tutor de exemplo, que está no README.";
    case "surgery_requires_clearance": {
      const alternative = error.details?.alternative_service?.name;
      return `A cirurgia precisa antes da liberação do veterinário.${alternative ? ` Quer que eu procure horários para ${alternative}?` : ` Para agendar a avaliação, ${team}.`}`;
    }
    case "slot_taken":
    case "outside_availability":
      return "Esse horário não está mais livre. Diga de novo o serviço e eu procuro outros.";
    default:
      return `Não consegui concluir por aqui. Se preferir, ${team}.`;
  }
}

function offer(data: Json, voice: boolean): string {
  const slots: Json[] = data.slots.slice(0, voice ? 2 : 3);
  if (slots.length === 0) return `Não há horários para ${data.service.name} nos próximos 7 dias. Quer tentar outro serviço?`;
  if (voice) return `Para ${data.service.name}, tenho ${slots.map((s) => s.label).join(", ou ")}. ${slots.length > 1 ? "Prefere o primeiro ou o segundo?" : "Diga primeiro para escolher esse."}`;
  return `Horários para ${data.service.name}:\n${slots.map((s, i) => `${i + 1}. ${s.label}, com ${s.vet_name}`).join("\n")}\nQual você prefere? Responda com o número.`;
}

function booked(a: Json): string {
  return `Agendado! ${a.pet}, ${a.service} com ${a.vet}, ${a.label}.${a.preparation ? ` Preparo: ${a.preparation}` : ""} Posso ajudar em mais alguma coisa?`;
}

function listed(appointments: Json[]): string {
  if (appointments.length === 0) return "Você não tem agendamentos futuros. Quer marcar algum?";
  return `Seus próximos agendamentos:\n${appointments.map((a) => `- ${a.pet}: ${a.service} com ${a.vet}, ${a.label}`).join("\n")}`;
}
