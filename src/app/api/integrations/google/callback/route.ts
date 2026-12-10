import { cookies } from "next/headers";
import { after, NextResponse } from "next/server";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { decodeState, emailFromIdToken, exchangeCode, GOOGLE_SCOPES } from "@/lib/google/oauth";
import { runGoogleSync } from "@/lib/google/sync";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { encryptSecret } from "@/lib/util/crypto";

export const maxDuration = 60;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const ctx = await getDashboardContext();
  const back = new URL(ctx.role === "clinic_admin" ? "/painel/integracoes" : "/painel/horarios", req.url);
  const jar = await cookies();
  const state = decodeState(url.searchParams.get("state"), jar.get("g_oauth_nonce")?.value);
  jar.delete({ name: "g_oauth_nonce", path: "/api/integrations/google" });

  const fail = (reason: string) => {
    back.searchParams.set("google", reason);
    return NextResponse.redirect(back);
  };
  if (url.searchParams.get("error")) return fail("cancelado");
  // Same signed-in user, same clinic, and still allowed to manage this vet.
  if (!state || state.userId !== ctx.userId || state.clinicId !== ctx.clinicId) return fail("invalido");
  if (!(ctx.role === "clinic_admin" || ctx.vetId === state.vetId)) return fail("invalido");

  const granted = (url.searchParams.get("scope") ?? "").split(" ");
  if (!granted.includes(GOOGLE_SCOPES[2]!)) return fail("permissao-agenda");

  const code = url.searchParams.get("code");
  if (!code) return fail("invalido");
  let tokens;
  try {
    tokens = await exchangeCode(code);
  } catch (e) {
    console.error("google code exchange failed", e instanceof Error ? e.message : e);
    return fail("erro");
  }
  if (!tokens.refresh_token) return fail("sem-refresh");

  const db = supabaseAdmin();
  const { error } = await db.from("google_calendar_connections").upsert(
    {
      vet_id: state.vetId,
      clinic_id: state.clinicId,
      google_email: emailFromIdToken(tokens.id_token),
      calendar_id: "primary",
      refresh_token_enc: encryptSecret(tokens.refresh_token),
      access_token_enc: encryptSecret(tokens.access_token),
      access_token_expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      status: "active",
      last_error: null,
    },
    { onConflict: "vet_id" },
  );
  if (error) {
    console.error("google connection save failed", error.message);
    return fail("erro");
  }
  // Push the vet's upcoming appointments and read their busy times right away.
  await db
    .from("appointments")
    .update({ google_sync_needed: true })
    .eq("clinic_id", state.clinicId)
    .eq("vet_id", state.vetId)
    .in("status", ["pending", "confirmed"])
    .gte("starts_at", new Date().toISOString());
  after(() => runGoogleSync(db, { clinicId: state.clinicId }).catch((e) => console.error("google sync failed", e)));

  back.searchParams.set("google", "conectado");
  return NextResponse.redirect(back);
}
