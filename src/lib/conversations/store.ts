import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ConversationChannel } from "@/lib/booking/types";

export interface Conversation {
  id: string;
  clinicId: string;
  tutorId: string | null;
  channel: ConversationChannel;
  verifiedPhone: string | null;
  externalRef: string | null;
  privacyConsentAt: Date | null;
  lastMessageAt: Date;
}

export type StoredRole = "user" | "assistant" | "tool";

export interface AppendMessage {
  role: StoredRole;
  /** Human-readable text for the dashboard history. */
  content: string | null;
  /** Exact content blocks exchanged with the model. */
  raw: Anthropic.Beta.BetaContentBlockParam[] | null;
  modality?: "text" | "voice";
  toolName?: string | null;
  toolInput?: unknown;
  toolOutput?: unknown;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const map = (r: any): Conversation => ({
  id: r.id,
  clinicId: r.clinic_id,
  tutorId: r.tutor_id,
  channel: r.channel,
  verifiedPhone: r.verified_phone_e164,
  externalRef: r.external_ref,
  privacyConsentAt: r.privacy_consent_at ? new Date(r.privacy_consent_at) : null,
  lastMessageAt: new Date(r.last_message_at),
});

/** Conversation persistence. Always called with the service-role client and an explicit clinic id. */
export class ConversationStore {
  constructor(private readonly db: SupabaseClient) {}

  async create(clinicId: string, channel: ConversationChannel, opts: { verifiedPhone?: string; externalRef?: string } = {}) {
    const { data, error } = await this.db
      .from("conversations")
      .insert({
        clinic_id: clinicId,
        channel,
        verified_phone_e164: opts.verifiedPhone ?? null,
        external_ref: opts.externalRef ?? null,
      })
      .select("*")
      .single();
    if (error) throw error;
    return map(data);
  }

  async get(clinicId: string, id: string): Promise<Conversation | null> {
    const { data, error } = await this.db.from("conversations").select("*").eq("clinic_id", clinicId).eq("id", id).maybeSingle();
    if (error) throw error;
    return data ? map(data) : null;
  }

  /** Latest conversation for a WhatsApp sender, if still within the idle window. */
  async findRecentByExternalRef(clinicId: string, externalRef: string, idleMs: number): Promise<Conversation | null> {
    const since = new Date(Date.now() - idleMs).toISOString();
    const { data, error } = await this.db
      .from("conversations")
      .select("*")
      .eq("clinic_id", clinicId)
      .eq("external_ref", externalRef)
      .gte("last_message_at", since)
      .order("last_message_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? map(data) : null;
  }

  async update(
    clinicId: string,
    id: string,
    patch: Partial<{ verifiedPhone: string | null; tutorId: string | null; privacyConsentAt: Date; channel: ConversationChannel }>,
  ) {
    const row: Record<string, unknown> = {};
    if (patch.verifiedPhone !== undefined) row.verified_phone_e164 = patch.verifiedPhone;
    if (patch.tutorId !== undefined) row.tutor_id = patch.tutorId;
    if (patch.privacyConsentAt) row.privacy_consent_at = patch.privacyConsentAt.toISOString();
    if (patch.channel) row.channel = patch.channel;
    const { error } = await this.db.from("conversations").update(row).eq("clinic_id", clinicId).eq("id", id);
    if (error) throw error;
  }

  /** History in the shape the Messages API expects, replayed unchanged. */
  async loadModelHistory(clinicId: string, conversationId: string): Promise<Anthropic.Beta.BetaMessageParam[]> {
    const { data, error } = await this.db
      .from("conversation_messages")
      .select("role, raw")
      .eq("clinic_id", clinicId)
      .eq("conversation_id", conversationId)
      .not("raw", "is", null)
      .order("id");
    if (error) throw error;
    return (data ?? []).map((m: any) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.raw,
    }));
  }

  async listForDisplay(clinicId: string, conversationId: string) {
    const { data, error } = await this.db
      .from("conversation_messages")
      .select("id, role, content, modality, tool_name, created_at")
      .eq("clinic_id", clinicId)
      .eq("conversation_id", conversationId)
      .order("id");
    if (error) throw error;
    return data ?? [];
  }

  async append(clinicId: string, conversationId: string, messages: AppendMessage[]) {
    if (messages.length === 0) return;
    const { error } = await this.db.from("conversation_messages").insert(
      messages.map((m) => ({
        clinic_id: clinicId,
        conversation_id: conversationId,
        role: m.role,
        modality: m.modality ?? "text",
        content: m.content,
        raw: m.raw,
        tool_name: m.toolName ?? null,
        tool_input: m.toolInput ?? null,
        tool_output: m.toolOutput ?? null,
      })),
    );
    if (error) throw error;
    await this.db
      .from("conversations")
      .update({ last_message_at: new Date().toISOString() })
      .eq("clinic_id", clinicId)
      .eq("id", conversationId);
  }
}
