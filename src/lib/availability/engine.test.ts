import { describe, expect, it } from "vitest";
import { type AvailabilityQuery, AvailabilityQueryError, computeAvailability, isSlotAvailable } from "./engine";
import { merge, subtract } from "./intervals";

const TZ = "America/Sao_Paulo";
// Monday 2026-12-14. São Paulo is UTC-3 (no DST since 2019).
const MONDAY = "2026-12-14";
const local = (date: string, hm: string) => new Date(`${date}T${hm}:00-03:00`);
const hm = (d: Date) =>
  d.toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

function baseQuery(overrides: Partial<AvailabilityQuery> = {}): AvailabilityQuery {
  return {
    timezone: TZ,
    fromDate: MONDAY,
    toDate: MONDAY,
    service: { durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, requiresResource: false },
    vets: [
      {
        vetId: "vet-a",
        rules: [{ weekday: 1, start: "08:00", end: "10:00" }],
        exceptions: [],
        busy: [],
      },
    ],
    resources: [],
    slotStepMinutes: 30,
    minLeadMinutes: 0,
    now: local("2026-12-01", "00:00"),
    ...overrides,
  };
}

describe("intervals", () => {
  it("merges overlapping and touching intervals", () => {
    expect(merge([{ start: 5, end: 8 }, { start: 0, end: 5 }, { start: 10, end: 12 }])).toEqual([
      { start: 0, end: 8 },
      { start: 10, end: 12 },
    ]);
  });

  it("subtracts holes from the middle and edges", () => {
    expect(subtract([{ start: 0, end: 10 }], [{ start: 2, end: 3 }, { start: 8, end: 12 }])).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 8 },
    ]);
  });
});

