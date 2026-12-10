import { requireRole } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { ClinicSettingsForm, WhatsAppForm } from "./integration-forms";

export default async function IntegrationsPage() {
  const ctx = await requireRole(["clinic_admin"]);
  const supabase = await supabaseServer();
  const [{ data: clinic }, { data: status }, { data: calendars }, { data: vets }] = await Promise.all([
    supabase.from("clinics").select("*").eq("id", ctx.clinicId).single(),
    supabase.rpc("get_integration_status", { p_clinic_id: ctx.clinicId }).maybeSingle(),
    supabase.rpc("get_calendar_connections", { p_clinic_id: ctx.clinicId }),
    supabase.from("veterinarians").select("id, name").eq("clinic_id", ctx.clinicId).eq("active", true).order("name"),
  ]);
  const s = (status ?? {}) as { whatsapp_enabled?: boolean; whatsapp_display_number?: string; whatsapp_connected?: boolean; email_enabled?: boolean; sms_enabled?: boolean };
  const cal = (calendars ?? []) as Array<{ vet_id: string; google_email: string | null; status: string; last_error: string | null; last_synced_at: string | null }>;

  return (
    <div className="max-w-3xl space-y-10">
      <h1 className="text-3xl font-bold">Clínica e integrações</h1>

      <section aria-labelledby="clinic">
        <h2 id="clinic" className="mb-3 text-2xl font-bold">Dados da clínica e regras de agendamento</h2>
        {clinic && (
          <ClinicSettingsForm
            initial={{
              phone: clinic.phone_e164 ?? "",
              email: clinic.email ?? "",
              address: clinic.address ?? "",
              about: clinic.about ?? "",
              timezone: clinic.timezone,
              slotStepMinutes: clinic.slot_step_minutes,
              minBookingLeadMinutes: clinic.min_booking_lead_minutes,
              minCancelNoticeMinutes: clinic.min_cancel_notice_minutes,
              reminderOffsetsHours: (clinic.reminder_offsets_minutes as number[]).map((m) => String(m / 60).replace(".", ",")).join(", "),
              autoConfirm: clinic.auto_confirm_assistant_bookings,
            }}
          />
        )}
      </section>

      <section aria-labelledby="channels">
        <h2 id="channels" className="mb-3 text-2xl font-bold">WhatsApp, e-mail e SMS</h2>
        <WhatsAppForm
          initial={{
            enabled: s.whatsapp_enabled ?? false,
            connected: s.whatsapp_connected ?? false,
            displayNumber: s.whatsapp_display_number ?? "",
            emailEnabled: s.email_enabled ?? true,
            smsEnabled: s.sms_enabled ?? false,
          }}
          webhookUrl={`${process.env.NEXT_PUBLIC_APP_URL ?? ""}/api/webhooks/whatsapp`}
        />
      </section>

      <section aria-labelledby="gcal">
        <h2 id="gcal" className="mb-3 text-2xl font-bold">Google Agenda</h2>
        <p className="mb-3 max-w-prose text-ink-soft">
          Cada veterinário conecta a própria agenda. Consultas confirmadas viram eventos no Google, e compromissos do
          Google bloqueiam esses horários no agendamento.
        </p>
        <ul className="panel divide-y divide-line">
          {(vets ?? []).map((v) => {
            const c = cal.find((x) => x.vet_id === v.id);
            return (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <span>
                  <strong>{v.name}</strong>
                  <span className="block text-sm text-ink-soft">
                    {!c && "Não conectado"}
                    {c?.status === "active" && `Conectado a ${c.google_email ?? "Google"}`}
                    {c?.status === "revoked" && "Acesso revogado no Google. Conecte de novo."}
                    {c?.status === "error" && `Erro na sincronização: ${c.last_error ?? "desconhecido"}`}
                  </span>
                </span>
                <a className="btn-quiet no-underline" href={`/api/integrations/google/start?vet=${v.id}`}>
                  {c?.status === "active" ? "Reconectar" : "Conectar Google Agenda"}
                </a>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
