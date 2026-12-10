import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { anthropicModelClient, runAssistantTurn } from "@/lib/assistant/runtime";
import { SupabaseBookingRepository } from "@/lib/booking/supabase-repository";
import { ConversationStore } from "@/lib/conversations/store";
import { googleConfigured } from "@/lib/google/oauth";
import { runGoogleSync } from "@/lib/google/sync";
import { SendError, type WhatsAppSender, sendWhatsAppText } from "@/lib/notify/senders";
import { rateLimit } from "@/lib/rate-limit";
import { decryptSecret } from "@/lib/util/crypto";
import { type InboundWhatsAppMessage, isOptOutKeyword, phoneFromWhatsAppId } from "./webhook";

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
  return {
    clinicId: data.clinic_id,
    sender: { phoneNumberId, accessToken: decryptSecret(data.whatsapp_access_token_enc) },
  };
}

/** Handles one inbound message end to end. Safe to call more than once per message id. */
export async function handleWhatsAppMessage(db: SupabaseClient, msg: InboundWhatsAppMessage): Promise<void> {
  const target = await loadWhatsAppSender(db, msg.phoneNumberId);
  if (!target) return;
  const { clinicId, sender } = target;

  // Idempotency: Meta retries deliveries; the first insert wins.
  const { error: dupError } = await db.from("whatsapp_inbound_messages").insert({ message_id: msg.messageId, clinic_id: clinicId });
  if (dupError) {
    if (dupError.code === "23505") return;
    throw dupError;
  }

  const repo = new SupabaseBookingRepository(db);
  const clinic = await repo.getClinic(clinicId);
  if (!clinic) return;
  const phone = phoneFromWhatsAppId(msg.from);
  const reply = (text: string) => sendWhatsAppText(sender, msg.from, text);

  if (!msg.text) {
    await reply("Por enquanto consigo ler apenas mensagens de texto. Pode escrever o que precisa?");
    return;
  }

  const tutor = await repo.findTutorByPhone(clinicId, phone);

  if (isOptOutKeyword(msg.text)) {
    if (tutor) await db.from("tutors").update({ reminders_opt_out: true }).eq("clinic_id", clinicId).eq("id", tutor.id);
    await reply(`Pronto, você não vai mais receber lembretes da ${clinic.name}. Se mudar de ideia, é só falar com a clínica.`);
    return;
  }

  // The tutor wrote to the clinic on WhatsApp: record the opt-in for WhatsApp reminders.
  if (tutor) await db.from("tutors").update({ whatsapp_opt_in: true }).eq("clinic_id", clinicId).eq("id", tutor.id).eq("whatsapp_opt_in", false);

  if (!rateLimit(`wa:${clinicId}:${msg.from}`, 15, 60_000)) {
    await reply("Recebi muitas mensagens seguidas. Aguarde um instante e envie de novo, por favor.");
    return;
  }

  const conversations = new ConversationStore(db);
  const conversation =
    (await conversations.findRecentByExternalRef(clinicId, msg.from, IDLE_WINDOW_MS)) ??
    (await conversations.create(clinicId, "whatsapp", { verifiedPhone: phone, externalRef: msg.from }));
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
      userText: msg.text.slice(0, 2000),
    },
    {
      model: anthropicModelClient(),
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
