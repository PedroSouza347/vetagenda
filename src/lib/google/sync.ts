import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecret, encryptSecret } from "@/lib/util/crypto";
import { type AppointmentForEvent, busyBlocksFromEvents, eventFromAppointment, eventIdForAppointment } from "./events";
import { GrantRevokedError, refreshAccessToken } from "./oauth";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Connection {
  vet_id: string;
  clinic_id: string;
  calendar_id: string;
  refresh_token_enc: string | null;
  access_token_enc: string | null;
  access_token_expires_at: string | null;
  status: string;
}

class GoogleApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Calendar API client for one vet's connection. Refreshes tokens and records revocation. */
class CalendarClient {
  private accessToken: string | null = null;

  constructor(private readonly db: SupabaseClient, private readonly conn: Connection) {}

  private async token(force = false): Promise<string> {
    const expires = this.conn.access_token_expires_at ? new Date(this.conn.access_token_expires_at).getTime() : 0;
    if (!force && this.accessToken) return this.accessToken;
    if (!force && this.conn.access_token_enc && expires > Date.now() + 60_000) {
      this.accessToken = decryptSecret(this.conn.access_token_enc);
      return this.accessToken;
    }
    if (!this.conn.refresh_token_enc) throw new GrantRevokedError("missing refresh token");
    const t = await refreshAccessToken(decryptSecret(this.conn.refresh_token_enc));
    this.accessToken = t.access_token;
    const update: Record<string, unknown> = {
      access_token_enc: encryptSecret(t.access_token),
      access_token_expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
    };
    if (t.refresh_token) update.refresh_token_enc = encryptSecret(t.refresh_token);
    await this.db.from("google_calendar_connections").update(update).eq("vet_id", this.conn.vet_id);
    return t.access_token;
  }

