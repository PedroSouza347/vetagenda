import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron";
import { googleConfigured } from "@/lib/google/oauth";
import { runGoogleSync } from "@/lib/google/sync";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const maxDuration = 300;

export async function GET(req: Request) {
  if (!cronAuthorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  if (!googleConfigured()) return NextResponse.json({ skipped: "google not configured" });
  return NextResponse.json(await runGoogleSync(supabaseAdmin()));
}
