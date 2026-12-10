import { NextResponse } from "next/server";
import { z } from "zod";
import { clientIp, currentConversation, jsonError, publicContext } from "@/lib/public/context";
import { rateLimit } from "@/lib/rate-limit";
import { startPhoneVerification } from "@/lib/verification/phone-verification";
import { normalizePhone } from "@/lib/util/phone";

const Body = z.object({ phone: z.string().max(30), consent: z.literal(true) });

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Informe o telefone e aceite o aviso de privacidade.", 400);

  const phone = normalizePhone(parsed.data.phone);
  if (!phone) return jsonError("Telefone inválido. Use DDD e número, por exemplo (11) 98888-7777.", 400);

  const { clinic, conversations } = await publicContext(slug);
  if (!clinic) return jsonError("Clínica não encontrada.", 404);
  const conversation = await currentConversation(clinic, conversations);
  if (!conversation) return jsonError("Sessão expirada. Recarregue a página.", 401);

  const ip = await clientIp();
  if (!rateLimit(`verify:${phone}`, 3, 10 * 60_000) || !rateLimit(`verify-ip:${ip}`, 10, 60 * 60_000)) {
    return jsonError("Muitas tentativas. Aguarde alguns minutos.", 429);
  }

  await conversations.update(clinic.id, conversation.id, { privacyConsentAt: new Date() });
  const result = await startPhoneVerification(phone);
  if (!result.ok) {
    return jsonError(
      result.error === "verification_unavailable"
        ? "A confirmação por SMS não está configurada nesta clínica."
        : "Não foi possível enviar o SMS. Confira o número e tente de novo.",
      502,
    );
  }
  return NextResponse.json({ sent: true });
}
