export type Granularity = 'day' | 'week' | 'month';
export type Comparison = 'none' | 'prev_period' | 'prev_year';

export interface Range {
  from: string; // YYYY-MM-DD inclusive
  to: string;   // YYYY-MM-DD inclusive
}

const DAY = 86_400_000;

export function toISO(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function parseISO(s: string): Date {
  return new Date(`${s}T00:00:00Z`);
}

/** Monday of the week containing d. */
export function weekStart(d: Date): Date {
  const out = new Date(d);
  const dow = (out.getUTCDay() + 6) % 7; // Mon = 0
  out.setUTCDate(out.getUTCDate() - dow);
  out.setUTCHours(0, 0, 0, 0);
  return out;
}

export function monthStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export function periodStart(d: Date, g: Granularity): Date {
  if (g === 'day') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  return g === 'week' ? weekStart(d) : monthStart(d);
}

/** Every period start between from and to, inclusive. */
export function periodsBetween(range: Range, g: Granularity): string[] {
  const out: string[] = [];
  let cur = periodStart(parseISO(range.from), g);
  const end = parseISO(range.to);
  while (cur <= end) {
    out.push(toISO(cur));
    cur =
      g === 'day'
        ? new Date(cur.getTime() + DAY)
        : g === 'week'
        ? new Date(cur.getTime() + 7 * DAY)
        : new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 1));
  }
  return out;
}

/**
 * The comparison window for a given range.
 *
 * Aligned to period boundaries: a 4-month range compares against the 4 whole
 * months before it, not against a window that starts mid-month and so sweeps
 * up a partial period in the SUM.
 */
export function comparisonRange(
  range: Range,
  cmp: Comparison,
  granularity: Granularity = 'month'
): Range | null {
  if (cmp === 'none') return null;
  const from = parseISO(range.from);
  const to = parseISO(range.to);

  if (cmp === 'prev_year') {
    return {
      from: toISO(new Date(Date.UTC(from.getUTCFullYear() - 1, from.getUTCMonth(), from.getUTCDate()))),
      to: toISO(new Date(Date.UTC(to.getUTCFullYear() - 1, to.getUTCMonth(), to.getUTCDate()))),
    };
  }

  const count = periodsBetween(range, granularity).length;
  const alignedFrom = periodStart(from, granularity);
  const prevTo = new Date(alignedFrom.getTime() - DAY);

  const prevFrom =
    granularity === 'day'
      ? new Date(alignedFrom.getTime() - count * DAY)
      : granularity === 'week'
      ? new Date(alignedFrom.getTime() - count * 7 * DAY)
      : new Date(Date.UTC(alignedFrom.getUTCFullYear(), alignedFrom.getUTCMonth() - count, 1));

  return { from: toISO(prevFrom), to: toISO(prevTo) };
}

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

export function formatPeriodLabel(iso: string, g: Granularity): string {
  const d = parseISO(iso);
  return g === 'month'
    ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
    : `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function formatRangeLabel(range: Range, g: Granularity): string {
  if (g === 'month') return `${formatPeriodLabel(range.from, g)} → ${formatPeriodLabel(range.to, g)}`;
  // Day/week labels carry no year; put it on the end of the range.
  return `${formatPeriodLabel(range.from, g)} → ${formatPeriodLabel(range.to, g)}, ${range.to.slice(0, 4)}`;
}

/** Clamp a requested range to what the dataset actually covers. */
export function clampRange(range: Range, bounds: Range): Range {
  return {
    from: range.from < bounds.from ? bounds.from : range.from,
    to: range.to > bounds.to ? bounds.to : range.to,
  };
}