describe("computeAvailability", () => {
  it("generates slots inside weekly working hours in the clinic timezone", () => {
    const slots = computeAvailability(baseQuery());
    expect(slots.map((s) => hm(s.startsAt))).toEqual(["08:00", "08:30", "09:00", "09:30"]);
    // 08:00 in São Paulo is 11:00 UTC.
    expect(slots[0]!.startsAt.toISOString()).toBe("2026-12-14T11:00:00.000Z");
    expect(slots[0]!.endsAt.toISOString()).toBe("2026-12-14T11:30:00.000Z");
  });

  it("returns nothing on days without rules", () => {
    expect(computeAvailability(baseQuery({ fromDate: "2026-12-15", toDate: "2026-12-15" }))).toEqual([]);
  });

  it("does not let the service run past the end of the window", () => {
    const slots = computeAvailability(
      baseQuery({ service: { durationMinutes: 45, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, requiresResource: false }, slotStepMinutes: 15 }),
    );
    expect(slots.map((s) => hm(s.startsAt)).at(-1)).toBe("09:15");
  });

  it("respects split shifts (lunch break)", () => {
    const q = baseQuery();
    q.vets[0]!.rules = [
      { weekday: 1, start: "11:00", end: "12:00" },
      { weekday: 1, start: "13:00", end: "14:00" },
    ];
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["11:00", "11:30", "13:00", "13:30"]);
  });

  it("blocks slots overlapping existing appointments", () => {
    const q = baseQuery();
    q.vets[0]!.busy = [{ startsAt: local(MONDAY, "08:30"), endsAt: local(MONDAY, "09:00") }];
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["08:00", "09:00", "09:30"]);
  });

  it("applies buffers before and after the new appointment", () => {
    const q = baseQuery({
      service: { durationMinutes: 30, bufferBeforeMinutes: 10, bufferAfterMinutes: 15, requiresResource: false },
      slotStepMinutes: 15,
    });
    // Existing appointment blocked 09:00-09:30.
    q.vets[0]!.busy = [{ startsAt: local(MONDAY, "09:00"), endsAt: local(MONDAY, "09:30") }];
    const starts = computeAvailability(q).map((s) => hm(s.startsAt));
    // 08:15 blocks 08:05-09:00 (ok). 08:30 would block until 09:15 (conflict).
    // After: 09:45 blocks from 09:35 (ok); 09:30 would start its buffer at 09:20 (conflict) and also ends at 10:00 (fits).
    expect(starts).toEqual(["08:00", "08:15"]);
    const q2 = { ...q, vets: [{ ...q.vets[0]!, rules: [{ weekday: 1, start: "08:00", end: "11:00" }] }] };
    expect(computeAvailability(q2).map((s) => hm(s.startsAt))).toEqual(["08:00", "08:15", "09:45", "10:00", "10:15", "10:30"]);
  });

  it("allows buffers to extend outside working hours", () => {
    const q = baseQuery({
      service: { durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 30, requiresResource: false },
    });
    expect(computeAvailability(q).map((s) => hm(s.startsAt)).at(-1)).toBe("09:30");
  });

  it("treats Google Calendar busy blocks like appointments", () => {
    const q = baseQuery();
    q.vets[0]!.busy = [{ startsAt: local(MONDAY, "08:10"), endsAt: local(MONDAY, "08:20") }];
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["08:30", "09:00", "09:30"]);
  });

  it("removes clinic holidays and vet time off", () => {
    const q = baseQuery();
    q.vets[0]!.exceptions = [{ kind: "block", startsAt: local(MONDAY, "00:00"), endsAt: local("2026-12-15", "00:00") }];
    expect(computeAvailability(q)).toEqual([]);

    q.vets[0]!.exceptions = [{ kind: "block", startsAt: local(MONDAY, "09:00"), endsAt: local(MONDAY, "09:30") }];
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["08:00", "08:30", "09:30"]);
  });

  it("does not let buffers fall into a block exception", () => {
    const q = baseQuery({
      service: { durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 15, requiresResource: false },
    });
    q.vets[0]!.exceptions = [{ kind: "block", startsAt: local(MONDAY, "09:00"), endsAt: local(MONDAY, "10:00") }];
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["08:00"]);
  });

  it("adds extra hours from exceptions", () => {
    const q = baseQuery();
    q.vets[0]!.exceptions = [{ kind: "extra", startsAt: local(MONDAY, "18:00"), endsAt: local(MONDAY, "19:00") }];
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["08:00", "08:30", "09:00", "09:30", "18:00", "18:30"]);
  });

  it("enforces minimum lead time", () => {
    const q = baseQuery({ now: local(MONDAY, "07:50"), minLeadMinutes: 60 });
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["09:00", "09:30"]);
  });

  it("limits slots by room capacity", () => {
    const service = { durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, requiresResource: true };
    const q = baseQuery({
      service,
      vets: [
        { vetId: "vet-a", rules: [{ weekday: 1, start: "08:00", end: "09:00" }], exceptions: [], busy: [] },
        { vetId: "vet-b", rules: [{ weekday: 1, start: "08:00", end: "09:00" }], exceptions: [], busy: [] },
      ],
      resources: [
        { resourceId: "room-1", busy: [{ startsAt: local(MONDAY, "08:00"), endsAt: local(MONDAY, "08:30") }] },
        { resourceId: "room-2", busy: [] },
      ],
    });
    const slots = computeAvailability(q);
    const at0800 = slots.filter((s) => hm(s.startsAt) === "08:00");
    // Both vets are free at 08:00, but only room-2 is: each slot offers room-2.
    expect(at0800).toHaveLength(2);
    expect(at0800.every((s) => s.resourceId === "room-2")).toBe(true);
    expect(slots.find((s) => hm(s.startsAt) === "08:30")?.resourceId).toBe("room-1");
  });

  it("returns no slots when the required room type does not exist", () => {
    const q = baseQuery({ service: { durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, requiresResource: true } });
    expect(computeAvailability(q)).toEqual([]);
  });

  it("returns no slots when every room is busy", () => {
    const q = baseQuery({
      service: { durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, requiresResource: true },
      resources: [{ resourceId: "room-1", busy: [{ startsAt: local(MONDAY, "08:00"), endsAt: local(MONDAY, "10:00") }] }],
    });
    expect(computeAvailability(q)).toEqual([]);
  });

  it("merges several vets sorted by time and supports limit", () => {
    const q = baseQuery({
      vets: [
        { vetId: "vet-a", rules: [{ weekday: 1, start: "09:00", end: "10:00" }], exceptions: [], busy: [] },
        { vetId: "vet-b", rules: [{ weekday: 1, start: "08:00", end: "09:00" }], exceptions: [], busy: [] },
      ],
      limit: 3,
    });
    expect(computeAvailability(q).map((s) => `${s.vetId}@${hm(s.startsAt)}`)).toEqual([
      "vet-b@08:00",
      "vet-b@08:30",
      "vet-a@09:00",
    ]);
  });

  it("filters by time of day", () => {
    const q = baseQuery({ timeOfDay: { from: "09:00", to: "12:00" } });
    expect(computeAvailability(q).map((s) => hm(s.startsAt))).toEqual(["09:00", "09:30"]);
  });

  it("spans multiple days", () => {
    const q = baseQuery({ toDate: "2026-12-21" });
    const days = new Set(computeAvailability(q).map((s) => s.startsAt.toISOString().slice(0, 10)));
    expect([...days]).toEqual(["2026-12-14", "2026-12-21"]);
  });

  it("handles other timezones configured per clinic", () => {
    const q = baseQuery({ timezone: "America/Manaus" }); // UTC-4
    expect(computeAvailability(q)[0]!.startsAt.toISOString()).toBe("2026-12-14T12:00:00.000Z");
  });

  it("isSlotAvailable checks an exact start time", () => {
    const q = baseQuery();
    expect(isSlotAvailable(q, "vet-a", local(MONDAY, "08:30"))).not.toBeNull();
    expect(isSlotAvailable(q, "vet-a", local(MONDAY, "08:15"))).toBeNull();
    expect(isSlotAvailable(q, "vet-b", local(MONDAY, "08:30"))).toBeNull();
  });

  it("rejects invalid input", () => {
    expect(() => computeAvailability(baseQuery({ timezone: "Mars/Olympus" }))).toThrow(AvailabilityQueryError);
    expect(() => computeAvailability(baseQuery({ fromDate: "2026-12-20", toDate: "2026-12-10" }))).toThrow(AvailabilityQueryError);
    expect(() => computeAvailability(baseQuery({ toDate: "2027-06-01" }))).toThrow(AvailabilityQueryError);
  });
});
