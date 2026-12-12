import Anthropic from "@anthropic-ai/sdk";
import type { BookingRepository } from "@/lib/booking/repository";
import type { Clinic, ConversationChannel } from "@/lib/booking/types";
import type { AppendMessage } from "@/lib/conversations/store";
import { buildSystemPrompt, buildTurnContext } from "./prompt";
import { type ToolResult, executeTool } from "./tools/handlers";
import { toolDefinitions } from "./tools/schemas";

/**
 * Channel-agnostic assistant turn (web text, web voice, WhatsApp).
 *
 * Manual tool loop on the Messages API: every tool call is validated by
 * executeTool and logged, and the model can only touch data through those tools.
 * The full content of every message (thinking, tool_use, tool_result) is stored
 * and replayed unchanged, so the history is append-only. It is saved as the turn
 * goes: a booking stays on record even when a later model call fails.
 */

export const DEFAULT_MODEL = "claude-opus-5-5";
const MAX_MODEL_CALLS = 8;
/** Tools that change the agenda: after one succeeds, the tutor must not be told to start over. */
const AGENDA_CHANGES = new Set(["create_appointment", "reschedule_appointment", "cancel_appointment"]);

type Effort = "low" | "medium" | "high";

export interface ModelClient {
  create(params: Anthropic.Beta.MessageCreateParamsNonStreaming): Promise<Anthropic.Beta.BetaMessage>;
}

export interface ConversationPersistence {
  loadModelHistory(clinicId: string, conversationId: string): Promise<Anthropic.Beta.BetaMessageParam[]>;
  append(clinicId: string, conversationId: string, messages: AppendMessage[]): Promise<void>;
}

export interface TurnInput {
  clinic: Clinic;
  conversationId: string;
  channel: ConversationChannel;
  modality: "text" | "voice";
  verifiedPhone: string | null;
  privacyConsentGiven: boolean;
  userText: string;
  now?: Date;
}

export interface TurnDeps {
  model: ModelClient;
  conversations: ConversationPersistence;
  repo: BookingRepository;
  modelId?: string;
  effort?: Effort;
}

export interface TurnOutput {
  reply: string;
  /** A tool needed a verified phone: the web UI should open the verification form. */
  needsVerification: boolean;
  toolCalls: Array<{ name: string; ok: boolean }>;
}

export function anthropicModelClient(client = new Anthropic()): ModelClient {
  return { create: (params) => client.beta.messages.create(params) };
}

function textOf(content: Anthropic.Beta.BetaContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

export async function runAssistantTurn(input: TurnInput, deps: TurnDeps): Promise<TurnOutput> {
  const now = input.now ?? new Date();
  const { clinic } = input;
  const history = await deps.conversations.loadModelHistory(clinic.id, input.conversationId);

  const userMessage: Anthropic.Beta.BetaMessageParam = {
    role: "user",
    content: [
      {
        type: "text",
        text: buildTurnContext({
          clinic,
          now,
          channel: input.channel,
          modality: input.modality,
          phoneVerified: input.verifiedPhone !== null,
          privacyConsentGiven: input.privacyConsentGiven,
        }),
      },
      { type: "text", text: input.userText },
    ],
  };
  const messages: Anthropic.Beta.BetaMessageParam[] = [...history, userMessage];
  // The stored history must end with an assistant turn so the next user turn can follow it.
  let endsWithAssistant = false;
  const save = async (batch: AppendMessage[]) => {
    await deps.conversations.append(clinic.id, input.conversationId, batch);
    endsWithAssistant = batch.filter((m) => m.raw !== null).at(-1)?.role === "assistant";
  };
  await save([
    { role: "user", content: input.userText, raw: userMessage.content as Anthropic.Beta.BetaContentBlockParam[], modality: input.modality },
  ]);

  const tools = toolDefinitions() as Anthropic.Beta.BetaTool[];
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: "text", text: buildSystemPrompt(clinic), cache_control: { type: "ephemeral" } },
  ];
  const toolCtx = {
    clinicId: clinic.id,
    verifiedPhone: input.verifiedPhone,
    channel: input.channel,
    privacyConsentGiven: input.privacyConsentGiven,
    repo: deps.repo,
    now: () => now,
  };

  const toolCalls: TurnOutput["toolCalls"] = [];
  let needsVerification = false;
  let reply = "";

  try {
    for (let call = 0; call < MAX_MODEL_CALLS; call++) {
      const response = await deps.model.create({
        model: deps.modelId ?? DEFAULT_MODEL,
        max_tokens: 16000,
        system,
        tools,
        messages,
        output_config: { effort: deps.effort ?? "medium" },
        // Server-side fallback: if a safety classifier declines, the API re-runs on a fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        cache_control: { type: "ephemeral" },
      });

      if (response.stop_reason === "refusal") {
        // Not stored: the content may be empty or cut short. The reply below takes its place.
        reply = `Não consigo ajudar com isso por aqui. Para falar com a equipe, ligue para ${clinic.phoneE164 ?? "a clínica"}.`;
        break;
      }

      const assistantRow: AppendMessage = {
        role: "assistant",
        content: textOf(response.content) || null,
        raw: response.content as Anthropic.Beta.BetaContentBlockParam[],
        modality: input.modality,
      };
      const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
        reply = textOf(response.content);
        if (reply) await save([assistantRow]);
        break;
      }

      // Run the calls of this turn (independent lookups can run in parallel) and
      // return all results in a single user message.
      const results: ToolResult[] = await Promise.all(toolUses.map((t) => executeTool(t.name, t.input, toolCtx)));
      const resultBlocks: Anthropic.Beta.BetaToolResultBlockParam[] = toolUses.map((t, i) => {
        const r = results[i]!;
        toolCalls.push({ name: t.name, ok: r.ok });
        if (!r.ok && r.error.code === "phone_not_verified") needsVerification = true;
        return {
          type: "tool_result",
          tool_use_id: t.id,
          content: JSON.stringify(r.ok ? r.data : r.error),
          is_error: !r.ok,
        };
      });
      messages.push({ role: "assistant", content: response.content }, { role: "user", content: resultBlocks });
      // One insert, so a tool call is never stored without its result.
      await save([
        assistantRow,
        { role: "tool", content: null, raw: resultBlocks },
        // Readable log rows for the dashboard (not replayed to the model).
        ...toolUses.map((t, i): AppendMessage => ({
          role: "tool", content: null, raw: null, toolName: t.name, toolInput: t.input, toolOutput: results[i],
        })),
      ]);
    }
  } catch (error) {
    console.error("[assistant] turn failed", error);
    reply = toolCalls.some((t) => t.ok && AGENDA_CHANGES.has(t.name))
      ? "Sua alteração na agenda foi feita, mas tive um problema técnico para enviar os detalhes. Não precisa pedir de novo: em instantes, me pergunte pelos seus agendamentos para conferir."
      : "Tive um problema técnico agora. Pode tentar de novo em instantes?";
    endsWithAssistant = false;
  }

  if (!reply) reply = "Pode repetir, por favor? Não consegui concluir sua solicitação.";

  if (!endsWithAssistant) {
    await save([{ role: "assistant", content: reply, raw: [{ type: "text", text: reply }], modality: input.modality }]);
  }
  return { reply, needsVerification, toolCalls };
}
