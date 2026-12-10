import { DateTime } from "luxon";
import { type Interval, anyOverlap, merge, subtract } from "./intervals";

/**
 * Availability engine: the single source of truth for bookable slots.
 *
 * Pure function. All data (rules, exceptions, existing appointments, external
 * busy blocks, resources) is passed in, so the same code serves the assistant,
 * the dashboard and the reschedule flow, and is fully unit-testable.
 *
 * Semantics
 *  - Service interval  = [start, start + duration). Must fit inside working hours.
 *  - Blocked interval  = [start - bufferBefore, end + bufferAfter). Must not
 *    overlap any busy interval of the vet (existing appointments are stored with
 *    their blocked interval, Google busy blocks are used as-is) nor any "block"
 *    exception. This matches the exclusion constraint in the database.
 *  - Buffers may extend outside working hours (e.g. cleaning after the last slot).
 *  - If the service needs a resource type, at least one resource of that type
 *    must be free for the whole blocked interval.
 *  - Slots start on multiples of `slotStepMinutes` from the start of each
 *    working window, and not before `now + minLeadMinutes`.
 */

export interface WeeklyRule {
  /** ISO weekday: 1 = Monday ... 7 = Sunday. */
  weekday: number;
  /** "HH:mm" local time. */
  start: string;
  /** "HH:mm" local time, exclusive. */
  end: string;
}

export interface AvailabilityException {
  kind: "block" | "extra";
  startsAt: Date;
  endsAt: Date;
}

export interface VetAvailabilityInput {
  vetId: string;
  rules: WeeklyRule[];
  /** Vet-specific exceptions plus clinic-wide blocks (holidays). */
  exceptions: AvailabilityException[];
  /** Blocked intervals of active appointments plus external calendar busy blocks. */
  busy: Array<{ startsAt: Date; endsAt: Date }>;
}

export interface ResourceAvailabilityInput {
  resourceId: string;
  busy: Array<{ startsAt: Date; endsAt: Date }>;
}

export interface ServiceSpec {
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  /** True when the service needs a room/resource; `resources` is then the pool. */
  requiresResource: boolean;
}

export interface AvailabilityQuery {
  timezone: string;
  /** Local dates, inclusive, "yyyy-MM-dd". */
  fromDate: string;
  toDate: string;
  service: ServiceSpec;
  vets: VetAvailabilityInput[];
  resources: ResourceAvailabilityInput[];
  slotStepMinutes: number;
  minLeadMinutes: number;
  now: Date;
  /** Optional local-time filter, "HH:mm" (inclusive start, exclusive end), e.g. mornings only. */
  timeOfDay?: { from: string; to: string };
  /** Stop after this many slots (sorted by start time, then vet order). */
  limit?: number;
}

export interface Slot {
  vetId: string;
  startsAt: Date;
  endsAt: Date;
  /** First free resource for the slot; the database makes the final assignment. */
  resourceId: string | null;
}

const MINUTE = 60_000;
const MAX_RANGE_DAYS = 62;

export class AvailabilityQueryError extends Error {}

