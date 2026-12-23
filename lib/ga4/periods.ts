import { dayCount, mondayOf, precedingRange, resolveComparison, wholeMonths, type Range } from '../reporting-periods';

/** The property's own time zone: its days start and end there, whatever the reader's clock says. */
export const GA4_TIME_ZONE = 'America/Los_Angeles';
export type Grain = 'Daily' | 'Weekly' | 'Monthly' | 'Quarterly' | 'Yearly';
export const GRAINS: readonly Grain[] = ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly'];
export const MAX_DAYS = 1096;
/** Google can take up to 48 hours to finish processing a day. */
const PROCESSING_DAYS = 2;

const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const shiftDays = (day: string, days: number) => iso(at(day) + days * DAY);
export const propertyToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: GA4_TIME_ZONE }).format(now);
/** Days after this one may still change. */
export const settledThrough = (now = new Date()) => shiftDays(propertyToday(now), -PROCESSING_DAYS - 1);

export function validateRange(range: Range, now = new Date()) {
  const real = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(at(day)) && iso(at(day)) === day;
  if (!real(range.start) || !real(range.end) || range.start > range.end) return 'Choose a valid start and end date.';
  if (range.end > propertyToday(now)) return 'The period ends after today in the property\u2019s time zone.';
  if (dayCount(range) > MAX_DAYS) return 'Choose a period of up to three years.';
  return null;
}

export const comparisonRange = (range: Range, kind: 'previous' | 'year'): Range => kind === 'year' ? resolveComparison(range, 'previous_year')!.range : precedingRange(range);

function calendarStart(day: string, grain: Grain) {
  if (grain === 'Weekly') return mondayOf(day);
  const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1];
  if (grain === 'Monthly') return iso(Date.UTC(year, month, 1));
  if (grain === 'Quarterly') return iso(Date.UTC(year, month - month % 3, 1));
  return grain === 'Yearly' ? iso(Date.UTC(year, 0, 1)) : day;
}
function nextStart(start: string, grain: Grain) {
  if (grain === 'Daily') return shiftDays(start, 1);
  if (grain === 'Weekly') return shiftDays(start, 7);
  return iso(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)) - 1 + (grain === 'Monthly' ? 1 : grain === 'Quarterly' ? 3 : 12), 1));
}
/** Calendar intervals inside the period; the first and last are cut at its limits. Weeks start on Monday. */
export function intervals(range: Range, grain: Grain): Range[] {
  const list: Range[] = [];
  for (let start = calendarStart(range.start, grain); start <= range.end;) {
    const next = nextStart(start, grain); const last = shiftDays(next, -1);
    list.push({ start: start < range.start ? range.start : start, end: last > range.end ? range.end : last });
    start = next;
  }
  return list;
}

/** The part of the comparison period that belongs to an interval: whole months match whole months, anything else the same days. */
export function matchingInterval(interval: Range, range: Range, comparison: Range): Range | null {
  const months = wholeMonths(interval);
  if (months && wholeMonths(range) && wholeMonths(comparison)) {
    const index = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
    const first = index(comparison.start) + index(interval.start) - index(range.start);
    return { start: iso(Date.UTC(Math.floor(first / 12), first % 12, 1)), end: iso(Date.UTC(Math.floor(first / 12), first % 12 + months, 0)) };
  }
  const start = shiftDays(comparison.start, dayCount({ start: range.start, end: interval.start }) - 1);
  if (start > comparison.end) return null;
  const end = shiftDays(start, dayCount(interval) - 1);
  return { start, end: end > comparison.end ? comparison.end : end };
}
