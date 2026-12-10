import { requireRole } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { ServicesEditor } from "./services-editor";

export default async function ServicesPage() {
  const ctx = await requireRole(["clinic_admin"]);
  const supabase = await supabaseServer();
  const [{ data: services }, { data: vets }, { data: links }] = await Promise.all([
    supabase.from("services").select("*").eq("clinic_id", ctx.clinicId).order("category").order("name"),
    supabase.from("veterinarians").select("id, name").eq("clinic_id", ctx.clinicId).eq("active", true).order("name"),
    supabase.from("vet_services").select("vet_id, service_id").eq("clinic_id", ctx.clinicId),
  ]);
  return (
    <div className="max-w-5xl">
      <h1 className="mb-2 text-3xl font-bold">Serviços</h1>
      <p className="mb-6 max-w-prose text-ink-soft">
        Duração e intervalos definem quanto tempo a agenda fica ocupada. A sala indica o recurso que o serviço usa; a
        quantidade de salas e leitos limita quantos atendimentos acontecem ao mesmo tempo.
      </p>
      <ServicesEditor
        services={(services ?? []).map((s) => ({ ...s, vetIds: (links ?? []).filter((l) => l.service_id === s.id).map((l) => l.vet_id) }))}
        vets={vets ?? []}
      />
    </div>
  );
}
