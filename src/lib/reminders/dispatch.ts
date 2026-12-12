import type { SupabaseClient } from "@supabase/supabase-js";
import { appointmentConfirmation, appointmentReminder, emailHtml, type RenderedMessage, vaccineBoosterReminder } from "@/lib/notify/messages";
import { SendError } from "@/lib/notify/errors";
import type { WhatsAppSender } from "@/lib/notify/senders";
import { unsubscribeUrl } from "@/lib/notify/unsubscribe";
import { decryptSecret } from "@/lib/util/crypto";

/* eslint-disable @typescript-eslint/no-explicit-any */

export const MAX_ATTEMPTS = 3;
/** A claimed reminder belongs to one run. Longer than the job can run, so it only expires after a crash. */
const LEASE_MS = 15 * 60 * 1000;

export interface Senders {
  email(p: { to: string; subject: string; text: string; html: string; unsubscribeUrl: string }): Promise<void>;
  sms(p: { to: string; body: string }): Promise<void>;
  whatsappTemplate(sender: WhatsAppSender, to: string, template: { name: string; language: string }, params: string[]): Promise<void>;
}

export interface ReminderRow {
  id: string;
  clinic_id: string;
  kind: "appointment" | "appointment_confirmation" | "vaccine_booster";
  channel: "email" | "sms" | "whatsapp";
  send_at: string;
  attempts: number;
  tutors: { id: string; name: string; email: string | null; phone_e164: string; reminders_opt_out: boolean; whatsapp_opt_in: boolean } | null;
  appointments: {
    starts_at: string;
    status: string;
    pets: { name: string } | null;
    services: { name: string; preparation: string | null } | null;
    veterinarians: { name: string } | null;
  } | null;
  vaccinations: { vaccine_name: string; booster_due_on: string | null; pets: { name: string } | null } | null;
  clinics: { name: string; slug: string; phone_e164: string | null; address: string | null; timezone: string; active: boolean } | null;
}

export interface ChannelConfig {
  emailEnabled: boolean;
  smsEnabled: boolean;
  whatsapp: { sender: WhatsAppSender; templates: Record<string, { name: string; language: string }> } | null;
}

/** Why a due reminder should not be sent anymore, or null to send it. */
export function skipReason(r: ReminderRow, cfg: ChannelConfig, now: Date): string | null {
  const t = r.tutors;
  if (!t || !r.clinics) return "tutor ou clínica não encontrado";
  if (!r.clinics.active) return "clínica suspensa";
  if (t.reminders_opt_out) return "tutor pediu para não receber lembretes";
  if (r.kind !== "vaccine_booster") {
    const a = r.appointments;
    if (!a || !["pending", "confirmed"].includes(a.status)) return "agendamento não está ativo";
    if (new Date(a.starts_at) <= now) return "horário do agendamento já passou";
  } else {
    const v = r.vaccinations;
    if (!v?.booster_due_on) return "reforço sem data";
  }
  // Very late reminders (job down for hours) are dropped instead of sent out of context.
  if (now.getTime() - new Date(r.send_at).getTime() > 6 * 60 * 60 * 1000) return "lembrete atrasado demais";
  if (r.channel === "email" && (!cfg.emailEnabled || !t.email)) return "e-mail desativado ou sem endereço";
  if (r.channel === "sms" && !cfg.smsEnabled) return "SMS desativado";
  if (r.channel === "whatsapp" && (!cfg.whatsapp || !t.whatsapp_opt_in)) return "WhatsApp desativado ou sem autorização do tutor";
  return null;
}

