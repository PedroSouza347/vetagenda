import { createHmac } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { APPOINTMENT_MARKER, busyBlocksFromEvents, eventFromAppointment, eventIdForAppointment } from "@/lib/google/events";
import { decodeState, encodeState } from "@/lib/google/oauth";
import { SendError } from "@/lib/notify/errors";
import { appointmentConfirmation, appointmentReminder, emailHtml, vaccineBoosterReminder } from "@/lib/notify/messages";
import { verifyTwilioSignature } from "@/lib/notify/twilio-signature";
import { readUnsubscribeToken, unsubscribeToken } from "@/lib/notify/unsubscribe";
import { type ChannelConfig, dispatchDueReminders, type ReminderRow, type Senders, skipReason } from "@/lib/reminders/dispatch";
import { isOptOutKeyword, parseWhatsAppWebhook, phoneFromWhatsAppId, verifyWhatsAppSignature } from "@/lib/whatsapp/webhook";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-session-secret-with-more-than-32-chars";
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.NEXT_PUBLIC_APP_URL = "https://app.test";
});

const TZ = "America/Sao_Paulo";
const NOW = new Date("2026-12-14T10:00:00-03:00");

describe("WhatsApp webhook", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account" });
  const sig = "sha256=" + createHmac("sha256", "app-secret").update(body).digest("hex");

  it("accepts a valid signature and rejects tampering or a missing secret", () => {
    expect(verifyWhatsAppSignature(body, sig, "app-secret")).toBe(true);
    expect(verifyWhatsAppSignature(body + " ", sig, "app-secret")).toBe(false);
    expect(verifyWhatsAppSignature(body, sig, "other")).toBe(false);
    expect(verifyWhatsAppSignature(body, null, "app-secret")).toBe(false);
    expect(verifyWhatsAppSignature(body, sig, "")).toBe(false);
  });

  it("extracts text, button and interactive messages and ignores status updates", () => {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "PNID" },
                contacts: [{ wa_id: "5511988887777", profile: { name: "Carla" } }],
                messages: [
                  { id: "m1", from: "5511988887777", type: "text", timestamp: "1797000000", text: { body: "Quero marcar consulta" } },
                  { id: "m2", from: "5511988887777", type: "button", button: { text: "Confirmar" } },
                  { id: "m3", from: "5511988887777", type: "interactive", interactive: { button_reply: { title: "Sim" } } },
                  { id: "m4", from: "5511988887777", type: "audio", audio: { id: "x" } },
                ],
              },
            },
            { field: "messages", value: { metadata: { phone_number_id: "PNID" }, statuses: [{ id: "s1", status: "read" }] } },
          ],
        },
      ],
    };
    const msgs = parseWhatsAppWebhook(payload);
    expect(msgs.map((m) => [m.messageId, m.text])).toEqual([
      ["m1", "Quero marcar consulta"],
      ["m2", "Confirmar"],
      ["m3", "Sim"],
      ["m4", null],
    ]);
    expect(msgs[0]).toMatchObject({ phoneNumberId: "PNID", from: "5511988887777", profileName: "Carla" });
    expect(parseWhatsAppWebhook({ object: "page" })).toEqual([]);
  });

  it("restores the ninth digit of Brazilian mobile ids only", () => {
    expect(phoneFromWhatsAppId("551188887777")).toBe("+5511988887777");
    expect(phoneFromWhatsAppId("5511988887777")).toBe("+5511988887777");
    expect(phoneFromWhatsAppId("551133334444")).toBe("+551133334444"); // landline
    expect(phoneFromWhatsAppId("14155550100")).toBe("+14155550100");
  });

  it("recognizes opt-out keywords regardless of case, accents and punctuation", () => {
    for (const t of ["SAIR", "sair", " Sair. ", "parar!", "STOP", "descadastrar"]) expect(isOptOutKeyword(t)).toBe(true);
    for (const t of ["quero sair mais cedo da consulta", "sairá?", "remarcar"]) expect(isOptOutKeyword(t)).toBe(false);
  });
});

describe("Twilio signature", () => {
  it("validates Twilio's HMAC-SHA1 over the URL and sorted parameters", () => {
    const params = { To: "+5511999990000", From: "+5511988887777", Body: "SAIR" };
    const url = "https://app.test/api/webhooks/twilio/sms";
    const data = url + "Body" + "SAIR" + "From" + "+5511988887777" + "To" + "+5511999990000";
    const header = createHmac("sha1", "token").update(data).digest("base64");
    expect(verifyTwilioSignature(url, params, header, "token")).toBe(true);
    expect(verifyTwilioSignature(url, { ...params, Body: "OI" }, header, "token")).toBe(false);
    expect(verifyTwilioSignature(url, params, header, "")).toBe(false);
  });
});

