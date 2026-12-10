import "server-only";

/** Thin clients for the delivery providers. Each throws SendError with a readable reason. */

import { SendError } from "./errors";

export { SendError };

async function failFrom(res: Response, provider: string): Promise<never> {
  const body = await res.text().catch(() => "");
  const retryable = res.status === 429 || res.status >= 500;
  throw new SendError(`${provider} ${res.status}: ${body.slice(0, 300)}`, retryable);
}

export async function sendEmail(p: { to: string; subject: string; text: string; html: string; unsubscribeUrl: string }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from) throw new SendError("E-mail não configurado (RESEND_API_KEY / EMAIL_FROM)", false);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [p.to],
      subject: p.subject,
      text: p.text,
      html: p.html,
      headers: { "List-Unsubscribe": `<${p.unsubscribeUrl}>` },
    }),
  });
  if (!res.ok) await failFrom(res, "Resend");
}

export async function sendSms(p: { to: string; body: string }) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) throw new SendError("SMS não configurado (Twilio)", false);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ To: p.to, From: from, Body: p.body }),
  });
  if (!res.ok) await failFrom(res, "Twilio");
}

export interface WhatsAppSender {
  phoneNumberId: string;
  accessToken: string;
}

const graph = (path: string) => `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_API_VERSION || "v23.0"}/${path}`;

async function postWhatsApp(sender: WhatsAppSender, payload: Record<string, unknown>) {
  const res = await fetch(graph(`${sender.phoneNumberId}/messages`), {
    method: "POST",
    headers: { Authorization: `Bearer ${sender.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
  });
  if (!res.ok) await failFrom(res, "WhatsApp");
}

/** Free-form text: only allowed inside the 24h customer service window. */
export async function sendWhatsAppText(sender: WhatsAppSender, to: string, text: string) {
  // WhatsApp caps text bodies at 4096 characters.
  for (let i = 0; i < text.length; i += 4000) {
    await postWhatsApp(sender, { to: to.replace(/^\+/, ""), type: "text", text: { body: text.slice(i, i + 4000), preview_url: false } });
  }
}

/** Approved template: required to start a conversation (reminders). */
export async function sendWhatsAppTemplate(
  sender: WhatsAppSender,
  to: string,
  template: { name: string; language: string },
  params: string[],
) {
  await postWhatsApp(sender, {
    to: to.replace(/^\+/, ""),
    type: "template",
    template: {
      name: template.name,
      language: { code: template.language },
      components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
    },
  });
}
