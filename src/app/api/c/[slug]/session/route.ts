import { NextResponse } from "next/server";
import { clientIp, currentConversation, jsonError, publicContext } from "@/lib/public/context";
import { rateLimit } from "@/lib/rate-limit";
import { writeTutorSession } from "@/lib/session/tutor-session";
import { maskPhone } from "@/lib/util/phone";

/** Starts (or resumes) the tutor's web chat session. */
export async function POST(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { clinic, conversations } = await publicContext(slug);
  if (!clinic) return jsonError("Clínica não encontrada.", 404);

  let conversation = await currentConversation(clinic, conversations);
  if (!conversation) {
    if (!rateLimit(`session:${await clientIp()}`, 20, 60 * 60_000)) {
      return jsonError("Muitas conversas iniciadas. Tente mais tarde.", 429);
    }
    conversation = await conversations.create(clinic.id, "web_text");
    await writeTutorSession(conversation.id, clinic.id);
  }

  return NextResponse.json({
    verified: conversation.verifiedPhone !== null,
    phone: conversation.verifiedPhone ? maskPhone(conversation.verifiedPhone) : null,
    history: (await conversations.listForDisplay(clinic.id, conversation.id))
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
      .map((m) => ({ role: m.role, text: m.content as string })),
  });
}