describe("Google Calendar mapping", () => {
  it("builds a private event tagged with the appointment id", () => {
    const e = eventFromAppointment({
      id: "appt-1", clinicId: "c1", startsAt: "2026-12-15T13:00:00Z", endsAt: "2026-12-15T13:30:00Z", status: "pending",
      notes: "Vômitos", petName: "Thor", serviceName: "Consulta clínica", tutorFirstName: "Carla", timezone: TZ,
      dashboardUrl: "https://app.test/painel?data=2026-12-15",
    });
    expect(e.summary).toBe("Thor: Consulta clínica (aguardando confirmação)");
    expect(e.visibility).toBe("private");
    expect(e.extendedProperties.private[APPOINTMENT_MARKER]).toBe("appt-1");
    expect(e.description).toContain("Motivo: Vômitos");
  });

  it("keeps only opaque, non-declined events that we did not create", () => {
    const blocks = busyBlocksFromEvents(
      [
        { id: "a", start: { dateTime: "2026-12-15T09:00:00-03:00" }, end: { dateTime: "2026-12-15T10:00:00-03:00" } },
        { id: "b", status: "cancelled", start: { dateTime: "2026-12-15T11:00:00-03:00" }, end: { dateTime: "2026-12-15T12:00:00-03:00" } },
        { id: "c", transparency: "transparent", start: { dateTime: "2026-12-15T11:00:00-03:00" }, end: { dateTime: "2026-12-15T12:00:00-03:00" } },
        { id: "d", extendedProperties: { private: { [APPOINTMENT_MARKER]: "x" } }, start: { dateTime: "2026-12-15T14:00:00-03:00" }, end: { dateTime: "2026-12-15T15:00:00-03:00" } },
        { id: "e", attendees: [{ self: true, responseStatus: "declined" }], start: { dateTime: "2026-12-15T16:00:00-03:00" }, end: { dateTime: "2026-12-15T17:00:00-03:00" } },
        { id: "f", start: { date: "2026-12-24" }, end: { date: "2026-12-26" } },
      ],
      TZ,
    );
    expect(blocks.map((b) => b.externalId)).toEqual(["a", "f"]);
    expect(blocks[1]!.startsAt.toISOString()).toBe("2026-12-24T03:00:00.000Z");
    expect(blocks[1]!.endsAt.toISOString()).toBe("2026-12-26T03:00:00.000Z");
  });

  it("signs OAuth state and binds it to the browser nonce", () => {
    const { state, nonce } = encodeState({ clinicId: "c1", vetId: "v1", userId: "u1" });
    expect(decodeState(state, nonce)).toMatchObject({ clinicId: "c1", vetId: "v1", userId: "u1" });
    expect(decodeState(state, "other-nonce")).toBeNull();
    expect(decodeState(state.replace(/.$/, (c) => (c === "A" ? "B" : "A")), nonce)).toBeNull();
    expect(decodeState(null, nonce)).toBeNull();
  });
});

it("derives a valid, stable Google event id from the appointment", () => {
  const id = eventIdForAppointment("D0000000-0000-4000-8000-00000000000a");
  expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
  expect(id).toBe(eventIdForAppointment("d0000000-0000-4000-8000-00000000000a"));
});

