/**
 * Comparison periods for GSC analysis, each with an explicit, unambiguous label.
 *
 * - previous_period: the equal-length period immediately before (e.g. Nov 1–30 → Oct 2–31).
 *   This is NOT the previous calendar month. Used when equal length is asked for, or when
 *   the report does not cover whole months.
 * - previous_month: the complete calendar month before the reporting period's start month.
 * - previous_year: the same dates one year earlier.
 * - custom: explicit start and end dates.
 *
 * Reports on whole calendar months are compared with whole calendar months by default
 * (see precedingRange), also when a question says "the previous period": November → October,
 * September–November → June–August.
 */
export type Range = { start: string; end: string };
export type ComparisonKind = 'none' | 'previous_period' | 'previous_month' | 'previous_year' | 'custom';
export type ResolvedComparison = { kind: Exclude<ComparisonKind, 'none'>; range: Range; label: string; shortLabel: string; days: number };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = MONTHS.map(month => month.slice(0, 3));
const iso = (date: Date) => date.toISOString().slice(0, 10);
const parse = (value: string) => new Date(`${value}T00:00:00Z`);
export const dayCount = (range: Range) => Math.round((parse(range.end).getTime() - parse(range.start).getTime()) / 86_400_000) + 1;
/** Monday of the week containing the date. Weeks run Monday to Sunday everywhere in the application. */
export function mondayOf(value: string) { const date = parse(value); date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7)); return iso(date); }

/** The latest complete calendar month on or before the finalized-data date. */
export function previousCompleteMonth(finalizedThrough: string): Range {
  const next = parse(finalizedThrough); next.setUTCDate(next.getUTCDate() + 1);
  const year = next.getUTCFullYear(); const month = next.getUTCMonth();
  return { start: iso(new Date(Date.UTC(year, month - 1, 1))), end: iso(new Date(Date.UTC(year, month, 0))) };
}

const lastDayOfMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

export function isFullCalendarMonth(range: Range) {
  const start = parse(range.start); const end = parse(range.end);
  return start.getUTCDate() === 1 && start.getUTCFullYear() === end.getUTCFullYear() && start.getUTCMonth() === end.getUTCMonth() && end.getUTCDate() === lastDayOfMonth(end.getUTCFullYear(), end.getUTCMonth());
}

/** Number of whole calendar months the range covers exactly, or 0 when it starts or ends mid-month. */
export function wholeMonths(range: Range) {
  const start = parse(range.start); const end = parse(range.end);
  if (start.getUTCDate() !== 1 || end.getUTCDate() !== lastDayOfMonth(end.getUTCFullYear(), end.getUTCMonth())) return 0;
  return Math.max((end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth() + 1, 0);
}

/** The period before a report: the same number of complete calendar months for whole-month reports, else the same number of days. */
export function precedingRange(range: Range): Range {
  const start = parse(range.start); const months = wholeMonths(range);
  const end = new Date(start); end.setUTCDate(end.getUTCDate() - 1);
  if (months) return { start: iso(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - months, 1))), end: iso(end) };
  const first = new Date(start); first.setUTCDate(first.getUTCDate() - dayCount(range));
  return { start: iso(first), end: iso(end) };
}

/** Comparison used when a question asks about change without naming a period. */
export function defaultComparison(range: Range): { kind: 'previous_month' | 'previous_period' | 'custom'; custom?: Range } {
  const months = wholeMonths(range);
  if (months === 1) return { kind: 'previous_month' };
  return months > 1 ? { kind: 'custom', custom: precedingRange(range) } : { kind: 'previous_period' };
}

