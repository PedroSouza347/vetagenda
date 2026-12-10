import { DateTime } from "luxon";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { type CalendarConnection, GoogleConnectionRow, GoogleResultBanner } from "../integracoes/google-connection";
import { ExceptionsEditor, WeeklyHoursEditor } from "./hours-editor";

export default async function HoursPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const { google } = await searchParams;
  const ctx = await getDashboardContext();
  const supabase = await supabaseServer();
  const [{ data: vets }, { data: rules }, { data: exceptions }] = await Promise.all([
    supabase.from("veterinarians").select("id, name, color").eq("clinic_id", ctx.clinicId).eq("active", true).order("name"),
    supabase.from("availability_rules").select("vet_id, weekday, start_time, end_time").eq("clinic_id", ctx.clinicId).order("weekday").order("start_time"),
    supabase
      .from("availability_exceptions")
      .select("id, vet_id, kind, starts_at, ends_at, reason")
      .eq("clinic_id", ctx.clinicId)
      .gte("ends_at", new Date().toISOString())
      .order("starts_at"),
  ]);
  const fmt = (iso: string) => DateTime.fromISO(iso, { zone: ctx.timezone }).toFormat("dd/MM/yyyy HH:mm");
  const admin = ctx.role === "clinic_admin";
  const ownVet = (vets ?? []).find((v) => v.id === ctx.vetId);
  const { data: calendars } = ownVet && !admin ? await supabase.rpc("get_calendar_connections", { p_clinic_id: ctx.clinicId }) : { data: null };

  return (
    <div className="max-w-4xl space-y-10">
      <section>
        <h1 className="mb-2 text-3xl font-bold">Horários</h1>
        <p className="mb-4 max-w-prose text-ink-soft">
          O expediente semanal de cada veterinário define os horários oferecidos pelo assistente. Use exceções para
          feriados, folgas e horários extras.
        </p>
        {admin ? (
          <div className="space-y-4">
            {(vets ?? []).map((v) => (
              <WeeklyHoursEditor
                key={v.id}
                vet={v}
                rules={(rules ?? [])
                  .filter((r) => r.vet_id === v.id)
                  .map((r) => ({ weekday: r.weekday, start: String(r.start_time).slice(0, 5), end: String(r.end_time).slice(0, 5) }))}
              />
            ))}
          </div>
        ) : (
          <p className="panel p-4">Só o administrador da clínica altera o expediente semanal. Você pode registrar suas folgas abaixo.</p>
        )}
      </section>

      {ownVet && !admin && (
        <section>
          <h2 className="mb-3 text-2xl font-bold">Minha Google Agenda</h2>
          <p className="mb-3 max-w-prose text-ink-soft">
            Seus agendamentos aparecem na sua Google Agenda, e seus compromissos pessoais bloqueiam esses horários aqui.
          </p>
          <GoogleResultBanner code={google} />
          <ul className="panel">
            <GoogleConnectionRow
              vet={ownVet}
              connection={((calendars ?? []) as CalendarConnection[]).find((c) => c.vet_id === ownVet.id)}
              timezone={ctx.timezone}
            />
          </ul>
        </section>
      )}

      <section>
        <h2 className="mb-3 text-2xl font-bold">Feriados, folgas e horários extras</h2>
        <ExceptionsEditor
          vets={(vets ?? []).filter((v) => admin || v.id === ctx.vetId)}
          allowClinicWide={admin}
          items={(exceptions ?? []).map((e) => ({
            id: e.id,
            who: e.vet_id ? ((vets ?? []).find((v) => v.id === e.vet_id)?.name ?? "") : "Clínica inteira",
            kind: e.kind,
            period: `${fmt(e.starts_at)} até ${fmt(e.ends_at)}`,
            reason: e.reason,
            canDelete: admin || e.vet_id === ctx.vetId,
          }))}
        />
      </section>
    </div>
  );
}