function parseHm(hm: string): { hour: number; minute: number } {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hm);
  if (!m) throw new AvailabilityQueryError(`Invalid time "${hm}", expected HH:mm`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

function toIntervals(list: Array<{ startsAt: Date; endsAt: Date }>): Interval[] {
  return list.map((b) => ({ start: b.startsAt.getTime(), end: b.endsAt.getTime() }));
}

/** Working windows of one vet on one local day, after exceptions. */
export function workingWindowsForDay(
  day: DateTime,
  vet: Pick<VetAvailabilityInput, "rules" | "exceptions">,
): Interval[] {
  const dayStart = day.startOf("day");
  const dayInterval: Interval = { start: dayStart.toMillis(), end: dayStart.plus({ days: 1 }).toMillis() };

  const fromRules: Interval[] = vet.rules
    .filter((r) => r.weekday === day.weekday)
    .map((r) => {
      const s = parseHm(r.start);
      const e = parseHm(r.end);
      return {
        start: dayStart.set({ hour: s.hour, minute: s.minute }).toMillis(),
        end: dayStart.set({ hour: e.hour, minute: e.minute }).toMillis(),
      };
    });

  const clip = (i: Interval): Interval => ({
    start: Math.max(i.start, dayInterval.start),
    end: Math.min(i.end, dayInterval.end),
  });

  const extras = vet.exceptions
    .filter((e) => e.kind === "extra")
    .map((e) => clip({ start: e.startsAt.getTime(), end: e.endsAt.getTime() }));
  const blocks = vet.exceptions
    .filter((e) => e.kind === "block")
    .map((e) => clip({ start: e.startsAt.getTime(), end: e.endsAt.getTime() }));

  return subtract(merge([...fromRules, ...extras]), blocks);
}

export function computeAvailability(q: AvailabilityQuery): Slot[] {
  if (!DateTime.local().setZone(q.timezone).isValid) {
    throw new AvailabilityQueryError(`Invalid timezone "${q.timezone}"`);
  }
  if (q.service.durationMinutes <= 0) throw new AvailabilityQueryError("Service duration must be positive");
  if (q.slotStepMinutes <= 0) throw new AvailabilityQueryError("Slot step must be positive");

  const from = DateTime.fromISO(q.fromDate, { zone: q.timezone }).startOf("day");
  const to = DateTime.fromISO(q.toDate, { zone: q.timezone }).startOf("day");
  if (!from.isValid || !to.isValid) throw new AvailabilityQueryError("Invalid date range");
  if (to < from) throw new AvailabilityQueryError("toDate must not be before fromDate");
  if (to.diff(from, "days").days > MAX_RANGE_DAYS) {
    throw new AvailabilityQueryError(`Date range larger than ${MAX_RANGE_DAYS} days`);
  }

  const durationMs = q.service.durationMinutes * MINUTE;
  const beforeMs = q.service.bufferBeforeMinutes * MINUTE;
  const afterMs = q.service.bufferAfterMinutes * MINUTE;
  const stepMs = q.slotStepMinutes * MINUTE;
  const earliestStart = q.now.getTime() + q.minLeadMinutes * MINUTE;

  const tod = q.timeOfDay ? { from: parseHm(q.timeOfDay.from), to: parseHm(q.timeOfDay.to) } : null;

  const resources = q.resources.map((r) => ({ id: r.resourceId, busy: merge(toIntervals(r.busy)) }));
  if (q.service.requiresResource && resources.length === 0) return [];

  const vets = q.vets.map((v) => ({
    ...v,
    busyIntervals: merge([
      ...toIntervals(v.busy),
      // Block exceptions also cover buffers: a buffer may not fall into a holiday.
      ...v.exceptions
        .filter((e) => e.kind === "block")
        .map((e) => ({ start: e.startsAt.getTime(), end: e.endsAt.getTime() })),
    ]),
  }));

  const slots: Slot[] = [];

  for (let day = from; day <= to; day = day.plus({ days: 1 })) {
    const todWindow: Interval | null = tod
      ? {
          start: day.set({ hour: tod.from.hour, minute: tod.from.minute }).toMillis(),
          end: day.set({ hour: tod.to.hour, minute: tod.to.minute }).toMillis(),
        }
      : null;

    for (const vet of vets) {
      for (const window of workingWindowsForDay(day, vet)) {
        for (let start = window.start; start + durationMs <= window.end; start += stepMs) {
          if (start < earliestStart) continue;
          if (todWindow && (start < todWindow.start || start >= todWindow.end)) continue;

          const blocked: Interval = { start: start - beforeMs, end: start + durationMs + afterMs };
          if (anyOverlap(blocked, vet.busyIntervals)) continue;

          let resourceId: string | null = null;
          if (q.service.requiresResource) {
            const free = resources.find((r) => !anyOverlap(blocked, r.busy));
            if (!free) continue;
            resourceId = free.id;
          }

          slots.push({
            vetId: vet.vetId,
            startsAt: new Date(start),
            endsAt: new Date(start + durationMs),
            resourceId,
          });
        }
      }
    }
  }

  const vetOrder = new Map(q.vets.map((v, i) => [v.vetId, i]));
  slots.sort(
    (a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime() || (vetOrder.get(a.vetId) ?? 0) - (vetOrder.get(b.vetId) ?? 0),
  );
  return q.limit ? slots.slice(0, q.limit) : slots;
}

/** True when `startsAt` is one of the computed slots for `vetId`. */
export function isSlotAvailable(q: AvailabilityQuery, vetId: string, startsAt: Date): Slot | null {
  const slots = computeAvailability({ ...q, limit: undefined });
  return slots.find((s) => s.vetId === vetId && s.startsAt.getTime() === startsAt.getTime()) ?? null;
}
