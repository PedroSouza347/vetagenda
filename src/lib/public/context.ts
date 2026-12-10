import "server-only";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { SupabaseBookingRepository } from "@/lib/booking/supabase-repository";
import type { Clinic } from "@/lib/booking/types";
import { type Conversation, ConversationStore } from "@/lib/conversations/store";
import { readTutorSession } from "@/lib/session/tutor-session";
import { supabaseAdmin } from "@/lib/supabase/admin";

/** Server-side context for public routes. The tenant comes from the URL slug only. */
export async function publicContext(slug: string) {
  const db = supabaseAdmin();
  const repo = new SupabaseBookingRepository(db);
  const conversations = new ConversationStore(db);
  const clinic = await repo.getClinicBySlug(slug);
  return { db, repo, conversations, clinic };
}

export async function currentConversation(clinic: Clinic, conversations: ConversationStore): Promise<Conversation | null> {
  const session = await readTutorSession(clinic.id);
  return session ? conversations.get(clinic.id, session.conversationId) : null;
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

export function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}
