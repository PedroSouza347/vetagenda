"use server";

import { redirect } from "next/navigation";
import { readUnsubscribeToken } from "@/lib/notify/unsubscribe";
import { supabaseAdmin } from "@/lib/supabase/admin";

/** POST only, so link scanners in mail clients cannot opt people out by visiting the URL. */
export async function optOutAction(form: FormData) {
  const token = String(form.get("t") ?? "");
  const who = readUnsubscribeToken(token);
  if (!who) redirect("/lembretes/sair");
  const { error } = await supabaseAdmin()
    .from("tutors")
    .update({ reminders_opt_out: true })
    .eq("clinic_id", who.clinicId)
    .eq("id", who.tutorId);
  if (error) throw new Error("Não foi possível salvar. Tente de novo.");
  redirect(`/lembretes/sair?t=${encodeURIComponent(token)}&ok=1`);
}
