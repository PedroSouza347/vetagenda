import { NextResponse } from "next/server";
import { verifyTwilioSignature } from "@/lib/notify/twilio-signature";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { normalizePhone } from "@/lib/util/phone";
import { isOptOutKeyword } from "@/lib/whatsapp/webhook";

const twiml = (message?: string) =>
  new NextResponse(
    `<?xml version="1.0" encoding="UTF-8"?><Response>${message ? `<Message>${message}</Message>` : ""}</Response>`,
    { headers: { "Content-Type": "text/xml" } },
  );

/** Inbound SMS replies. Handles SAIR: opts the number out of reminders at every clinic that texts it. */
export async function POST(req: Request) {
  const form = await req.formData();
  const params = Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)]));
  // Twilio signs the public URL configured in the console.
  const url = `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/api/webhooks/twilio/sms`;
  if (!verifyTwilioSignature(url, params, req.headers.get("x-twilio-signature"), process.env.TWILIO_AUTH_TOKEN ?? "")) {
    return new NextResponse("Invalid signature", { status: 401 });
  }
  const phone = normalizePhone(params.From ?? "");
  if (!phone || !isOptOutKeyword(params.Body ?? "")) return twiml();

  const { error } = await supabaseAdmin().from("tutors").update({ reminders_opt_out: true }).eq("phone_e164", phone);
  if (error) {
    console.error("sms opt-out failed", error.message);
    return new NextResponse("Error", { status: 500 });
  }
  return twiml("Pronto, você não vai mais receber lembretes por SMS neste número.");
}
