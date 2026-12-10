import { DateTime } from "luxon";

/** Pure mapping between appointments and Google Calendar events. */

export const APPOINTMENT_MARKER = "vetagendaAppointmentId";

export interface AppointmentForEvent {
  id: string;
  clinicId: string;
  startsAt: string;
  endsAt: string;
  status: string;
  notes: string | null;
  petName: string;
  serviceName: string;
  tutorFirstName: string;
  timezone: string;
  dashboardUrl: string;
}

export function eventFromAppointment(a: AppointmentForEvent) {
  const pending = a.status === "pending" ? " (aguardando confirmação)" : "";
  return {
    summary: `${a.petName}: ${a.serviceName}${pending}`,
    description: [`Tutor: ${a.tutorFirstName}`, a.notes ? `Motivo: ${a.notes}` : null, `Abrir na agenda: ${a.dashboardUrl}`]
      .filter(Boolean)
      .join("\n"),
    start: { dateTime: a.startsAt, timeZone: a.timezone },
    end: { dateTime: a.endsAt, timeZone: a.timezone },
    // Busy for the vet; not visible to anyone the vet shares free/busy with beyond "busy".
    transparency: "opaque",
    visibility: "private",
    reminders: { useDefault: false },
    extendedProperties: { private: { [APPOINTMENT_MARKER]: a.id, vetagendaClinicId: a.clinicId } },
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface BusyBlock {
  externalId: string;
  startsAt: Date;
  endsAt: Date;
}

/**
 * Turns the vet's events into busy blocks. Skips cancelled and "free" events,
 * events we created ourselves (they mirror appointments already in the database)
 * and events the vet declined. All-day events block whole days in the clinic timezone.
 */
export function busyBlocksFromEvents(events: any[], timezone: string): BusyBlock[] {
  const out: BusyBlock[] = [];
  for (const e of events) {
    if (!e?.id || e.status === "cancelled" || e.transparency === "transparent") continue;
    if (e.extendedProperties?.private?.[APPOINTMENT_MARKER]) continue;
    const self = (e.attendees ?? []).find((x: any) => x?.self);
    if (self?.responseStatus === "declined") continue;
    let start: Date | null = null;
    let end: Date | null = null;
    if (e.start?.dateTime && e.end?.dateTime) {
      start = new Date(e.start.dateTime);
      end = new Date(e.end.dateTime);
    } else if (e.start?.date && e.end?.date) {
      start = DateTime.fromISO(e.start.date, { zone: timezone }).toJSDate();
      end = DateTime.fromISO(e.end.date, { zone: timezone }).toJSDate();
    }
    if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) continue;
    out.push({ externalId: String(e.id), startsAt: start, endsAt: end });
  }
  return out;
}
