import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

/**
 * Tutor chat session: an httpOnly cookie holding the conversation id, signed
 * with HMAC-SHA256. The conversation row (server side) holds the verified phone;
 * the browser never sees or chooses it.
 */
const COOKIE = "vet_chat";
const MAX_AGE_SECONDS = 60 * 60 * 24; // one day

interface Payload {
  c: string; // conversation id
  k: string; // clinic id
  e: number; // expiry, epoch seconds
}

function secret(): Buffer {
  const raw = process.env.SESSION_SECRET;
  if (!raw || raw.length < 32) throw new Error("SESSION_SECRET must be set (at least 32 characters)");
  return Buffer.from(raw);
}

function sign(data: string): string {
  return createHmac("sha256", secret()).update(data).digest("base64url");
}

export function encodeSession(conversationId: string, clinicId: string): string {
  const payload: Payload = { c: conversationId, k: clinicId, e: Math.floor(Date.now() / 1000) + MAX_AGE_SECONDS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function decodeSession(token: string | undefined): { conversationId: string; clinicId: string } | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Payload;
    if (p.e < Date.now() / 1000) return null;
    return { conversationId: p.c, clinicId: p.k };
  } catch {
    return null;
  }
}

export async function readTutorSession(clinicId: string) {
  const store = await cookies();
  const session = decodeSession(store.get(COOKIE)?.value);
  return session && session.clinicId === clinicId ? session : null;
}

export async function writeTutorSession(conversationId: string, clinicId: string) {
  const store = await cookies();
  store.set(COOKIE, encodeSession(conversationId, clinicId), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function clearTutorSession() {
  (await cookies()).delete(COOKIE);
}
