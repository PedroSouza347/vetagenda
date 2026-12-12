import { NextResponse } from "next/server";
import { z } from "zod";
import { assistantModel } from "@/lib/assistant/demo";
import { runAssistantTurn } from "@/lib/assistant/runtime";
import { kickGoogleSync } from "@/lib/google/kick";
import { currentConversation, jsonError, publicContext } from "@/lib/public/context";
import { rateLimit } from "@/lib/rate-limit";

export const maxDuration = 120;

const Body = z.object({
  message: z.string().trim().min(1).max(2000),
  modality: z.enum(["text", "voice"]).default("text"),
});

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Mensagem vazia ou longa demais.", 400);

  const { clinic, conversations, repo } = await publicContext(slug);
  if (!clinic) return jsonError("Clínica não encontrada.", 404);
  const conversation = await currentConversation(clinic, conversations);
  if (!conversation) return jsonError("Sessão expirada. Recarregue a página.", 401);
  if (!rateLimit(`chat:${conversation.id}`, 20, 60_000)) {
    return jsonError("Você enviou muitas mensagens seguidas. Aguarde um instante.", 429);
  }

  if (parsed.data.modality === "voice" && conversation.channel !== "web_voice") {
    await conversations.update(clinic.id, conversation.id, { channel: "web_voice" });
  }

  const out = await runAssistantTurn(
    {
      clinic,
      conversationId: conversation.id,
      channel: parsed.data.modality === "voice" ? "web_voice" : "web_text",
      modality: parsed.data.modality,
      verifiedPhone: conversation.verifiedPhone,
      privacyConsentGiven: conversation.privacyConsentAt !== null,
      userText: parsed.data.message,
    },
    {
      model: assistantModel(),
      conversations,
      repo,
      modelId: process.env.ASSISTANT_MODEL || undefined,
      effort: (process.env.ASSISTANT_EFFORT as "low" | "medium" | "high" | undefined) || undefined,
    },
  );

  // Link the conversation to the tutor once they are registered.
  if (conversation.verifiedPhone && !conversation.tutorId) {
    const tutor = await repo.findTutorByPhone(clinic.id, conversation.verifiedPhone);
    if (tutor) await conversations.update(clinic.id, conversation.id, { tutorId: tutor.id });
  }

  if (out.toolCalls.some((t) => t.ok && ["create_appointment", "reschedule_appointment", "cancel_appointment"].includes(t.name))) {
    kickGoogleSync(clinic.id);
  }
  return NextResponse.json({ reply: out.reply, needsVerification: out.needsVerification });
}
