import { DateTime } from "luxon";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { HospitalizationActions, NewHospitalization } from "./hospitalization-forms";

const STATUS: Record<string, string> = { scheduled: "Agendada", active: "Internado", discharged: "Alta", cancelled: "Cancelada" };

export default async function HospitalizationsPage() {
  const ctx = await getDashboardContext();
  const supabase = await supabaseServer();
  const since = DateTime.now().minus({ days: 7 }).toISO();
  const [{ data: beds }, { data: stays }, { data: vets }] = await Promise.all([
    supabase.from("resources").select("id, name").eq("clinic_id", ctx.clinicId).eq("type", "hospital_bed").eq("active", true).order("name"),
    supabase
      .from("hospitalizations")
      .select("id, bed_id, status, admitted_at, expected_discharge_at, discharged_at, reason, pets(name), tutors(name), veterinarians(name)")
      .eq("clinic_id", ctx.clinicId)
      .or(`status.in.(scheduled,active),discharged_at.gte.${since}`)
      .order("admitted_at"),
    supabase.from("veterinarians").select("id, name").eq("clinic_id", ctx.clinicId).eq("active", true).order("name"),
  ]);
  const fmt = (iso: string | null) => (iso ? DateTime.fromISO(iso, { zone: ctx.timezone }).toFormat("dd/MM HH:mm") : "");
  const now = new Date().toISOString();
  const occupied = new Set((stays ?? []).filter((s) => s.status === "active").map((s) => s.bed_id));

  return (
    <div className="max-w-5xl space-y-8">
      <div>
        <h1 className="mb-2 text-3xl font-bold">Internações</h1>
        <p className="max-w-prose text-ink-soft">
          Reservas de leito por período. Só a equipe registra internações; o assistente não agenda internação.
        </p>
      </div>

      <section aria-labelledby="beds">
        <h2 id="beds" className="mb-3 text-xl font-bold">Leitos agora</h2>
        <ul className="flex flex-wrap gap-2">
          {(beds ?? []).map((b) => (
            <li key={b.id} className={`rounded-lg border px-3 py-2 ${occupied.has(b.id) ? "border-alert bg-alert/10" : "border-ok bg-ok/10"}`}>
              <strong>{b.name}</strong> {occupied.has(b.id) ? "ocupado" : "livre"}
            </li>
          ))}
          {(beds ?? []).length === 0 && <li className="text-ink-soft">Nenhum leito cadastrado.</li>}
        </ul>
      </section>

      <section aria-labelledby="list">
        <h2 id="list" className="mb-3 text-xl font-bold">Internações em andamento e previstas</h2>
        <table className="panel w-full text-sm">
          <thead className="bg-paper text-left">
            <tr><th className="p-2">Pet</th><th className="p-2">Leito</th><th className="p-2">Período</th><th className="p-2">Status</th><th className="p-2"></th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {(stays ?? []).map((s) => {
              const pet = s.pets as unknown as { name: string };
              const tutor = s.tutors as unknown as { name: string };
              const overdue = s.status === "active" && s.expected_discharge_at < now;
              return (
                <tr key={s.id}>
                  <td className="p-2"><strong>{pet?.name}</strong><span className="block text-ink-soft">{tutor?.name}</span></td>
                  <td className="p-2">{(beds ?? []).find((b) => b.id === s.bed_id)?.name}</td>
                  <td className="p-2 tabular-nums">
                    {fmt(s.admitted_at)} até {fmt(s.discharged_at ?? s.expected_discharge_at)}
                    {overdue && <span className="block font-semibold text-alert">Alta prevista vencida</span>}
                  </td>
                  <td className="p-2">{STATUS[s.status]}</td>
                  <td className="p-2"><HospitalizationActions id={s.id} status={s.status} /></td>
                </tr>
              );
            })}
            {(stays ?? []).length === 0 && <tr><td colSpan={5} className="p-3 text-ink-soft">Nenhuma internação.</td></tr>}
          </tbody>
        </table>
      </section>

      <NewHospitalization beds={beds ?? []} vets={vets ?? []} />
    </div>
  );
}