  async request(method: string, path: string, body?: unknown, retried = false): Promise<any> {
    const res = await fetch(`https://www.googleapis.com/calendar/v3/${path}`, {
      method,
      headers: { Authorization: `Bearer ${await this.token(retried)}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401 && !retried) return this.request(method, path, body, true);
    if (res.status === 204) return null;
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new GoogleApiError(res.status, `Google Calendar ${res.status}: ${json?.error?.message ?? ""}`);
    return json;
  }

  private cal = () => encodeURIComponent(this.conn.calendar_id);

  /** Creates the event, or updates it when that id already exists (concurrent push, or deleted in Google). */
  async upsertEvent(eventId: string, event: object) {
    try {
      return await this.request("POST", `calendars/${this.cal()}/events`, { id: eventId, ...event });
    } catch (e) {
      if (e instanceof GoogleApiError && e.status === 409) return this.updateEvent(eventId, event);
      throw e;
    }
  }
  updateEvent(eventId: string, event: unknown) {
    return this.request("PUT", `calendars/${this.cal()}/events/${encodeURIComponent(eventId)}`, event);
  }
  async deleteEvent(eventId: string) {
    try {
      await this.request("DELETE", `calendars/${this.cal()}/events/${encodeURIComponent(eventId)}`);
    } catch (e) {
      if (!(e instanceof GoogleApiError && (e.status === 404 || e.status === 410))) throw e;
    }
  }
  async listEvents(timeMin: Date, timeMax: Date): Promise<any[]> {
    const items: any[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        singleEvents: "true",
        maxResults: "2500",
        showDeleted: "false",
      });
      if (pageToken) q.set("pageToken", pageToken);
      const page = await this.request("GET", `calendars/${this.cal()}/events?${q}`);
      items.push(...(page?.items ?? []));
      pageToken = page?.nextPageToken;
    } while (pageToken && items.length < 10_000);
    return items;
  }
}

async function markProblem(db: SupabaseClient, vetId: string, e: unknown) {
  if (e instanceof GrantRevokedError) {
    // Access was revoked in Google (or the token expired): stop syncing and ask for a reconnect.
    await db
      .from("google_calendar_connections")
      .update({ status: "revoked", refresh_token_enc: null, access_token_enc: null, access_token_expires_at: null, last_error: "Acesso revogado no Google" })
      .eq("vet_id", vetId);
    // Busy times from a disconnected calendar are no longer trustworthy.
    await db.from("external_busy_blocks").delete().eq("vet_id", vetId).eq("source", "google");
  } else {
    await db
      .from("google_calendar_connections")
      .update({ status: "error", last_error: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
      .eq("vet_id", vetId);
  }
}

export interface SyncReport {
  pushed: number;
  deleted: number;
  busyVets: number;
  errors: number;
}

/**
 * One sync pass, for one clinic or all clinics:
 * 1. push appointments flagged google_sync_needed to their vet's calendar;
 * 2. read each connected vet's events and replace their busy blocks.
 */
export async function runGoogleSync(db: SupabaseClient, opts: { clinicId?: string; pullBusy?: boolean } = {}): Promise<SyncReport> {
  const report: SyncReport = { pushed: 0, deleted: 0, busyVets: 0, errors: 0 };
  let connQuery = db.from("google_calendar_connections").select("*").in("status", ["active", "error"]);
  if (opts.clinicId) connQuery = connQuery.eq("clinic_id", opts.clinicId);
  const { data: conns, error: connErr } = await connQuery;
  if (connErr) throw connErr;
  const clients = new Map<string, CalendarClient>((conns ?? []).map((c: Connection) => [c.vet_id, new CalendarClient(db, c)]));
  const failed = new Set<string>();

  // 1. Push.
  let apptQuery = db
    .from("appointments")
    .select("id, clinic_id, vet_id, starts_at, ends_at, status, notes, updated_at, google_event_id, google_event_vet_id, pets(name), services(name), tutors(name), clinics(timezone)")
    .eq("google_sync_needed", true)
    .limit(200);
  if (opts.clinicId) apptQuery = apptQuery.eq("clinic_id", opts.clinicId);
  const { data: appts, error: apptErr } = await apptQuery;
  if (apptErr) throw apptErr;

  for (const a of appts ?? []) {
    const current = clients.get(a.vet_id);
    const previousVet = a.google_event_vet_id as string | null;
    const previous = previousVet ? clients.get(previousVet) : undefined;
    if ((current && failed.has(a.vet_id)) || (previousVet && failed.has(previousVet))) continue;
    let using = a.vet_id as string;
    try {
      let eventId: string | null = a.google_event_id;
      let eventVet: string | null = previousVet;
      const active = a.status === "pending" || a.status === "confirmed" || a.status === "completed";

      // Remove the event when the appointment is gone or moved to another vet's calendar.
      if (eventId && (!active || eventVet !== a.vet_id)) {
        if (previous) {
          using = previousVet!;
          await previous.deleteEvent(eventId);
          using = a.vet_id;
        }
        report.deleted++;
        eventId = null;
        eventVet = null;
      }
      if (active && current) {
        const event = eventFromAppointment({
          id: a.id,
          clinicId: a.clinic_id,
          startsAt: a.starts_at,
          endsAt: a.ends_at,
          status: a.status,
          notes: a.notes,
          petName: (a.pets as any)?.name ?? "Pet",
          serviceName: (a.services as any)?.name ?? "Atendimento",
          tutorFirstName: String((a.tutors as any)?.name ?? "").split(" ")[0] ?? "",
          timezone: (a.clinics as any)?.timezone ?? "America/Sao_Paulo",
          dashboardUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/painel?data=${a.starts_at.slice(0, 10)}`,
        } satisfies AppointmentForEvent);
        let saved: any = null;
        if (eventId) {
          saved = await current.updateEvent(eventId, event).catch((e) => {
            if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) return null; // deleted in Google
            throw e;
          });
        }
        saved ??= await current.upsertEvent(eventIdForAppointment(a.id), event);
        eventId = saved.id;
        eventVet = a.vet_id;
        report.pushed++;
      }
      // Only clear the flag if the row did not change meanwhile.
      const { data: cleared, error: saveErr } = await db
        .from("appointments")
        .update({ google_event_id: eventId, google_event_vet_id: eventVet, google_sync_needed: false, google_synced_at: new Date().toISOString() })
        .eq("id", a.id)
        .eq("updated_at", a.updated_at)
        .select("id");
      if (saveErr) throw saveErr;
      if (!cleared?.length) {
        // Changed while syncing: still record where the event is, so the next pass can move or delete it.
        await db.from("appointments").update({ google_event_id: eventId, google_event_vet_id: eventVet }).eq("id", a.id).eq("google_sync_needed", true);
      }
    } catch (e) {
      report.errors++;
      failed.add(using);
      await markProblem(db, using, e);
    }
  }

  // 2. Pull busy times.
  if (opts.pullBusy !== false) {
    for (const c of (conns ?? []) as Connection[]) {
      if (failed.has(c.vet_id)) continue;
      try {
        const { data: clinic } = await db.from("clinics").select("timezone, booking_horizon_days").eq("id", c.clinic_id).single();
        const from = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const to = new Date(Date.now() + Math.min(clinic?.booking_horizon_days ?? 60, 120) * 24 * 60 * 60 * 1000);
        const events = await clients.get(c.vet_id)!.listEvents(from, to);
        const blocks = busyBlocksFromEvents(events, clinic?.timezone ?? "America/Sao_Paulo");

        if (blocks.length) {
          const { error } = await db.from("external_busy_blocks").upsert(
            blocks.map((b) => ({
              clinic_id: c.clinic_id,
              vet_id: c.vet_id,
              source: "google",
              external_id: b.externalId,
              starts_at: b.startsAt.toISOString(),
              ends_at: b.endsAt.toISOString(),
              updated_at: new Date().toISOString(),
            })),
            { onConflict: "vet_id,source,external_id" },
          );
          if (error) throw error;
        }
        // Drop blocks for events that no longer exist (or became free).
        const keep = blocks.map((b) => b.externalId);
        let del = db.from("external_busy_blocks").delete().eq("vet_id", c.vet_id).eq("source", "google");
        if (keep.length) del = del.not("external_id", "in", `(${keep.map((k) => `"${k.replace(/"/g, "")}"`).join(",")})`);
        const { error: delErr } = await del;
        if (delErr) throw delErr;

        await db
          .from("google_calendar_connections")
          .update({ status: "active", last_error: null, last_synced_at: new Date().toISOString() })
          .eq("vet_id", c.vet_id);
        report.busyVets++;
      } catch (e) {
        report.errors++;
        await markProblem(db, c.vet_id, e);
      }
    }
  }
  return report;
}
