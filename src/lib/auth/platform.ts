import "server-only";
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";

/** Signed-in platform super admin, or a redirect. Returns the user's client, so RLS applies to what follows. */
export async function requirePlatformAdmin() {
  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/painel/entrar");
  const { data, error } = await supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (error) throw error;
  if (!data) redirect("/painel");
  return { supabase };
}
