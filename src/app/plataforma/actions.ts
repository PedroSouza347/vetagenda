"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AccountError, type NewLogin, provisionLogin } from "@/lib/auth/accounts";
import { requirePlatformAdmin } from "@/lib/auth/platform";
import { supabaseAdmin } from "@/lib/supabase/admin";

export type PlatformResult = { ok: true; login?: { email: string; password: string } } | { ok: false; error: string };

function fail(e: unknown): PlatformResult {
  if (e instanceof AccountError) return { ok: false, error: e.message };
  if (e instanceof z.ZodError) return { ok: false, error: "Confira os campos do formulário." };
  if ((e as { code?: string })?.code === "23505") return { ok: false, error: "Esse endereço de página já está em uso." };
  console.error("[plataforma]", e);
  return { ok: false, error: "Algo deu errado. Tente de novo." };
}

const NewClinic = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().regex(/^[a-z0-9-]{3,60}$/),
  adminEmail: z.email(),
});

export async function createClinicAction(input: z.input<typeof NewClinic>): Promise<PlatformResult> {
  const { supabase } = await requirePlatformAdmin();
  const db = supabaseAdmin();
  let clinicId: string | null = null;
  let login: NewLogin | null = null;
  try {
    const p = NewClinic.parse(input);
    const { data, error } = await supabase.from("clinics").insert({ name: p.name, slug: p.slug }).select("id").single();
    if (error) throw error;
    clinicId = data.id as string;
    const { error: integrationError } = await db.from("clinic_integrations").insert({ clinic_id: clinicId });
    if (integrationError) throw integrationError;
    login = await provisionLogin(db, p.adminEmail);
    const { error: memberError } = await db.from("clinic_members").insert({ clinic_id: clinicId, user_id: login.userId, role: "clinic_admin" });
    if (memberError) throw memberError;
    revalidatePath("/plataforma");
    return { ok: true, login: { email: login.email, password: login.password } };
  } catch (e) {
    // Undo only what this call created: the clinic is brand new and empty.
    if (clinicId) await db.from("clinics").delete().eq("id", clinicId);
    if (login?.created) await db.auth.admin.deleteUser(login.userId);
    return fail(e);
  }
}

const Subscription = z.object({
  id: z.uuid(),
  plan: z.string().trim().min(1).max(40),
  status: z.enum(["trialing", "active", "past_due", "cancelled"]),
  active: z.boolean(),
});

export async function saveSubscriptionAction(input: z.input<typeof Subscription>): Promise<PlatformResult> {
  const { supabase } = await requirePlatformAdmin();
  try {
    const p = Subscription.parse(input);
    const { error } = await supabase
      .from("clinics")
      .update({ subscription_plan: p.plan, subscription_status: p.status, active: p.active })
      .eq("id", p.id);
    if (error) throw error;
    revalidatePath("/plataforma");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
