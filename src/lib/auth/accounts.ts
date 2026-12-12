import "server-only";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Login management with the service role. Callers check the user's role first. */

/** An error whose message can be shown to the user. */
export class AccountError extends Error {}

export interface NewLogin {
  userId: string;
  email: string;
  /** Temporary; shown once and never stored in clear. */
  password: string;
  /** False when an existing account without any access was reused. */
  created: boolean;
}

const temporaryPassword = () => randomBytes(9).toString("base64url");

async function findAccount(db: SupabaseClient, email: string) {
  const { data, error } = await db.rpc("account_by_email", { p_email: email }).maybeSingle();
  if (error) throw error;
  return data as { user_id: string; memberships: number; platform_admin: boolean } | null;
}

async function setPassword(db: SupabaseClient, userId: string): Promise<string> {
  const password = temporaryPassword();
  const { error } = await db.auth.admin.updateUserById(userId, { password });
  if (error) throw error;
  return password;
}

/**
 * Creates a login with a temporary password. An account left without access
 * (a former team member) is reused; one in use elsewhere is never touched.
 */
export async function provisionLogin(db: SupabaseClient, rawEmail: string): Promise<NewLogin> {
  const email = rawEmail.trim().toLowerCase();
  const existing = await findAccount(db, email);
  if (existing) {
    if (existing.memberships > 0 || existing.platform_admin) {
      throw new AccountError("Esse e-mail já tem acesso ao sistema. Use outro e-mail.");
    }
    return { userId: existing.user_id, email, password: await setPassword(db, existing.user_id), created: false };
  }
  const password = temporaryPassword();
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  return { userId: data.user.id, email, password, created: true };
}

/** Resets the password of a member who belongs only to this clinic. */
export async function resetMemberPassword(
  db: SupabaseClient,
  clinicId: string,
  userId: string,
): Promise<{ email: string; password: string }> {
  const { data: member, error } = await db
    .from("clinic_members")
    .select("user_id")
    .eq("clinic_id", clinicId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!member) throw new AccountError("Pessoa não encontrada na equipe.");
  const { data, error: userError } = await db.auth.admin.getUserById(userId);
  if (userError) throw userError;
  const email = data.user.email ?? "";
  const account = await findAccount(db, email);
  if (!account || account.memberships > 1 || account.platform_admin) {
    throw new AccountError("Essa pessoa também tem acesso fora desta clínica. A senha só pode ser trocada por ela, em Minha conta.");
  }
  return { email, password: await setPassword(db, userId) };
}