/** "Nov 1–30, 2026", "Oct 26 – Nov 1, 2026", "Dec 28, 2025 – Jan 3, 2026", "Nov 4, 2026". */
export function formatRange(range: Range) {
  const start = parse(range.start); const end = parse(range.end);
  const sm = SHORT[start.getUTCMonth()]; const em = SHORT[end.getUTCMonth()];
  if (range.start === range.end) return `${sm} ${start.getUTCDate()}, ${start.getUTCFullYear()}`;
  if (start.getUTCFullYear() !== end.getUTCFullYear()) return `${sm} ${start.getUTCDate()}, ${start.getUTCFullYear()} – ${em} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  if (sm === em) return `${sm} ${start.getUTCDate()}–${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  return `${sm} ${start.getUTCDate()} – ${em} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
}

export function describePeriod(range: Range) {
  if (isFullCalendarMonth(range)) { const start = parse(range.start); return `${MONTHS[start.getUTCMonth()]} ${start.getUTCFullYear()} (${formatRange(range)})`; }
  const days = dayCount(range); return `${formatRange(range)} (${days} day${days === 1 ? '' : 's'})`;
}

export function resolveComparison(range: Range, kind: ComparisonKind, custom?: Partial<Range>): ResolvedComparison | null {
  if (kind === 'none') return null;
  const start = parse(range.start); const end = parse(range.end);
  let result: Range;
  if (kind === 'previous_period') {
    const length = dayCount(range);
    const previousEnd = new Date(start); previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
    const previousStart = new Date(previousEnd); previousStart.setUTCDate(previousStart.getUTCDate() - length + 1);
    result = { start: iso(previousStart), end: iso(previousEnd) };
  } else if (kind === 'previous_month') {
    const year = start.getUTCMonth() === 0 ? start.getUTCFullYear() - 1 : start.getUTCFullYear();
    const month = (start.getUTCMonth() + 11) % 12;
    result = { start: iso(new Date(Date.UTC(year, month, 1))), end: iso(new Date(Date.UTC(year, month, lastDayOfMonth(year, month)))) };
  } else if (kind === 'previous_year') {
    const shift = (date: Date) => iso(new Date(Date.UTC(date.getUTCFullYear() - 1, date.getUTCMonth(), Math.min(date.getUTCDate(), lastDayOfMonth(date.getUTCFullYear() - 1, date.getUTCMonth())))));
    result = { start: shift(start), end: shift(end) };
  } else {
    if (!custom?.start || !custom?.end) throw new Error('A custom comparison needs comparison_start and comparison_end.');
    result = { start: custom.start, end: custom.end };
    // "November vs October" names the month before the report: that is the previous calendar month.
    if (isFullCalendarMonth(range)) { const before = precedingRange(range); if (before.start === result.start && before.end === result.end) kind = 'previous_month'; }
  }
  const days = dayCount(result);
  const before = precedingRange(range);
  const precedingMonths = kind === 'custom' && wholeMonths(range) > 1 && before.start === result.start && before.end === result.end ? wholeMonths(range) : 0;
  const base = {
    previous_period: `previous equivalent-length period, ${describePeriod(result)}`,
    previous_month: `previous calendar month, ${describePeriod(result)}`,
    previous_year: `same period one year earlier, ${describePeriod(result)}`,
    custom: precedingMonths ? `previous ${precedingMonths} calendar months, ${businessPeriod(result)} (${formatRange(result)})` : `custom comparison period, ${describePeriod(result)}`,
  }[kind];
  const lengthNote = days !== dayCount(range) ? ` — ${days} vs ${dayCount(range)} days, so totals are not like-for-like` : '';
  const shortLabel = { previous_period: 'vs prev. equal period', previous_month: 'vs prev. month', previous_year: 'YoY', custom: 'vs custom period' }[kind];
  return { kind, range: result, label: `${base}${lengthNote}`, shortLabel, days };
}

export type ComparisonPolicy = { requested: boolean; kind: Exclude<ComparisonKind, 'none' | 'custom'> | 'custom' | null; custom?: Range; reason: string };

/** Fills in the period when a question asks about change without naming one (whole months: complete calendar months). */
export function withDefaultComparison(policy: ComparisonPolicy, range: Range): ComparisonPolicy {
  if (policy.kind) return policy;
  const { kind, custom } = defaultComparison(range);
  const period = kind === 'previous_period' ? 'the previous period of equal length' : `the preceding complete calendar month${custom ? 's' : ''}`;
  return { requested: true, kind, custom, reason: `question asks about change; compared with ${period}` };
}

/**
 * Reads the user's question: comparisons are retrieved only when asked for (or
 * when a tool needs one to answer a change-based question). An explicitly
 * named comparison type wins over the model's choice.
 */
export function comparisonPolicy(prompt: string, range: Range): ComparisonPolicy {
  const text = prompt.toLowerCase();
  const target = relativeTarget(text);
  if (target) {
    const custom = target.before(range);
    if (dayCount(custom) === dayCount(range) && target.unit !== 'month') return { requested: true, kind: 'previous_period', reason: `question asks for the previous ${target.count} ${target.unit}s` };
    return { requested: true, kind: 'custom', custom, reason: `question asks for the previous ${target.count} ${target.unit}${target.count === 1 ? '' : 's'}` };
  }
  if (SAME_DATES_EARLIER.test(text) || namesYearBefore(text, range)) return { requested: true, kind: 'previous_year', reason: 'question asks for the same dates one year earlier' };
  if (/\b(yoy|year[- ]over[- ]year|last year|previous year|prior year|same (period|month|time) last year)\b/.test(text)) return { requested: true, kind: 'previous_year', reason: 'question asks for a year-over-year comparison' };
  if (/\b(mom|month[- ]over[- ]month|last month|previous month|prior month|previous calendar month|preceding month)\b/.test(text)) return { requested: true, kind: 'previous_month', reason: 'question asks for the previous calendar month' };
  if (/\b(compar\w*|vs\.?|versus|against|than)\b/.test(text)) {
    // The first named month that is not part of the reporting period itself.
    const start = parse(range.start);
    const end = parse(range.end);
    const monthRange = (year: number, month: number) => ({ start: iso(new Date(Date.UTC(year, month, 1))), end: iso(new Date(Date.UTC(year, month, lastDayOfMonth(year, month)))) });
    const overlaps = (candidate: Range) => candidate.start <= range.end && candidate.end >= range.start;
    for (const named of text.matchAll(/\b(january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+(\d{4}))?\b/g)) {
      const month = MONTHS.findIndex(name => name.toLowerCase() === named[1]);
      if (!named[2] && month === start.getUTCMonth()) continue;
      // A month inside a multi-month reporting period ("how did November compare…" over the
      // last 12 months) is a sub-period of the report, not a comparison period.
      if (named[2] ? overlaps(monthRange(Number(named[2]), month)) : [end.getUTCFullYear(), end.getUTCFullYear() - 1].some(year => overlaps(monthRange(year, month)))) continue;
      const year = named[2] ? Number(named[2]) : (month < start.getUTCMonth() ? start.getUTCFullYear() : start.getUTCFullYear() - 1);
      const custom = { start: iso(new Date(Date.UTC(year, month, 1))), end: iso(new Date(Date.UTC(year, month, lastDayOfMonth(year, month)))) };
      if (custom.start <= range.start && custom.end >= range.end) continue;
      return { requested: true, kind: 'custom', custom, reason: `question names ${MONTHS[month]} ${year} as the comparison` };
    }
  }
  if (EQUAL_LENGTH.test(text) || /\b(previous|prior|preceding) \d+ days\b/.test(text)) return { requested: true, kind: 'previous_period', reason: 'question asks for the previous equal-length period' };
  if (/\b(previous|prior|preceding|earlier) (?:(?:reporting|comparable) )?period\b/.test(text)) return { ...withDefaultComparison({ requested: true, kind: null, reason: '' }, range), reason: wholeMonths(range) ? `question asks for the previous period: the preceding complete calendar month${wholeMonths(range) > 1 ? 's' : ''}` : 'question asks for the previous period of equal length' };
  if (/\b(compar\w*|vs\.?|versus|change[sd]?|growth|grew|declin\w*|increas\w*|decreas\w*|drop(ped|s)?|improv\w*|worsen\w*|gain(ed|s)?|lost|loss|movement|moved|movers?)\b/.test(text)) return { requested: true, kind: null, reason: 'question asks about change' };
  return { requested: false, kind: null, reason: 'no comparison requested' };
}

const EQUAL_LENGTH = /\b(?:equal|equivalent|same|identical)[- ]+(?:in )?(?:length|duration|size)\b|\b(?:same|equal|equivalent) number of days\b|\bequivalent period\b/;
const SAME_DATES_EARLIER = /\bsame (?:period|months?|dates?|time|days|weeks?|quarter)\b[^.?!]*\b(?:(?:a|one) year (?:ago|earlier|before)|(?:last|previous|prior) year)\b|\b(?:a|one) year (?:ago|earlier|before)\b/;

/** "… compared with 2025" about a period in 2026. */
function namesYearBefore(text: string, range: Range) {
  const year = text.match(/\b(?:compar\w*\s+(?:it\s+)?(?:with|to|against)|vs\.?|versus|against|than|same (?:period|months?|dates?|time)\s+(?:in|of))\s+(?:in\s+)?(20\d{2})(?![-\d])/);
  return Boolean(year && Number(year[1]) === Number(range.start.slice(0, 4)) - 1);
}

const TARGET_RE = /\b(?:with|to|vs\.?|versus|against|than)\s+(?:in\s+)?(?:the\s+)?(?:last|past|previous|prior|preceding)\s+(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|thirty|sixty|ninety)\s+(?:(?:complete|completed|full|whole)\s+)?(?:calendar\s+)?(day|week|month)s?\b/;

/** A comparison target such as "compared with the previous three months", counted back from the start of the report. */
function relativeTarget(text: string) {
  if (!/\b(compar\w*|vs\.?|versus|against|than)\b/.test(text)) return null;
  const match = text.match(TARGET_RE);
  const count = match ? NUMBER_WORDS[match[1]] ?? Number(match[1]) : 0;
  if (!match || !count) return null;
  const unit = match[2] as 'day' | 'week' | 'month';
  const before = (range: Range): Range => {
    const start = parse(range.start); const end = new Date(start); end.setUTCDate(end.getUTCDate() - 1);
    if (unit === 'month' && start.getUTCDate() === 1) return { start: iso(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - count, 1))), end: iso(end) };
    const first = new Date(start); first.setUTCDate(first.getUTCDate() - count * (unit === 'day' ? 1 : unit === 'week' ? 7 : 30));
    return { start: iso(first), end: iso(end) };
  };
  return { phrase: match[0], count, unit, before };
}

/** The question without its relative comparison target, so that "with the previous three months" is not read as the reporting period. */
export function withoutComparisonTarget(prompt: string) {
  const text = prompt.toLowerCase(); const target = relativeTarget(text);
  return target ? text.replace(target.phrase, ' ') : prompt;
}

const NUMBER_WORDS: Record<string, number> = { thirty: 30, sixty: 60, ninety: 90, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16 };

/**
 * Relative month periods named in a question, resolved by code so the model
 * never has to work out dates: "last 12 complete calendar months", "past 6 months",
 * "last twelve full months". Months are complete calendar months ending with the
 * latest month whose final day is on or before `finalizedThrough` (GSC finalized data).
 * GSC keeps about 16 months, so N is capped at 16. Returns null when no such phrase is present.
 */
export function requestedMonthRange(prompt: string, finalizedThrough: string): { range: Range; months: number; reason: string } | null {
  const match = prompt.toLowerCase().match(/\b(?:last|past|previous|trailing)\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen)\s+(?:(?:complete|completed|full|whole)\s+)?(?:calendar\s+)?months?\b/);
  if (!match) return null;
  const months = Math.min(Number.isNaN(Number(match[1])) ? NUMBER_WORDS[match[1]] : Number(match[1]), 16);
  if (!months || months < 1) return null;
  const through = parse(finalizedThrough);
  // Last complete month: this month if finalized data reaches its last day, else the month before.
  const lastDay = new Date(Date.UTC(through.getUTCFullYear(), through.getUTCMonth() + 1, 0));
  const endMonth = lastDay.getTime() === through.getTime() ? new Date(Date.UTC(through.getUTCFullYear(), through.getUTCMonth(), 1)) : new Date(Date.UTC(through.getUTCFullYear(), through.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(endMonth.getUTCFullYear(), endMonth.getUTCMonth() + 1, 0));
  const start = new Date(Date.UTC(endMonth.getUTCFullYear(), endMonth.getUTCMonth() - (months - 1), 1));
  const range = { start: iso(start), end: iso(end) };
  return { range, months, reason: `the question asks for the last ${months} complete calendar month${months === 1 ? '' : 's'} (${formatRange(range)}; GSC data is finalized through ${finalizedThrough})` };
}

/** Business label: "November 2026", "September – November 2026", "Dec 2025 – Nov 2026"; other ranges as dates. */
export function businessPeriod(range: Range) {
  const start = parse(range.start); const end = parse(range.end);
  const startsMonth = start.getUTCDate() === 1;
  const endsMonth = end.getUTCDate() === lastDayOfMonth(end.getUTCFullYear(), end.getUTCMonth());
  if (!startsMonth || !endsMonth) return formatRange(range);
  const sy = start.getUTCFullYear(); const ey = end.getUTCFullYear();
  if (sy === ey && start.getUTCMonth() === end.getUTCMonth()) return `${MONTHS[start.getUTCMonth()]} ${sy}`;
  if (sy === ey) return `${MONTHS[start.getUTCMonth()]} – ${MONTHS[end.getUTCMonth()]} ${sy}`;
  return `${SHORT[start.getUTCMonth()]} ${sy} – ${SHORT[end.getUTCMonth()]} ${ey}`;
}
