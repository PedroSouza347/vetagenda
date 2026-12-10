import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { MemoryBookingRepository } from "@/lib/booking/memory-repository";
import type { Clinic } from "@/lib/booking/types";
import type { AppendMessage } from "@/lib/conversations/store";
import { type ConversationPersistence, type ModelClient, runAssistantTurn } from "./runtime";

const clinic: Clinic = {
  id: "11111111-1111-4111-8111-111111111111", slug: "demo", name: "Clínica Demo", phoneE164: "+5511999990000",
  email: null, address: null, about: null, timezone: "America/Sao_Paulo", slotStepMinutes: 30, minBookingLeadMinutes: 60,
  bookingHorizonDays: 60, minCancelNoticeMinutes: 0, autoConfirmAssistantBookings: true, privacyNoticeVersion: "2026-01",
};

function memoryConversations() {
  const rows: AppendMessage[] = [];
  const store: ConversationPersistence = {
    async loadModelHistory() {
      return rows.filter((r) => r.raw).map((r) => ({ role: r.role === "assistant" ? "assistant" : "user", content: r.raw! }));
    },
    async append(_c, _id, msgs) {
      rows.push(...msgs);
    },
  };
  return { rows, store };
}

function message(content: Anthropic.Beta.BetaContentBlock[], stop: Anthropic.Beta.BetaMessage["stop_reason"]) {
  return { id: "msg", type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason: stop } as unknown as Anthropic.Beta.BetaMessage;
}

/** Fake model: replays scripted responses and records the requests it received. */
function scripted(responses: Anthropic.Beta.BetaMessage[]) {
  const requests: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
  const model: ModelClient = {
    async create(params) {
      requests.push(structuredClone(params));
      const next = responses.shift();
      if (!next) throw new Error("no more scripted responses");
      return next;
    },
  };
  return { model, requests };
}

const repo = () => {
  const r = new MemoryBookingRepository();
  r.clinics.push(clinic);
  return r;
};

describe("runAssistantTurn", () => {
  it("runs tools, feeds results back and returns the final text", async () => {
    const { rows, store } = memoryConversations();
    const { model, requests } = scripted([
      message([{ type: "tool_use", id: "tu_1", name: "get_clinic_info", input: {} } as Anthropic.Beta.BetaToolUseBlock], "tool_use"),
      message([{ type: "text", text: "Somos a Clínica Demo!", citations: null } as Anthropic.Beta.BetaTextBlock], "end_turn"),
    ]);

    const out = await runAssistantTurn(
      { clinic, conversationId: "conv", channel: "web_text", modality: "text", verifiedPhone: null, privacyConsentGiven: false, userText: "Quem são vocês?", now: new Date("2026-12-11T10:00:00-03:00") },
      { model, conversations: store, repo: repo() },
    );

    expect(out.reply).toBe("Somos a Clínica Demo!");
    expect(out.toolCalls).toEqual([{ name: "get_clinic_info", ok: true }]);

    // Second request carries the assistant tool_use and a matching tool_result.
    const second = requests[1]!;
    const toolResultMsg = second.messages.at(-1)!;
    expect(toolResultMsg.role).toBe("user");
    const block = (toolResultMsg.content as Anthropic.Beta.BetaToolResultBlockParam[])[0]!;
    expect(block).toMatchObject({ type: "tool_result", tool_use_id: "tu_1", is_error: false });
    expect(JSON.parse(block.content as string).name).toBe("Clínica Demo");

    // Request shape: Opus 5.5, server-side fallback, tools with schemas, cached system prompt.
    expect(second).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
    expect(second.tools).toHaveLength(8);
    expect(JSON.stringify(second.system)).toContain("Clínica Demo");
    expect(JSON.stringify(second.system)).not.toContain("2026"); // no volatile data in the cached prefix

    // Persisted: user, assistant(tool_use), tool results, log row, assistant(text)
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant", "tool", "tool", "assistant"]);
  });

  it("replays the stored history unchanged on the next turn", async () => {
    const { store } = memoryConversations();
    const first = scripted([message([{ type: "text", text: "Olá!", citations: null } as Anthropic.Beta.BetaTextBlock], "end_turn")]);
    const base = { clinic, conversationId: "conv", channel: "web_text" as const, modality: "text" as const, verifiedPhone: null, privacyConsentGiven: false };
    await runAssistantTurn({ ...base, userText: "Oi" }, { model: first.model, conversations: store, repo: repo() });

    const second = scripted([message([{ type: "text", text: "Claro.", citations: null } as Anthropic.Beta.BetaTextBlock], "end_turn")]);
    await runAssistantTurn({ ...base, userText: "Quero marcar" }, { model: second.model, conversations: store, repo: repo() });

    const msgs = second.requests[0]!.messages;
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs[1]!.content).toEqual(first.requests.length ? [{ type: "text", text: "Olá!", citations: null }] : []);
  });

  it("flags when the web UI must verify the phone", async () => {
    const { store } = memoryConversations();
    const { model } = scripted([
      message([{ type: "tool_use", id: "tu_1", name: "list_tutor_appointments", input: {} } as Anthropic.Beta.BetaToolUseBlock], "tool_use"),
      message([{ type: "text", text: "Confirme seu telefone, por favor.", citations: null } as Anthropic.Beta.BetaTextBlock], "end_turn"),
    ]);
    const out = await runAssistantTurn(
      { clinic, conversationId: "c", channel: "web_text", modality: "text", verifiedPhone: null, privacyConsentGiven: false, userText: "Minhas consultas" },
      { model, conversations: store, repo: repo() },
    );
    expect(out.needsVerification).toBe(true);
  });

  it("answers with a safe message on refusal and keeps history replayable", async () => {
    const { rows, store } = memoryConversations();
    const { model } = scripted([message([], "refusal")]);
    const out = await runAssistantTurn(
      { clinic, conversationId: "c", channel: "web_text", modality: "text", verifiedPhone: null, privacyConsentGiven: false, userText: "..." },
      { model, conversations: store, repo: repo() },
    );
    expect(out.reply).toContain("+5511999990000");
    expect(rows.filter((r) => r.raw).at(-1)!.role).toBe("assistant");
  });

  it("drops a half-finished tool exchange when the model call fails", async () => {
    const { rows, store } = memoryConversations();
    const { model } = scripted([
      message([{ type: "tool_use", id: "tu_1", name: "get_clinic_info", input: {} } as Anthropic.Beta.BetaToolUseBlock], "tool_use"),
    ]);
    const out = await runAssistantTurn(
      { clinic, conversationId: "c", channel: "web_text", modality: "text", verifiedPhone: null, privacyConsentGiven: false, userText: "Oi" },
      { model, conversations: store, repo: repo() },
    );
    expect(out.reply).toMatch(/problema técnico/);
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
  });
});
