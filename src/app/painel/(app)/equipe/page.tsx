import { requireRole } from "@/lib/auth/dashboard";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";
import { TeamEditor } from "./team-editor";

export default async function TeamPage() {
  const ctx = await requireRole(["clinic_admin"]);
  const supabase = await supabaseServer();
  const [vets, rooms, members] = await Promise.all([
    supabase.from("veterinarians").select("id, name, crmv, email, color, active, user_id").eq("clinic_id", ctx.clinicId).order("name"),
    supabase.from("resources").select("id, name, type, active").eq("clinic_id", ctx.clinicId).order("type").order("name"),
    supabase.from("clinic_members").select("user_id, role").eq("clinic_id", ctx.clinicId).order("created_at"),
  ]);
  const error = vets.error ?? rooms.error ?? members.error;
  if (error) throw error;

  // Emails live in auth.users; only members of this clinic are looked up.
  const db = supabaseAdmin();
  const people = await Promise.all(
    (members.data ?? []).map(async (m) => {
      const { data } = await db.auth.admin.getUserById(m.user_id);
      return { userId: m.user_id as string, role: m.role as string, email: data.user?.email ?? "sem e-mail", self: m.user_id === ctx.userId };
    }),
  );

  return (
    <div className="max-w-4xl">
      <h1 className="mb-6 text-3xl font-bold">Equipe e salas</h1>
      <TeamEditor vets={vets.data ?? []} rooms={rooms.data ?? []} people={people} />
    </div>
  );
}
