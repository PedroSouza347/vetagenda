import { createHmac, timingSafeEqual } from "node:crypto";

/** Signed, non-expiring token identifying a tutor for the reminder opt-out link. */
function secret(): Buffer {
  const raw = process.env.SESSION_SECRET;
  if (!raw || raw.length < 32) throw new Error("SESSION_SECRET must be set (at least 32 characters)");
  return Buffer.from(raw);
}

const mac = (body: string) => createHmac("sha256", secret()).update(`optout:${body}`).digest("base64url");

export function unsubscribeToken(clinicId: string, tutorId: string): string {
  const body = Buffer.from(`${clinicId}:${tutorId}`).toString("base64url");
  return `${body}.${mac(body)}`;
}

export function readUnsubscribeToken(token: string | undefined): { clinicId: string; tutorId: string } | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const [clinicId, tutorId] = Buffer.from(body, "base64url").toString().split(":");
  return clinicId && tutorId ? { clinicId, tutorId } : null;
}

export function unsubscribeUrl(clinicId: string, tutorId: string): string {
  return `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/lembretes/sair?t=${unsubscribeToken(clinicId, tutorId)}`;
}
