import { DateTime } from "luxon";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { BookingForm } from "./booking-form";

export default async function NewBookingPage() {
  const ctx = await getDashboardContext();
  const supabase = await supabaseServer();
  const [{ data: services }, { data: vets }] = await Promise.all([
    supabase.from("services").select("id, name, category, duration_minutes, preparation").eq("clinic_id", ctx.clinicId).eq("active", true).neq("category", "hospitalization").order("name"),
    supabase.from("veterinarians").select("id, name").eq("clinic_id", ctx.clinicId).eq("active", true).order("name"),
  ]);
  return (
    <div className="max-w-3xl">
      <h1 className="mb-6 text-3xl font-bold">Novo agendamento</h1>
      <BookingForm
        services={services ?? []}
        vets={ctx.role === "veterinarian" ? (vets ?? []).filter((v) => v.id === ctx.vetId) : (vets ?? [])}
        today={DateTime.now().setZone(ctx.timezone).toISODate()!}
      />
    </div>
  );
}