describe("reminder texts", () => {
  const base = {
    clinicName: "Clínica Demo", clinicPhone: "(11) 3333-4444", clinicAddress: "Rua A, 1", tutorName: "Carla Mendes",
    petName: "Thor", serviceName: "Castração", preparation: "Jejum de 12 horas", vetName: "Dr. Bruno", timezone: TZ, now: NOW,
  };

  it("says 'amanhã' with the local time, preparation and opt-out instructions", () => {
    const m = appointmentReminder({ ...base, startsAt: new Date("2026-12-15T08:00:00-03:00") });
    expect(m.subject).toBe("Lembrete: Castração de Thor amanhã às 08:00");
    expect(m.text).toContain("Olá, Carla!");
    expect(m.text).toContain("Preparo: Jejum de 12 horas");
    expect(m.sms).toContain("Responda SAIR");
    expect(m.sms.length).toBeLessThanOrEqual(160 * 2);
    expect(m.templateParams).toEqual(["Carla", "Thor", "Castração", "terça-feira, 15/12/2026", "08:00", "Clínica Demo"]);
  });

  it("renders confirmations with the same template variables as reminders", () => {
    const startsAt = new Date("2026-12-15T08:00:00-03:00");
    const m = appointmentConfirmation({ ...base, startsAt });
    expect(m.subject).toBe("Agendamento confirmado: Castração de Thor em terça-feira, 15/12/2026, às 08:00");
    expect(m.text).toContain("Preparo: Jejum de 12 horas");
    expect(m.templateParams).toEqual(appointmentReminder({ ...base, startsAt }).templateParams);
  });

  it("uses 'hoje' for same-day reminders", () => {
    expect(appointmentReminder({ ...base, startsAt: new Date("2026-12-14T12:00:00-03:00") }).subject).toContain("hoje às 12:00");
  });

  it("formats vaccine boosters with a booking link and escapes HTML", () => {
    const m = vaccineBoosterReminder({
      clinicName: "Clínica <Demo>", clinicPhone: null, tutorName: "Carla", petName: "Thor", vaccineName: "V10",
      dueOn: "2026-12-20", bookingUrl: "https://app.test/c/demo",
    });
    expect(m.text).toContain("vence em 20/12/2026");
    expect(m.text).toContain("https://app.test/c/demo");
    const html = emailHtml(m, "Clínica <Demo>", "https://app.test/lembretes/sair?t=x");
    expect(html).toContain("Clínica &lt;Demo&gt;");
    expect(html).not.toContain("<Demo>");
  });

  it("round-trips the opt-out token and rejects tampering", () => {
    const t = unsubscribeToken("clinic-1", "tutor-1");
    expect(readUnsubscribeToken(t)).toEqual({ clinicId: "clinic-1", tutorId: "tutor-1" });
    expect(readUnsubscribeToken(`${Buffer.from("clinic-1:tutor-2").toString("base64url")}.${t.split(".")[1]}`)).toBeNull();
    expect(readUnsubscribeToken("garbage")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

function row(over: Partial<ReminderRow> = {}): ReminderRow {
  return {
    id: "r1", clinic_id: "c1", kind: "appointment", channel: "email", send_at: "2026-12-14T09:55:00-03:00", attempts: 0,
    tutors: { id: "t1", name: "Carla Mendes", email: "carla@example.com", phone_e164: "+5511988887777", reminders_opt_out: false, whatsapp_opt_in: true },
    appointments: { starts_at: "2026-12-15T08:00:00-03:00", status: "confirmed", pets: { name: "Thor" }, services: { name: "Consulta", preparation: null }, veterinarians: { name: "Dra. Ana" } },
    vaccinations: null,
    clinics: { name: "Clínica Demo", slug: "demo", phone_e164: null, address: null, timezone: TZ, active: true },
    ...over,
  };
}

const cfg: ChannelConfig = { emailEnabled: true, smsEnabled: true, whatsapp: { sender: { phoneNumberId: "p", accessToken: "t" }, templates: { reminder: { name: "lembrete_agendamento", language: "pt_BR" } } } };

describe("skipReason", () => {
  it("sends a valid reminder", () => expect(skipReason(row(), cfg, NOW)).toBeNull());
  it("skips suspended clinics", () => expect(skipReason(row({ clinics: { ...row().clinics!, active: false } }), cfg, NOW)).toMatch(/suspensa/));
  it("skips opted-out tutors", () => expect(skipReason(row({ tutors: { ...row().tutors!, reminders_opt_out: true } }), cfg, NOW)).toMatch(/não receber/));
  it("skips cancelled or past appointments", () => {
    expect(skipReason(row({ appointments: { ...row().appointments!, status: "cancelled" } }), cfg, NOW)).toMatch(/não está ativo/);
    expect(skipReason(row({ appointments: { ...row().appointments!, starts_at: "2026-12-14T09:00:00-03:00" } }), cfg, NOW)).toMatch(/já passou/);
  });
  it("skips channels that are off or unreachable", () => {
    expect(skipReason(row({ tutors: { ...row().tutors!, email: null } }), cfg, NOW)).toMatch(/e-mail/);
    expect(skipReason(row({ channel: "sms" }), { ...cfg, smsEnabled: false }, NOW)).toMatch(/SMS/);
    expect(skipReason(row({ channel: "whatsapp", tutors: { ...row().tutors!, whatsapp_opt_in: false } }), cfg, NOW)).toMatch(/WhatsApp/);
  });
  it("drops reminders that are hours late", () => expect(skipReason(row({ send_at: "2026-12-14T02:00:00-03:00" }), cfg, NOW)).toMatch(/atrasado/));
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Minimal stand-in for the Supabase query builder covering the calls the dispatcher makes. */
function fakeDb(rows: ReminderRow[], integration: Record<string, unknown> | null) {
  const updates: Array<{ id: string; patch: any }> = [];
  const attempts = new Map(rows.map((r) => [r.id, r.attempts]));
  const claimedAt = new Map<string, string | null>();
  const db = {
    from(table: string) {
      const q: any = { table, filters: {} as Record<string, unknown>, patch: null, wantsRows: false };
      const chain = new Proxy(q, {
        get(target, prop) {
          if (prop === "then") {
            return (resolve: (v: unknown) => void) => {
              if (table === "reminders" && !target.patch) {
                const free = rows.filter((r) => !target.usesLease || !claimedAt.get(r.id));
                return resolve({ data: free.map((r) => ({ ...r, attempts: attempts.get(r.id) })), error: null });
              }
              if (table === "reminders" && target.patch && "attempts" in target.patch && target.wantsRows) {
                const id = target.filters.id as string;
                const ok = attempts.get(id) === target.filters.attempts;
                if (ok) {
                  attempts.set(id, target.patch.attempts);
                  claimedAt.set(id, target.patch.claimed_at ?? null);
                }
                return resolve({ data: ok ? [{ id }] : [], error: null });
              }
              if (table === "reminders" && target.patch) {
                updates.push({ id: target.filters.id as string, patch: target.patch });
                return resolve({ data: null, error: null });
              }
              return resolve({ data: integration, error: null });
            };
          }
          return (...args: any[]) => {
            if (prop === "update") target.patch = args[0];
            if (prop === "eq") target.filters[args[0]] = args[1];
            if (prop === "or" && String(args[0]).includes("claimed_at")) target.usesLease = true;
            if (prop === "select" && target.patch) target.wantsRows = true;
            return chain;
          };
        },
      });
      return chain;
    },
  };
  return { db: db as any, updates };
}

describe("dispatchDueReminders", () => {
  const integration = { email_enabled: true, sms_enabled: true, whatsapp_enabled: false };

  function senders(fail?: SendError): Senders & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      email: async (p) => {
        if (fail) throw fail;
        calls.push(`email:${p.to}:${p.subject}`);
      },
      sms: async (p) => {
        if (fail) throw fail;
        calls.push(`sms:${p.to}`);
      },
      whatsappTemplate: async () => {
        calls.push("whatsapp");
      },
    };
  }

  it("sends email and SMS, skips the cancelled one and records each outcome", async () => {
    const rows = [
      row({ id: "r1" }),
      row({ id: "r2", channel: "sms" }),
      row({ id: "r3", appointments: { ...row().appointments!, status: "cancelled" } }),
    ];
    const { db, updates } = fakeDb(rows, integration);
    const s = senders();
    const report = await dispatchDueReminders(db, s, NOW);
    expect(report).toEqual({ sent: 2, skipped: 1, failed: 0, retrying: 0 });
    expect(s.calls).toEqual(["email:carla@example.com:Lembrete: Consulta de Thor amanhã às 08:00", "sms:+5511988887777"]);
    expect(updates.find((u) => u.id === "r1")!.patch.status).toBe("sent");
    expect(updates.find((u) => u.id === "r3")!.patch).toMatchObject({ status: "skipped" });
  });

  it("keeps retryable failures pending and fails permanent ones", async () => {
    const retry = fakeDb([row()], integration);
    expect(await dispatchDueReminders(retry.db, senders(new SendError("Resend 503", true)), NOW)).toMatchObject({ retrying: 1 });
    expect(retry.updates[0]!.patch.status).toBe("pending");

    const permanent = fakeDb([row()], integration);
    expect(await dispatchDueReminders(permanent.db, senders(new SendError("Twilio 400", false)), NOW)).toMatchObject({ failed: 1 });
    expect(permanent.updates[0]!.patch.status).toBe("failed");

    const lastTry = fakeDb([row({ attempts: 2 })], integration);
    expect(await dispatchDueReminders(lastTry.db, senders(new SendError("Resend 503", true)), NOW)).toMatchObject({ failed: 1 });
  });

  it("does not send a reminder another run already claimed", async () => {
    const { db } = fakeDb([row({ id: "r1", attempts: 0 })], integration);
    // Simulate another worker having claimed it first.
    await db.from("reminders").update({ attempts: 1, claimed_at: NOW.toISOString() }).eq("id", "r1").eq("status", "pending").eq("attempts", 0).select("id");
    const s = senders();
    expect(await dispatchDueReminders(db, s, NOW)).toEqual({ sent: 0, skipped: 0, failed: 0, retrying: 0 });
    expect(s.calls).toEqual([]);
  });

  it("does not send twice when a second run starts while the first is still sending", async () => {
    const { db } = fakeDb([row()], integration);
    const s = senders();
    const second = senders();
    const slow: Senders = {
      ...s,
      email: async (p) => {
        await dispatchDueReminders(db, second, NOW);
        await s.email(p);
      },
    };
    await dispatchDueReminders(db, slow, NOW);
    expect([...s.calls, ...second.calls]).toHaveLength(1);
  });
});
