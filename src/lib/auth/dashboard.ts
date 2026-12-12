import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { supabaseServer } from "@/lib/supabase/server";

export type Role = "clinic_admin" | "veterinarian" | "staff";

export interface DashboardContext {
  userId: string;
  email: string | null;
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  timezone: string;
  role: Role;
  /** Vet row linked to this user, if any. */
  vetId: string | null;
}

/**
 * Resolves the signed-in user's clinic from clinic_members (RLS-protected).
 * A user belonging to several clinics gets the first one; a clinic switcher can
 * set a cookie later.
 */
export const getDashboardContext = cache(async (): Promise<DashboardContext> => {
  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/painel/entrar");

  const { data: member } = await supabase
    .from("clinic_members")
    .select("clinic_id, role, clinics(name, slug, timezone, active)")
    .eq("user_id", user.id)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (!member) {
    const { data: platformAdmin } = await supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle();
    redirect(platformAdmin ? "/plataforma" : "/painel/entrar?erro=sem-clinica");
  }

  const clinic = member.clinics as unknown as { name: string; slug: string; timezone: string; active: boolean };
  if (!clinic.active) redirect("/painel/entrar?erro=clinica-suspensa");
  const { data: vet } = await supabase
    .from("veterinarians")
    .select("id")
    .eq("clinic_id", member.clinic_id)
    .eq("user_id", user.id)
    .maybeSingle();

  return {
    userId: user.id,
    email: user.email ?? null,
    clinicId: member.clinic_id,
    clinicName: clinic.name,
    clinicSlug: clinic.slug,
    timezone: clinic.timezone,
    role: member.role as Role,
    vetId: vet?.id ?? null,
  };
});

export async function requireRole(roles: Role[]): Promise<DashboardContext> {
  const ctx = await getDashboardContext();
  if (!roles.includes(ctx.role)) throw new Error("Você não tem permissão para esta ação.");
  return ctx;
}
