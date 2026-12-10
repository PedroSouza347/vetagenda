import "server-only";
import { after } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { googleConfigured } from "./oauth";
import { runGoogleSync } from "./sync";

/**
 * Pushes pending appointment changes to Google right after the response is sent,
 * so vets see them without waiting for the cron. The cron still catches anything missed.
 */
export function kickGoogleSync(clinicId: string) {
  if (!googleConfigured()) return;
  after(async () => {
    const db = supabaseAdmin();
    const { count } = await db
      .from("google_calendar_connections")
      .select("vet_id", { count: "exact", head: true })
      .eq("clinic_id", clinicId)
      .eq("status", "active");
    if (!count) return;
    await runGoogleSync(db, { clinicId, pullBusy: false }).catch((e) => console.error("google push failed", e));
  });
}
