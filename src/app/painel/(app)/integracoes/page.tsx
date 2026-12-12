import { requireRole } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { type CalendarConnection, GoogleConnectionRow, GoogleResultBanner } from "./google-connection";
import { ClinicSettingsForm, WhatsAppForm } from "./integration-forms";

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const { google } = await searchParams;
  const ctx = await requireRole(["clinic_admin"]);
  const supabase = await supabaseServer();
  const [{ data: clinic }, { data: status }, { data: calendars }, { data: vets }] = await Promise.all([
    supabase.from("clinics").select("*").eq("id", ctx.clinicId).single(),
    supabase.rpc("get_integration_status", { p_clinic_id: ctx.clinicId }).maybeSingle(),
    supabase.rpc("get_calendar_connections", { p_clinic_id: ctx.clinicId }),
    supabase.from("veterinarians").select("id, name").eq("clinic_id", ctx.clinicId).eq("active", true).order("name"),
  ]);
  const s = (status ?? {}) as { whatsapp_enabled?: boolean; whatsapp_display_number?: string; whatsapp_connected?: boolean; email_enabled?: boolean; sms_enabled?: boolean };
  const cal = (calendars ?? []) as CalendarConnection[];
  const { data: templates } = await supabase.rpc("get_whatsapp_templates", { p_clinic_id: ctx.clinicId });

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
              reminderOffsetsHours: (clinic.reminder_offsets_minutes as number[]).map((m) => String(m / 60)).join(", "),
              autoConfirm: clinic.auto_confirm_assistant_bookings,
              notifyOnConfirmation: clinic.notify_on_confirmation,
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
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold">Modelos de mensagem do WhatsApp</summary>
          <p className="mt-2 max-w-prose text-ink-soft">
            Confirmações e lembretes pelo WhatsApp usam modelos aprovados pela Meta, com estes nomes e variáveis na ordem indicada.
            Mensagens de texto livre só são enviadas como resposta, dentro de 24 horas da última mensagem do tutor.
          </p>
          <ul className="mt-2 list-disc pl-5">
            <li>
              <code>{(templates as Record<string, { name: string }> | null)?.confirmation?.name ?? "confirmacao_agendamento"}</code>: tutor,
              pet, serviço, dia, horário, clínica
            </li>
            <li>
              <code>{(templates as Record<string, { name: string }> | null)?.reminder?.name ?? "lembrete_agendamento"}</code>: tutor, pet,
              serviço, dia, horário, clínica
            </li>
            <li>
              <code>{(templates as Record<string, { name: string }> | null)?.vaccine_booster?.name ?? "lembrete_reforco_vacina"}</code>:
              tutor, pet, vacina, data do reforço, clínica
            </li>
          </ul>
        </details>
      </section>

      <section aria-labelledby="gcal">
        <h2 id="gcal" className="mb-3 text-2xl font-bold">Google Agenda</h2>
        <p className="mb-3 max-w-prose text-ink-soft">
          Cada veterinário conecta a própria agenda. Os agendamentos viram eventos no Google, e compromissos do
          Google bloqueiam esses horários no agendamento.
        </p>
        <GoogleResultBanner code={google} />
        <ul className="panel divide-y divide-line">
          {(vets ?? []).map((v) => (
            <GoogleConnectionRow key={v.id} vet={v} connection={cal.find((c) => c.vet_id === v.id)} timezone={ctx.timezone} />
          ))}
        </ul>
      </section>
    </div>
  );
}
