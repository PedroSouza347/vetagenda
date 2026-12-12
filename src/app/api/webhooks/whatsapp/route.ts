import { after, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { answerWhatsAppSender, enqueueWhatsAppMessages } from "@/lib/whatsapp/inbound";
import { parseWhatsAppWebhook, verifyWhatsAppSignature } from "@/lib/whatsapp/webhook";

export const maxDuration = 120;

/** Meta's subscription handshake. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === token) {
    return new NextResponse(url.searchParams.get("hub.challenge") ?? "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWhatsAppSignature(raw, req.headers.get("x-hub-signature-256"), process.env.WHATSAPP_APP_SECRET ?? "")) {
    return new NextResponse("Invalid signature", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new NextResponse("Bad request", { status: 400 });
  }
  const messages = parseWhatsAppWebhook(payload);
  const db = supabaseAdmin();
  // Stored first: if this fails, the error status makes Meta deliver the messages again.
  const waiting = await enqueueWhatsAppMessages(db, messages);

  // Acknowledge now (Meta retries slow webhooks) and answer after the response.
  after(() =>
    Promise.all(
      waiting.map((to) =>
        answerWhatsAppSender(db, to).catch((e) =>
          console.error("whatsapp answer failed", { clinicId: to.clinicId, error: e instanceof Error ? e.message : e }),
        ),
      ),
    ),
  );
  return NextResponse.json({ received: messages.length });
}
