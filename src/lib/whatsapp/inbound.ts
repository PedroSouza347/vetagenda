import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assistantModel } from "@/lib/assistant/demo";
import { runAssistantTurn } from "@/lib/assistant/runtime";
import { SupabaseBookingRepository } from "@/lib/booking/supabase-repository";
import { ConversationStore } from "@/lib/conversations/store";
import { googleConfigured } from "@/lib/google/oauth";
import { runGoogleSync } from "@/lib/google/sync";
import { SendError, type WhatsAppSender, sendWhatsAppText } from "@/lib/notify/senders";
import { rateLimit } from "@/lib/rate-limit";
import { decryptSecret } from "@/lib/util/crypto";
import { drainQueue, type InboundQueue, type QueuedMessage, readBatch } from "./queue";
import { type InboundWhatsAppMessage, phoneFromWhatsAppId } from "./webhook";

/** A conversation on WhatsApp continues while messages keep coming within this window. */
const IDLE_WINDOW_MS = 12 * 60 * 60 * 1000;

export async function loadWhatsAppSender(db: SupabaseClient, phoneNumberId: string): Promise<{ clinicId: string; sender: WhatsAppSender } | null> {
  const { data, error } = await db
    .from("clinic_integrations")
    .select("clinic_id, whatsapp_enabled, whatsapp_phone_number_id, whatsapp_access_token_enc")
    .eq("whatsapp_phone_number_id", phoneNumberId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.whatsapp_enabled || !data.whatsapp_access_token_enc) return null;
  try {
    return {
      clinicId: data.clinic_id,
      sender: { phoneNumberId, accessToken: decryptSecret(data.whatsapp_access_token_enc) },
    };
  } catch {
    // One clinic's unreadable token must not make the webhook fail for the others.
    console.error("whatsapp token unreadable: save it again in the dashboard", { clinicId: data.clinic_id });
    return null;
  }
}

/** A person with messages waiting at a clinic. */
export interface WaitingSender {
  clinicId: string;
  sender: WhatsAppSender;
  from: string;
}

/**
 * Stores the messages of a webhook delivery, before it is acknowledged, and returns
 * who is waiting for an answer. Safe to call more than once per message id.
 */
export async function enqueueWhatsAppMessages(db: SupabaseClient, messages: InboundWhatsAppMessage[]): Promise<WaitingSender[]> {
  const waiting = new Map<string, WaitingSender>();
  for (const msg of messages) {
    const target = await loadWhatsAppSender(db, msg.phoneNumberId);
    if (!target) continue;
    // Idempotency: Meta retries deliveries; the first insert wins.
    const { error } = await db
      .from("whatsapp_inbound_messages")
      .insert({ message_id: msg.messageId, clinic_id: target.clinicId, sender: msg.from, body: msg.text });
    if (error && error.code !== "23505") throw error;
    waiting.set(`${target.clinicId}:${msg.from}`, { ...target, from: msg.from });
  }
  return [...waiting.values()];
}

/** Answers everything a sender has waiting, unless another worker is already doing it. */
export async function answerWhatsAppSender(db: SupabaseClient, to: WaitingSender): Promise<void> {
  const queue: InboundQueue = {
    async claim() {
      const { data, error } = await db.rpc("claim_whatsapp_messages", { p_clinic_id: to.clinicId, p_sender: to.from });
      if (error) throw error;
      return ((data ?? []) as Array<{ message_id: string; body: string | null }>).map((m) => ({ id: m.message_id, text: m.body }));
    },
    async complete(ids) {
      const { error } = await db.rpc("complete_whatsapp_messages", { p_clinic_id: to.clinicId, p_message_ids: ids });
      if (error) throw error;
    },
  };
  await drainQueue(queue, (batch) => answerBatch(db, to, batch));
}

async function answerBatch(db: SupabaseClient, { clinicId, sender, from }: WaitingSender, batch: QueuedMessage[]): Promise<void> {
  const repo = new SupabaseBookingRepository(db);
  const clinic = await repo.getClinic(clinicId);
  if (!clinic) return;
  const phone = phoneFromWhatsAppId(from);
  const reply = (text: string) => sendWhatsAppText(sender, from, text);

  const { optOut, text, onlyMedia } = readBatch(batch);
  if (onlyMedia) {
    await reply("Por enquanto consigo ler apenas mensagens de texto. Pode escrever o que precisa?");
    return;
  }

  const tutor = await repo.findTutorByPhone(clinicId, phone);

  if (optOut) {
    if (tutor) await db.from("tutors").update({ reminders_opt_out: true }).eq("clinic_id", clinicId).eq("id", tutor.id);
    await reply(`Pronto, você não vai mais receber lembretes da ${clinic.name}. Se mudar de ideia, é só falar com a clínica.`);
    if (!text) return;
  }

  // The tutor wrote to the clinic on WhatsApp: record the opt-in for WhatsApp reminders.
  if (tutor) await db.from("tutors").update({ whatsapp_opt_in: true }).eq("clinic_id", clinicId).eq("id", tutor.id).eq("whatsapp_opt_in", false);

  if (!rateLimit(`wa:${clinicId}:${from}`, 15, 60_000)) {
    await reply("Recebi muitas mensagens seguidas. Aguarde um instante e envie de novo, por favor.");
    return;
  }

  const conversations = new ConversationStore(db);
  const conversation =
    (await conversations.findRecentByExternalRef(clinicId, from, IDLE_WINDOW_MS)) ??
    (await conversations.create(clinicId, "whatsapp", { verifiedPhone: phone, externalRef: from }));
  if (tutor && !conversation.tutorId) await conversations.update(clinicId, conversation.id, { tutorId: tutor.id });

  const out = await runAssistantTurn(
    {
      clinic,
      conversationId: conversation.id,
      channel: "whatsapp",
      modality: "text",
      // On WhatsApp the sender's number is the identity, verified by Meta.
      verifiedPhone: phone,
      privacyConsentGiven: conversation.privacyConsentAt !== null,
      userText: text.slice(0, 4000),
    },
    {
      model: assistantModel(),
      conversations,
      repo,
      modelId: process.env.ASSISTANT_MODEL || undefined,
      effort: (process.env.ASSISTANT_EFFORT as "low" | "medium" | "high" | undefined) || undefined,
    },
  );

  if (!conversation.tutorId) {
    const registered = await repo.findTutorByPhone(clinicId, phone);
    if (registered) {
      await conversations.update(clinicId, conversation.id, { tutorId: registered.id });
      await db.from("tutors").update({ whatsapp_opt_in: true }).eq("clinic_id", clinicId).eq("id", registered.id);
    }
  }

  try {
    await reply(out.reply);
  } catch (e) {
    // The reply is stored in the conversation either way; the dashboard shows it.
    if (!(e instanceof SendError)) throw e;
    console.error("whatsapp reply failed", { clinicId, error: e.message });
  }

  if (googleConfigured() && out.toolCalls.some((t) => t.ok && ["create_appointment", "reschedule_appointment", "cancel_appointment"].includes(t.name))) {
    // Already running after the webhook response: push to Google once the tutor has the reply.
    await runGoogleSync(db, { clinicId, pullBusy: false }).catch((e) => console.error("google push failed", e));
  }
}
