import { DateTime } from "luxon";

/** Texts for reminders. Pure functions: every channel gets the same facts. */

export interface AppointmentReminderInput {
  clinicName: string;
  clinicPhone: string | null;
  clinicAddress: string | null;
  tutorName: string;
  petName: string;
  serviceName: string;
  preparation: string | null;
  vetName: string;
  startsAt: Date;
  timezone: string;
  now: Date;
}

export interface VaccineBoosterInput {
  clinicName: string;
  clinicPhone: string | null;
  tutorName: string;
  petName: string;
  vaccineName: string;
  dueOn: string; // yyyy-mm-dd
  bookingUrl: string;
}

export interface RenderedMessage {
  subject: string;
  text: string;
  /** Short version for SMS (one or two segments). */
  sms: string;
  /** Ordered body parameters for the WhatsApp template. */
  templateParams: string[];
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

function whenLabel(startsAt: Date, timezone: string, now: Date): { day: string; time: string; relative: string } {
  const s = DateTime.fromJSDate(startsAt, { zone: timezone }).setLocale("pt-BR");
  const today = DateTime.fromJSDate(now, { zone: timezone }).startOf("day");
  const diffDays = Math.round(s.startOf("day").diff(today, "days").days);
  const relative = diffDays === 0 ? "hoje" : diffDays === 1 ? "amanhã" : `em ${s.toFormat("dd/MM")}`;
  return { day: s.toFormat("cccc, dd/MM/yyyy"), time: s.toFormat("HH:mm"), relative };
}

export function appointmentReminder(i: AppointmentReminderInput): RenderedMessage {
  const w = whenLabel(i.startsAt, i.timezone, i.now);
  const contact = i.clinicPhone ? ` Para remarcar ou cancelar, fale com a clínica: ${i.clinicPhone}.` : "";
  const prep = i.preparation ? `\nPreparo: ${i.preparation}` : "";
  const address = i.clinicAddress ? `\nEndereço: ${i.clinicAddress}` : "";
  const text =
    `Olá, ${firstName(i.tutorName)}! Lembrete da ${i.clinicName}: ${i.petName} tem ${i.serviceName} ` +
    `${w.relative} (${w.day}) às ${w.time}, com ${i.vetName}.${prep}${address}\n${contact.trim()}`;
  const sms =
    `${i.clinicName}: ${i.petName} tem ${i.serviceName} ${w.relative} às ${w.time}.` +
    (i.preparation ? ` Preparo: ${i.preparation}.` : "") +
    " Responda SAIR para não receber lembretes.";
  return {
    subject: `Lembrete: ${i.serviceName} de ${i.petName} ${w.relative} às ${w.time}`,
    text: text.trim(),
    sms,
    templateParams: [firstName(i.tutorName), i.petName, i.serviceName, w.day, w.time, i.clinicName],
  };
}

/** Sent when an appointment is confirmed or moved to another time. */
export function appointmentConfirmation(i: AppointmentReminderInput): RenderedMessage {
  const w = whenLabel(i.startsAt, i.timezone, i.now);
  const lines = [
    `Olá, ${firstName(i.tutorName)}! Agendamento confirmado na ${i.clinicName}: ${i.serviceName} de ${i.petName}, ${w.day}, às ${w.time}, com ${i.vetName}.`,
    i.preparation ? `Preparo: ${i.preparation}` : null,
    i.clinicAddress ? `Endereço: ${i.clinicAddress}` : null,
    i.clinicPhone ? `Para remarcar ou cancelar, fale com a clínica: ${i.clinicPhone}.` : null,
  ];
  return {
    subject: `Agendamento confirmado: ${i.serviceName} de ${i.petName} em ${w.day}, às ${w.time}`,
    text: lines.filter(Boolean).join("\n"),
    sms:
      `${i.clinicName}: confirmado ${i.serviceName} de ${i.petName}, ${w.day}, às ${w.time}.` +
      (i.preparation ? ` Preparo: ${i.preparation}.` : "") +
      " Responda SAIR para não receber mensagens.",
    templateParams: [firstName(i.tutorName), i.petName, i.serviceName, w.day, w.time, i.clinicName],
  };
}

export function vaccineBoosterReminder(i: VaccineBoosterInput): RenderedMessage {
  const due = i.dueOn.split("-").reverse().join("/");
  const contact = i.clinicPhone ? ` ou pelo telefone ${i.clinicPhone}` : "";
  return {
    subject: `Reforço da vacina ${i.vaccineName} de ${i.petName}`,
    text:
      `Olá, ${firstName(i.tutorName)}! O reforço da vacina ${i.vaccineName} de ${i.petName} vence em ${due}. ` +
      `Agende pelo assistente da ${i.clinicName}: ${i.bookingUrl}${contact}.`,
    sms: `${i.clinicName}: reforço da vacina ${i.vaccineName} de ${i.petName} vence em ${due}. Agende: ${i.bookingUrl} Responda SAIR para não receber lembretes.`,
    templateParams: [firstName(i.tutorName), i.petName, i.vaccineName, due, i.clinicName],
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Minimal, accessible HTML email around the plain text. */
export function emailHtml(m: RenderedMessage, clinicName: string, unsubscribeUrl: string): string {
  const paragraphs = m.text
    .split("\n")
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`)
    .join("");
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f3f6f2;font-family:Arial,sans-serif;color:#14302c">
<div style="max-width:560px;margin:0 auto;padding:24px">
<h1 style="font-size:20px;margin:0 0 16px">${esc(clinicName)}</h1>
<div style="background:#fff;border:1px solid #d5ded8;border-radius:12px;padding:20px;font-size:16px;line-height:1.5">${paragraphs}</div>
<p style="font-size:13px;color:#4a615c;margin-top:16px">Você recebe este e-mail porque tem cadastro na ${esc(clinicName)}.
<a href="${esc(unsubscribeUrl)}" style="color:#2d5b86">Não quero mais receber lembretes</a>.</p>
</div></body></html>`;
}
