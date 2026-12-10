/** Half-open interval [start, end) in epoch milliseconds. */
export interface Interval {
  start: number;
  end: number;
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function contains(outer: Interval, inner: Interval): boolean {
  return outer.start <= inner.start && inner.end <= outer.end;
}

/** Sorts and merges overlapping or touching intervals. */
export function merge(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const cur of sorted) {
    const last = out[out.length - 1];
    if (last && cur.start <= last.end) {
      last.end = Math.max(last.end, cur.end);
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

/** Removes every part of `base` covered by `cut`. */
export function subtract(base: readonly Interval[], cut: readonly Interval[]): Interval[] {
  const cuts = merge(cut);
  const out: Interval[] = [];
  for (const b of merge(base)) {
    let pieces: Interval[] = [b];
    for (const c of cuts) {
      if (c.end <= b.start || c.start >= b.end) continue;
      const next: Interval[] = [];
      for (const p of pieces) {
        if (!overlaps(p, c)) {
          next.push(p);
          continue;
        }
        if (c.start > p.start) next.push({ start: p.start, end: c.start });
        if (c.end < p.end) next.push({ start: c.end, end: p.end });
      }
      pieces = next;
    }
    out.push(...pieces);
  }
  return out;
}

export function anyOverlap(target: Interval, list: readonly Interval[]): boolean {
  return list.some((i) => overlaps(target, i));
}
