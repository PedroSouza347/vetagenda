import { NextResponse } from "next/server";
import { z } from "zod";
import { currentConversation, jsonError, publicContext } from "@/lib/public/context";
import { rateLimit } from "@/lib/rate-limit";
import { maskPhone, normalizePhone } from "@/lib/util/phone";
import { checkPhoneVerification } from "@/lib/verification/phone-verification";

const Body = z.object({ phone: z.string().max(30), code: z.string().max(10) });

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  const phone = parsed.success ? normalizePhone(parsed.data.phone) : null;
  if (!parsed.success || !phone) return jsonError("Dados inválidos.", 400);

  const { clinic, conversations, repo } = await publicContext(slug);
  if (!clinic) return jsonError("Clínica não encontrada.", 404);
  const conversation = await currentConversation(clinic, conversations);
  if (!conversation) return jsonError("Sessão expirada. Recarregue a página.", 401);

  if (!rateLimit(`check:${conversation.id}`, 6, 10 * 60_000)) {
    return jsonError("Muitas tentativas. Peça um novo código em alguns minutos.", 429);
  }
  if (!(await checkPhoneVerification(phone, parsed.data.code.trim()))) {
    return jsonError("Código incorreto ou expirado.", 400);
  }

  const tutor = await repo.findTutorByPhone(clinic.id, phone);
  await conversations.update(clinic.id, conversation.id, { verifiedPhone: phone, tutorId: tutor?.id ?? null });
  return NextResponse.json({ verified: true, phone: maskPhone(phone), knownTutor: tutor !== null });
}
