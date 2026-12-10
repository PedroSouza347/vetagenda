import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { authorizationUrl, encodeState, googleConfigured } from "@/lib/google/oauth";
import { supabaseServer } from "@/lib/supabase/server";

/** Starts the Google OAuth flow for one vet. Allowed for the clinic admin or the vet themself. */
export async function GET(req: Request) {
  const ctx = await getDashboardContext();
  const back = new URL(ctx.role === "clinic_admin" ? "/painel/integracoes" : "/painel/horarios", req.url);
  if (!googleConfigured()) {
    back.searchParams.set("google", "nao-configurado");
    return NextResponse.redirect(back);
  }
  const vetId = new URL(req.url).searchParams.get("vet") ?? "";
  if (!(ctx.role === "clinic_admin" || ctx.vetId === vetId)) return new NextResponse("Forbidden", { status: 403 });

  const supabase = await supabaseServer();
  const { data: vet } = await supabase.from("veterinarians").select("id").eq("clinic_id", ctx.clinicId).eq("id", vetId).maybeSingle();
  if (!vet) return new NextResponse("Not found", { status: 404 });

  const { state, nonce } = encodeState({ clinicId: ctx.clinicId, vetId, userId: ctx.userId });
  (await cookies()).set("g_oauth_nonce", nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/integrations/google",
    maxAge: 600,
  });
  return NextResponse.redirect(authorizationUrl(state, ctx.vetId === vetId ? (ctx.email ?? undefined) : undefined));
}
