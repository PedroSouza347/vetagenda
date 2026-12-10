import { createHmac, timingSafeEqual } from "node:crypto";

/** Verifies Meta's X-Hub-Signature-256 header over the raw request body. */
export function verifyWhatsAppSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex"));
  const given = Buffer.from(header.slice("sha256=".length));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export interface InboundWhatsAppMessage {
  phoneNumberId: string;
  messageId: string;
  /** Sender's WhatsApp id (digits, no plus). */
  from: string;
  profileName: string | null;
  /** Text for text messages, button replies and interactive replies; null for media. */
  text: string | null;
  type: string;
  timestamp: Date;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Extracts the user messages from a webhook payload. Status updates are ignored. */
export function parseWhatsAppWebhook(payload: any): InboundWhatsAppMessage[] {
  if (payload?.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) return [];
  const out: InboundWhatsAppMessage[] = [];
  for (const entry of payload.entry) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== "messages") continue;
      const value = change.value ?? {};
      const phoneNumberId = value.metadata?.phone_number_id;
      if (typeof phoneNumberId !== "string") continue;
      const names = new Map<string, string>(
        (value.contacts ?? []).map((c: any) => [String(c?.wa_id), String(c?.profile?.name ?? "")]),
      );
      for (const m of value.messages ?? []) {
        if (typeof m?.id !== "string" || typeof m?.from !== "string") continue;
        const text =
          m.type === "text"
            ? m.text?.body
            : m.type === "button"
              ? m.button?.text
              : m.type === "interactive"
                ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title)
                : null;
        out.push({
          phoneNumberId,
          messageId: m.id,
          from: m.from.replace(/\D/g, ""),
          profileName: names.get(m.from) || null,
          text: typeof text === "string" ? text : null,
          type: String(m.type ?? "unknown"),
          timestamp: new Date(Number(m.timestamp ?? 0) * 1000 || Date.now()),
        });
      }
    }
  }
  return out;
}

/**
 * WhatsApp ids are E.164 digits, but Brazilian mobiles registered before the
 * ninth digit often arrive without it (55 + DDD + 8 digits). Tutors are stored
 * with the nine-digit number, so add it back for mobile ranges (first digit 6-9).
 */
export function phoneFromWhatsAppId(waId: string): string {
  const digits = waId.replace(/\D/g, "");
  const m = /^55(\d{2})([6-9]\d{7})$/.exec(digits);
  return m ? `+55${m[1]}9${m[2]}` : `+${digits}`;
}

const OPT_OUT = new Set(["SAIR", "PARAR", "STOP", "CANCELAR LEMBRETES", "DESCADASTRAR"]);

/** True when the whole message is an opt-out keyword ("sair", "PARAR."...). */
export function isOptOutKeyword(text: string): boolean {
  const normalized = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\s]/gu, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
  return OPT_OUT.has(normalized);
}