export function renderReminder(r: ReminderRow, now: Date): RenderedMessage {
  const c = r.clinics!;
  const t = r.tutors!;
  if (r.kind !== "vaccine_booster") {
    const a = r.appointments!;
    const render = r.kind === "appointment" ? appointmentReminder : appointmentConfirmation;
    return render({
      clinicName: c.name,
      clinicPhone: c.phone_e164,
      clinicAddress: c.address,
      tutorName: t.name,
      petName: a.pets?.name ?? "seu pet",
      serviceName: a.services?.name ?? "atendimento",
      preparation: a.services?.preparation ?? null,
      vetName: a.veterinarians?.name ?? "a equipe",
      startsAt: new Date(a.starts_at),
      timezone: c.timezone,
      now,
    });
  }
  const v = r.vaccinations!;
  return vaccineBoosterReminder({
    clinicName: c.name,
    clinicPhone: c.phone_e164,
    tutorName: t.name,
    petName: v.pets?.name ?? "seu pet",
    vaccineName: v.vaccine_name,
    dueOn: v.booster_due_on!,
    bookingUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/c/${c.slug}`,
  });
}

async function loadChannelConfig(db: SupabaseClient, clinicId: string): Promise<ChannelConfig> {
  const { data } = await db
    .from("clinic_integrations")
    .select("email_enabled, sms_enabled, whatsapp_enabled, whatsapp_phone_number_id, whatsapp_access_token_enc, whatsapp_templates")
    .eq("clinic_id", clinicId)
    .maybeSingle();
  return {
    emailEnabled: data?.email_enabled ?? true,
    smsEnabled: data?.sms_enabled ?? false,
    whatsapp:
      data?.whatsapp_enabled && data.whatsapp_phone_number_id && data.whatsapp_access_token_enc
        ? {
            sender: { phoneNumberId: data.whatsapp_phone_number_id, accessToken: decryptSecret(data.whatsapp_access_token_enc) },
            templates: data.whatsapp_templates ?? {},
          }
        : null,
  };
}

export interface DispatchReport {
  sent: number;
  skipped: number;
  failed: number;
  retrying: number;
}

const SELECT = `id, clinic_id, kind, channel, send_at, attempts,
  tutors(id, name, email, phone_e164, reminders_opt_out, whatsapp_opt_in),
  appointments(starts_at, status, pets(name), services(name, preparation), veterinarians(name)),
  vaccinations(vaccine_name, booster_due_on, pets(name)),
  clinics(name, slug, phone_e164, address, timezone, active)`;

/** Sends due reminders. Each one is claimed first, so overlapping runs do not send twice. */
export async function dispatchDueReminders(db: SupabaseClient, senders: Senders, now = new Date(), limit = 100): Promise<DispatchReport> {
  const report: DispatchReport = { sent: 0, skipped: 0, failed: 0, retrying: 0 };
  const { data, error } = await db
    .from("reminders")
    .select(SELECT)
    .eq("status", "pending")
    .lte("send_at", now.toISOString())
    .or(`claimed_at.is.null,claimed_at.lt.${new Date(now.getTime() - LEASE_MS).toISOString()}`)
    .order("send_at")
    .limit(limit);
  if (error) throw error;

  const configs = new Map<string, ChannelConfig>();
  for (const row of (data ?? []) as unknown as ReminderRow[]) {
    const { data: claimed } = await db
      .from("reminders")
      .update({ attempts: row.attempts + 1, claimed_at: new Date().toISOString() })
      .eq("id", row.id)
      .eq("status", "pending")
      .eq("attempts", row.attempts)
      .select("id");
    if (!claimed?.length) continue;

    if (!configs.has(row.clinic_id)) configs.set(row.clinic_id, await loadChannelConfig(db, row.clinic_id));
    const cfg = configs.get(row.clinic_id)!;

    const reason = skipReason(row, cfg, now);
    if (reason) {
      await db.from("reminders").update({ status: "skipped", last_error: reason }).eq("id", row.id);
      report.skipped++;
      continue;
    }

    try {
      const msg = renderReminder(row, now);
      const tutor = row.tutors!;
      if (row.channel === "email") {
        const unsub = unsubscribeUrl(row.clinic_id, tutor.id);
        await senders.email({ to: tutor.email!, subject: msg.subject, text: msg.text, html: emailHtml(msg, row.clinics!.name, unsub), unsubscribeUrl: unsub });
      } else if (row.channel === "sms") {
        await senders.sms({ to: tutor.phone_e164, body: msg.sms });
      } else {
        const key = { appointment: "reminder", appointment_confirmation: "confirmation", vaccine_booster: "vaccine_booster" }[row.kind];
        const template = cfg.whatsapp!.templates[key];
        if (!template) throw new SendError(`Modelo de WhatsApp "${key}" não configurado`, false);
        await senders.whatsappTemplate(cfg.whatsapp!.sender, tutor.phone_e164, template, msg.templateParams);
      }
      await db.from("reminders").update({ status: "sent", sent_at: new Date().toISOString(), last_error: null }).eq("id", row.id);
      report.sent++;
    } catch (e) {
      const retryable = !(e instanceof SendError) || e.retryable;
      const finalFailure = !retryable || row.attempts + 1 >= MAX_ATTEMPTS;
      await db
        .from("reminders")
        .update({ status: finalFailure ? "failed" : "pending", last_error: (e instanceof Error ? e.message : String(e)).slice(0, 500), claimed_at: null })
        .eq("id", row.id)
        .eq("status", "pending"); // keep a cancellation that happened while sending
      if (finalFailure) report.failed++;
      else report.retrying++;
    }
  }
  return report;
}
