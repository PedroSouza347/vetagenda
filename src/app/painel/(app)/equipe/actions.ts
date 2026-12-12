"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AccountError, type NewLogin, provisionLogin, resetMemberPassword } from "@/lib/auth/accounts";
import { requireRole } from "@/lib/auth/dashboard";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";

/**
 * Team and rooms (clinic admin). Vets and rooms are written with the user's
 * client, so RLS applies. Logins need the service role and are always scoped to
 * the clinic of the signed-in admin.
 */

export type TeamResult = { ok: true; login?: { email: string; password: string } } | { ok: false; error: string };

function fail(e: unknown): TeamResult {
  if (e instanceof AccountError) return { ok: false, error: e.message };
  if (e instanceof z.ZodError) return { ok: false, error: "Confira os campos do formulário." };
  if (e instanceof Error && /permiss/i.test(e.message)) return { ok: false, error: "Você não tem permissão para esta ação." };
  if ((e as { code?: string })?.code === "23505") return { ok: false, error: "Já existe um cadastro com esse nome." };
  console.error("[equipe]", e);
  return { ok: false, error: "Algo deu errado. Tente de novo." };
}

const VetForm = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2).max(120),
  crmv: z.string().trim().max(40),
  email: z.union([z.literal(""), z.email()]),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  active: z.boolean(),
});

export async function saveVetAction(input: z.input<typeof VetForm>): Promise<TeamResult> {
  const ctx = await requireRole(["clinic_admin"]);
  try {
    const p = VetForm.parse(input);
    const supabase = await supabaseServer();
    if (p.id && !p.active) {
      const { count, error } = await supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("clinic_id", ctx.clinicId)
        .eq("vet_id", p.id)
        .in("status", ["pending", "confirmed"])
        .gte("ends_at", new Date().toISOString());
      if (error) throw error;
      // Inactive vets leave the agenda, which would hide these appointments.
      if (count) throw new AccountError(`Há ${count} agendamento(s) futuro(s) com esse veterinário. Remarque ou cancele antes de desativar.`);
    }
    const values = { name: p.name, crmv: p.crmv || null, email: p.email || null, color: p.color, active: p.active };
    const { error } = p.id
      ? await supabase.from("veterinarians").update(values).eq("clinic_id", ctx.clinicId).eq("id", p.id)
      : await supabase.from("veterinarians").insert({ ...values, clinic_id: ctx.clinicId });
    if (error) throw error;
    revalidatePath("/painel", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const RoomForm = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(80),
  type: z.enum(["consult_room", "surgery_room", "imaging_room", "hospital_bed"]),
  active: z.boolean(),
});

export async function saveRoomAction(input: z.input<typeof RoomForm>): Promise<TeamResult> {
  const ctx = await requireRole(["clinic_admin"]);
  try {
    const p = RoomForm.parse(input);
    const supabase = await supabaseServer();
    if (p.id && !p.active) {
      const [appts, stays] = await Promise.all([
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("clinic_id", ctx.clinicId)
          .eq("resource_id", p.id)
          .in("status", ["pending", "confirmed"])
          .gte("ends_at", new Date().toISOString()),
        supabase
          .from("hospitalizations")
          .select("id", { count: "exact", head: true })
          .eq("clinic_id", ctx.clinicId)
          .eq("bed_id", p.id)
          .in("status", ["scheduled", "active"]),
      ]);
      if (appts.error) throw appts.error;
      if (stays.error) throw stays.error;
      const used = (appts.count ?? 0) + (stays.count ?? 0);
      if (used) throw new AccountError(`Há ${used} atendimento(s) ou internação(ões) usando esse espaço. Remarque antes de desativar.`);
    }
    // The type is fixed after creation: existing bookings depend on it.
    const { error } = p.id
      ? await supabase.from("resources").update({ name: p.name, active: p.active }).eq("clinic_id", ctx.clinicId).eq("id", p.id)
      : await supabase.from("resources").insert({ name: p.name, type: p.type, active: p.active, clinic_id: ctx.clinicId });
    if (error) throw error;
    revalidatePath("/painel/equipe");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const AccessForm = z.discriminatedUnion("role", [
  z.object({ role: z.enum(["staff", "clinic_admin"]), email: z.email() }),
  z.object({ role: z.literal("veterinarian"), email: z.email(), vetId: z.uuid() }),
]);

export async function grantAccessAction(input: z.input<typeof AccessForm>): Promise<TeamResult> {
  const ctx = await requireRole(["clinic_admin"]);
  const db = supabaseAdmin();
  let login: NewLogin | null = null;
  try {
    const p = AccessForm.parse(input);
    if (p.role === "veterinarian") {
      const { data: vet, error } = await db.from("veterinarians").select("user_id").eq("clinic_id", ctx.clinicId).eq("id", p.vetId).maybeSingle();
      if (error) throw error;
      if (!vet) throw new AccountError("Veterinário não encontrado.");
      if (vet.user_id) throw new AccountError("Esse veterinário já tem acesso.");
    }
    login = await provisionLogin(db, p.email);
    const { error } = await db.from("clinic_members").insert({ clinic_id: ctx.clinicId, user_id: login.userId, role: p.role });
    if (error) throw error;
    if (p.role === "veterinarian") {
      const { data: linked, error: linkError } = await db
        .from("veterinarians")
        .update({ user_id: login.userId, email: login.email })
        .eq("clinic_id", ctx.clinicId)
        .eq("id", p.vetId)
        .is("user_id", null)
        .select("id");
      if (linkError) throw linkError;
      if (!linked.length) throw new AccountError("Esse veterinário já tem acesso.");
    }
    revalidatePath("/painel/equipe");
    return { ok: true, login: { email: login.email, password: login.password } };
  } catch (e) {
    // Leave no half-created access behind.
    if (login) {
      await db.from("clinic_members").delete().eq("clinic_id", ctx.clinicId).eq("user_id", login.userId);
      if (login.created) await db.auth.admin.deleteUser(login.userId);
    }
    return fail(e);
  }
}

export async function resetPasswordAction(userId: string): Promise<TeamResult> {
  const ctx = await requireRole(["clinic_admin"]);
  try {
    return { ok: true, login: await resetMemberPassword(supabaseAdmin(), ctx.clinicId, z.uuid().parse(userId)) };
  } catch (e) {
    return fail(e);
  }
}

export async function revokeAccessAction(userId: string): Promise<TeamResult> {
  const ctx = await requireRole(["clinic_admin"]);
  try {
    z.uuid().parse(userId);
    // Also guarantees the clinic always keeps one admin.
    if (userId === ctx.userId) throw new AccountError("Você não pode remover o próprio acesso.");
    const db = supabaseAdmin();
    const { error: vetError } = await db.from("veterinarians").update({ user_id: null }).eq("clinic_id", ctx.clinicId).eq("user_id", userId);
    if (vetError) throw vetError;
    const { error } = await db.from("clinic_members").delete().eq("clinic_id", ctx.clinicId).eq("user_id", userId);
    if (error) throw error;
    revalidatePath("/painel/equipe");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
