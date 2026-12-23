import { COUNTRY_CODES, countryName, countryNameIndex } from './country-names';
import { comparisonPolicy, dayCount, withDefaultComparison, describePeriod, formatRange, mondayOf, previousCompleteMonth, requestedMonthRange, wholeMonths, withoutComparisonTarget, type ComparisonPolicy, type Range } from './reporting-periods';
import { DEFAULT_CLIENT_ID, loadClientConfig, type ClientConfig } from './client-config';

/**
 * Deterministic interpretation of an Ask AI question. Everything a question can
 * specify in plain language — client, source, period, comparison, entity, metrics,
 * filters, sorting, result count, granularity and answer layout — is resolved here
 * by code, before Claude is involved. Claude's tool calls are then constrained to
 * this interpretation (see applyIntentToToolInput), so a "top 10 non-branded
 * keywords by impressions" request cannot become 100 keywords sorted by clicks.
 */

export type MetricName = 'clicks' | 'impressions' | 'ctr' | 'position';
export type SourceId = 'gsc' | 'semrush' | 'ga4' | 'bing';
export type Entity = 'keywords' | 'pages' | 'device' | 'country' | 'searchAppearance' | 'trend' | 'overview';
export type AnswerKind = 'metric' | 'summary' | 'ranking' | 'comparison' | 'history' | 'breakdown' | 'distribution' | 'report' | 'unavailable';
export type SortSpec = { metric: MetricName | 'click_change' | 'position_change'; direction: 'asc' | 'desc'; explicit: boolean };
export type IntentFilters = {
  brand: 'branded' | 'non_branded' | null;
  queryContains: string[]; queryExcludes: string[]; pageContains: string | null;
  positionMin: number | null; positionMax: number | null;
  device: 'mobile' | 'desktop' | 'tablet' | null; country: { code: string; name: string } | null;
  minClicks: number | null; maxClicks: number | null; minImpressions: number | null; maxImpressions: number | null; minCtr: number | null; maxCtr: number | null;
  /** "High impressions but low CTR": thresholds are calculated from the retrieved rows (lib/low-ctr.ts). */
  highImpressionsLowCtr: boolean;
};
export type SourcePlan = {
  selected: SourceId[]; explicit: boolean; reason: string;
  unavailable: { id: SourceId; label: string; reason: string }[];
  notes: string[];
  /** Stored Semrush snapshot to read: the reporting month, or the latest one when the question asks for it. */
  semrushSnapshot: 'period' | 'latest';
  /** Connected sources without data for the requested period, stated to the user (never replaced by another period). */
  periodGaps: string[];
};
/** What stopped a question from being answered as asked. The wording never blames the user for a limit of the application. */
export type AskIssue = { kind: 'ambiguous' | 'unsupported' | 'invalid_period' | 'period_unavailable' | 'source_unavailable'; suggestions: string[] };
export type QueryIntent = {
  client: { id: string; name: string; explicit: boolean };
  sources: SourcePlan;
  period: { range: Range; label: string; basis: 'question' | 'conversation' | 'default'; reason: string; partial: boolean; /** The full period asked for, when only part of it has final data. */ requested?: Range };
  comparison: ComparisonPolicy;
  entity: Entity; metrics: MetricName[]; sort: SortSpec; limit: number | null;
  filters: IntentFilters; granularity: 'day' | 'week' | 'month' | null;
  answerKind: AnswerKind; wantsDistribution: boolean;
  /** Gainers and losers both requested ("top 20 that gained and top 20 that lost clicks"). */
  bothDirections: boolean;
  clarification: string | null;
  /** Why the question cannot be answered as asked, for the conversational message (see AskIssue). */
  issue: AskIssue | null;
  /** Defaults chosen for a question that left something open, e.g. the ranking metric. Shown with the answer. */
  assumption: string | null;
  /** Business-language description of what was asked, e.g. "Top 10 non-branded keywords by impressions". */
  description: string;
};

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const METRIC_WORDS: [MetricName, RegExp][] = [['impressions', /impressions?|visibility/], ['ctr', /ctr|click[- ]through(?: rate)?/], ['position', /(?:average\s+)?positions?|rankings?|rank/], ['clicks', /clicks?|traffic/]];
const SOURCE_LABEL: Record<SourceId, string> = { gsc: 'Google Search Console', semrush: 'Semrush', ga4: 'Google Analytics 4', bing: 'Bing Webmaster Tools' };

const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (value: string, days: number) => { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return iso(date); };
/** Today, derived from the finalized-data date so that both always agree. */
const todayFrom = (finalizedThrough: string) => addDays(finalizedThrough, Math.max(Number(process.env.GSC_REPORTING_LAG_DAYS ?? 3) || 0, 0));

const ABBREVIATIONS: [RegExp, string][] = [
  [/\bkey[\s-]words?\b|\bkw'?s?\b|\bkwds?\b|\bkeywor[ds]\b|\bkeywrods?\b|\bkeywrds?\b|\bkeyowrds?\b|\bkewords?\b|\bkeywrod?s\b/gi, 'keywords'],
  [/\bavg\.?(?=\s)/gi, 'average'], [/\bpos\b\.?/gi, 'position'], [/\b(?:imps?|impr|imprs|impress|impresions?|impressons?)\b/gi, 'impressions'], [/\bclciks?\b|\bcliks?\b/gi, 'clicks'],
  [/\bprev\b\.?/gi, 'previous'], [/\bwks\b/gi, 'weeks'], [/\bwk\b/gi, 'week'], [/\b(?:mths|mnths)\b/gi, 'months'], [/\b(?:mth|mnth)\b/gi, 'month'], [/\bqtr\b/gi, 'quarter'], [/\bperf\b/gi, 'performance'],
  [/\b(?:last|past)\s*(\d{1,3})\s*d\b/gi, 'last $1 days'], [/\bl(7|14|28|30|90)d\b/gi, 'last $1 days'], [/\b(last|past|previous)\s+(?:a\s+)?couple\s+(?:of\s+)?/gi, '$1 two '], [/\b(last|past|previous)\s+few\s+/gi, '$1 three '], [/\b(last|past|previous)\s+fortnight\b/gi, '$1 14 days'],
];
/** Common abbreviations and misspellings in their full form; quoted text (a literal keyword) is left alone. */
export function normalizeQuestion(prompt: string) {
  return prompt.split(/(["“][^"“”]*["”])/).map((part, index) => index % 2 ? part : ABBREVIATIONS.reduce((text, [pattern, full]) => text.replace(pattern, full), part)).join('');
}
const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day));
const parse = (value: string) => new Date(`${value}T00:00:00Z`);
const monthIndex = (word: string) => MONTHS.findIndex(name => name.startsWith(word.slice(0, 3).toLowerCase()));
const toNumber = (raw: string) => { const text = raw.toLowerCase().replace(/,/g, ''); const k = /k$/.test(text) ? 1000 : /m$/.test(text) ? 1_000_000 : 1; const value = NUMBER_WORDS[text] ?? Number(text.replace(/[km]$/, '')); return Number.isFinite(value) ? value * k : NaN; };
const monthRange = (year: number, month: number): Range => ({ start: iso(utc(year, month, 1)), end: iso(utc(year, month + 1, 0)) });

export { previousCompleteMonth };

/** Something to compare a whole month range with, once the range itself is set aside. */
const COMPARISON_TARGET = /\b(?:previous|prior|preceding|last|earlier) (?:(?:calendar|reporting|equivalent|comparable|equal[- ]length) )*(?:period|months?|years?|quarters?|weeks?|days?)\b|\byoy\b|\byear[- ]over[- ]year\b|\bmonth[- ]over[- ]month\b|\bsame (?:period|months?|dates?|time)\b|\byear (?:ago|earlier|before)\b|\b(?:equal|equivalent|same)[- ](?:length|number)\b|\b(?:compar\w*\s+(?:with|to|against)|vs\.?|versus|against|than)\s+(?:in\s+)?20\d{2}\b|\b(?:desktop|mobile|tablet|non-?branded|branded)\b[^.?!]*\b(?:and|with|to|vs\.?|versus|against)\b[^.?!]*\b(?:desktop|mobile|tablet|non-?branded|branded)\b/;

/**
 * Years for months named without one: the year of the month named with it ("October vs November 2025"),
 * otherwise the latest one that has finalized data.
 */
function withYears<T extends { month: number; year: number | null }>(items: T[], finalizedThrough: string): (Omit<T, 'year'> & { year: number })[] {
  const current = Number(finalizedThrough.slice(0, 4));
  const future = (year: number, month: number) => iso(utc(year, month, 1)) > finalizedThrough;
  const known = items.find(item => item.year !== null);
  return items.map(item => {
    if (item.year !== null) return { ...item, year: item.year };
    let year = known?.year ?? current;
    if (known && item.month === known.month) year = future(year + 1, item.month) ? year - 1 : year + 1; // "November vs November 2025"
    else if (known && item.month - known.month > 6) year -= 1; // "December vs January 2026"
    if (future(year, item.month)) year -= 1;
    return { ...item, year };
  });
}

type MonthSpan = { text: string; range: Range; startMonth: number; year: number; ambiguous: boolean };
/** Month-to-month ranges, with optional days and years; a range may cross a year end. */
function monthSpans(text: string, finalizedThrough: string): MonthSpan[] {
  const part = `(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?)?${MONTH_RE}(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d))?(?:,?\\s+(\\d{4}))?`;
  const spans: MonthSpan[] = [];
  const add = (match: RegExpMatchArray, connector: string, groups: (string | undefined)[]) => {
    const [before1, name1, after1, year1, before2, name2, after2, year2] = groups;
    // "Top 10 September to November keywords": a number before the first month is a day only when both months have one.
    const day1 = after1 ?? (before2 ? before1 : undefined); const day2 = after2 ?? (before1 ? before2 : undefined);
    const m1 = monthIndex(name1!); const m2 = monthIndex(name2!);
    let y2 = year2 ? Number(year2) : year1 ? Number(year1) + (m2 < m1 ? 1 : 0) : Number(finalizedThrough.slice(0, 4));
    if (!year1 && !year2 && iso(utc(y2, m2, 1)) > finalizedThrough) y2 -= 1;
    const y1 = year1 ? Number(year1) : m1 <= m2 ? y2 : y2 - 1;
    const lastDay = utc(y2, m2 + 1, 0).getUTCDate();
    const range = { start: iso(utc(y1, m1, Math.min(Math.max(Number(day1 ?? 1), 1), utc(y1, m1 + 1, 0).getUTCDate()))), end: iso(utc(y2, m2, Math.min(Math.max(Number(day2 ?? lastDay), 1), lastDay))) };
    if (range.start > range.end) return;
    const phrase = day1 || !before1 ? match[0] : match[0].replace(/^\d{1,2}(?:st|nd|rd|th)?\s+/, '');
    spans.push({ text: phrase, range, startMonth: m1, year: y1, ambiguous: !day1 && !day2 && /^(?:to|and|-|–|—)$/.test(connector) });
  };
  for (const match of text.matchAll(new RegExp(`\\b${part}\\s*(\\bto\\b|\\bup to\\b|\\bthrough\\b|\\bthru\\b|\\buntil\\b|\\btill?\\b|-|–|—)\\s*(?:the\\s+)?(?:end of\\s+)?${part}\\b`, 'g'))) add(match, match[5], [...match.slice(1, 5), ...match.slice(6, 10)]);
  if (!spans.length) for (const match of text.matchAll(new RegExp(`\\bbetween\\s+${part}\\s+(and)\\s+${part}\\b`, 'g'))) add(match, match[5], [...match.slice(1, 5), ...match.slice(6, 10)]);
  if (!spans.length) for (const match of text.matchAll(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:to|through|until|-|–|—)\\s*(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4}))?`, 'g'))) add(match, 'days', [undefined, match[1], match[2], match[4], undefined, match[1], match[3], match[4]]);
  return spans;
}

type PeriodResult = { range: Range; reason: string; consumed: RegExp[]; comparison?: Range; clipped?: boolean; requested?: Range; invalid?: string };

const validDate = (value: string) => { const date = new Date(`${value}T00:00:00Z`); return Number.isFinite(date.getTime()) && iso(date) === value; };
/** "12/10/2026 to 12/16/2026" in ISO form when only one reading is possible, else null. */
function slashDates(text: string): { dates: string[]; ambiguous: string | null } {
  const found = [...text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/g)];
  // One unambiguous date ("12/16/2026") settles the order used for the others.
  const dayFirst = found.some(match => Number(match[1]) > 12); const monthFirst = found.some(match => Number(match[2]) > 12);
  const open = found.find(match => match[1] !== match[2]);
  if (found.length && !dayFirst && !monthFirst && open) return { dates: [], ambiguous: open[0] };
  return { dates: found.map(match => { const [day, month] = dayFirst ? [match[1], match[2]] : [match[2], match[1]]; return `${match[3]}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`; }), ambiguous: null };
}

/** Reporting period named in the question, resolved against the finalized-data date. */
export function resolvePeriod(prompt: string, finalizedThrough: string): PeriodResult | null {
  // "… compared with the previous three months" names what to compare with, not the reporting period.
  const asked = prompt;
  prompt = withoutComparisonTarget(prompt);
  const hasTarget = prompt !== asked;
  const text = prompt.toLowerCase();
  const through = parse(finalizedThrough);
  let clipped = false;
  let requested: Range | undefined;
  // A period that starts after the finalized data is kept as asked, so the answer can say it is not available yet.
  const clip = (range: Range): Range => { if (range.end <= finalizedThrough || range.start > finalizedThrough) return range; clipped = true; requested = range; return { start: range.start, end: finalizedThrough }; };
  const today = todayFrom(finalizedThrough);
  const result = resolveRaw();
  return result ? { ...result, clipped, ...(requested ? { requested } : {}) } : null;
  function resolveRaw(): PeriodResult | null {

  const isoDates = [...text.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map(match => match[1]);
  const slashed = slashDates(text);
  if (slashed.ambiguous) return { range: previousCompleteMonth(finalizedThrough), reason: '', consumed: [], invalid: `I can't tell which date ${slashed.ambiguous} is, because it could be read as month/day or day/month. Please write the month as a word.` };
  const dates = isoDates.length ? isoDates : slashed.dates;
  const consumedDates = [/\d{4}-\d{2}-\d{2}/g, /\b\d{1,2}[/.]\d{1,2}[/.]\d{4}\b/g];
  const impossible = dates.find(date => !validDate(date));
  if (impossible) return { range: previousCompleteMonth(finalizedThrough), reason: '', consumed: consumedDates, invalid: `${impossible} is not a date in the calendar. Please check the date range.` };
  if (dates.length >= 2 && dates[0] > dates[1]) return { range: { start: dates[1], end: dates[0] }, reason: '', consumed: consumedDates, invalid: `The start date (${formatRange({ start: dates[0], end: dates[0] })}) is after the end date (${formatRange({ start: dates[1], end: dates[1] })}).` };
  if (dates.length >= 2) return { range: clip({ start: dates[0], end: dates[1] }), reason: `dates given in the question`, consumed: consumedDates };
  if (dates.length === 1) return { range: clip({ start: dates[0], end: /\b(?:since|from|after|starting)\s+\d/.test(text) ? today : dates[0] }), reason: 'date given in the question', consumed: consumedDates };
  // "December 31 February" style impossible days, e.g. "November 31".
  for (const match of text.matchAll(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?!\\s+(?:keywords?|quer|pages?|terms?|urls?|countries))`, 'g'))) {
    if (Number(match[2]) > utc(2024, monthIndex(match[1]) + 1, 0).getUTCDate() || Number(match[2]) < 1) return { range: previousCompleteMonth(finalizedThrough), reason: '', consumed: [], invalid: `${match[0].replace(/^./, c => c.toUpperCase())} is not a date in the calendar. Please check the date range.` };
  }

  const months = requestedMonthRange(prompt, finalizedThrough);
  if (months) return { range: months.range, reason: `last ${months.months} complete calendar month${months.months === 1 ? '' : 's'}`, consumed: [/\b(?:last|past|previous|trailing)\s+\S+\s+(?:(?:complete|completed|full|whole)\s+)?(?:calendar\s+)?months?\b/g] };

  const days = text.match(/\b(?:last|past|previous|trailing)\s+(\d{1,3}|seven|fourteen|thirty|ninety|sixty)\s+days?\b/);
  if (days) {
    const count = Math.min(toNumber(days[1]) || 30, 486);
    const start = new Date(through); start.setUTCDate(start.getUTCDate() - count + 1);
    return { range: { start: iso(start), end: finalizedThrough }, reason: `last ${count} days of finalized data`, consumed: [/\b(?:last|past|previous|trailing)\s+\S+\s+days?\b/g] };
  }
  const weeks = text.match(/\b(?:last|past|previous|trailing)\s+(\d{1,2}|two|three|four|six|eight|twelve)\s+weeks?\b/);
  if (weeks) {
    const count = Math.min(toNumber(weeks[1]) || 4, 52);
    const start = new Date(through); start.setUTCDate(start.getUTCDate() - count * 7 + 1);
    return { range: { start: iso(start), end: finalizedThrough }, reason: `last ${count} weeks of finalized data`, consumed: [/\b(?:last|past|previous|trailing)\s+\S+\s+weeks?\b/g] };
  }
  // Calendar weeks run Monday to Sunday. "This week vs last week" is about this week; the comparison is read separately.
  const calendar = calendarPeriod(text, today);
  if (calendar) return { range: clip(calendar.range), reason: calendar.reason, consumed: calendar.consumed };
  if (/\b(year[- ]to[- ]date|ytd|this year)\b/.test(text)) return { range: { start: `${finalizedThrough.slice(0, 4)}-01-01`, end: finalizedThrough }, reason: 'year to date', consumed: [/\b(year[- ]to[- ]date|ytd|this year)\b/g] };

  const comparing = /\b(compar\w*|vs\.?|versus|against)\b/.test(text);
  const quarters = [...text.matchAll(/\bq([1-4])(?:\s+(\d{4}))?\b/g)];
  if (quarters.length >= 2 && comparing) {
    const items = withYears(quarters.map(match => ({ month: (Number(match[1]) - 1) * 3, year: match[2] ? Number(match[2]) : null })), finalizedThrough);
    const ranges = items.map(item => ({ start: iso(utc(item.year, item.month, 1)), end: iso(utc(item.year, item.month + 3, 0)) })).sort((a, b) => a.start.localeCompare(b.start));
    return { range: clip(ranges[ranges.length - 1]), comparison: ranges[0], reason: 'quarters named in the question', consumed: [/\bq[1-4](?:\s+\d{4})?\b/g] };
  }
  const quarter = text.match(/\b(?:q([1-4])(?:\s+(\d{4}))?|(last|previous) quarter)\b/);
  if (quarter) {
    let year = quarter[2] ? Number(quarter[2]) : through.getUTCFullYear(); let q: number;
    if (quarter[3]) { const current = Math.floor(through.getUTCMonth() / 3); q = current === 0 ? 4 : current; if (current === 0) year -= 1; }
    else { q = Number(quarter[1]); if (!quarter[2] && utc(year, q * 3, 0) > through) year -= 1; }
    return { range: clip({ start: iso(utc(year, (q - 1) * 3, 1)), end: iso(utc(year, q * 3, 0)) }), reason: `Q${q} ${year}`, consumed: [/\bq[1-4](?:\s+\d{4})?\b|\b(?:last|previous) quarter\b/g] };
  }

  if (/\b(?:this|current) quarter\b|\bquarter[- ]to[- ]date\b|\bqtd\b/.test(text)) {
    const now = parse(today); const month = Math.floor(now.getUTCMonth() / 3) * 3;
    return { range: clip({ start: iso(utc(now.getUTCFullYear(), month, 1)), end: iso(utc(now.getUTCFullYear(), month + 3, 0)) }), reason: 'current quarter', consumed: [/\b(?:this|current) quarter\b|\bquarter[- ]to[- ]date\b|\bqtd\b/g] };
  }

  // Month ranges: "September to November 2026", "Sep 5 – Nov 10", "between June and August" — one period each.
  const spans = monthSpans(text, finalizedThrough);
  if (spans.length) {
    const others = [...spans.reduce((rest, span) => rest.replace(span.text, ' '), text).matchAll(new RegExp(`\\b${MONTH_RE}(?:\\s+(\\d{4}))?\\b`, 'g'))].filter(match => match[1] !== 'may' || match[2]);
    const consumed = [...spans.map(span => new RegExp(span.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')), new RegExp(`\\b${MONTH_RE}(?:\\s+\\d{4})?\\b`, 'g')];
    const title = (value: string) => value.replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(To|Through|Until|And|Between|From)\b/g, word => word.toLowerCase());
    // "Compare October to November" compares two months; with anything else to compare with, it is a range.
    const twoMonths = comparing && spans.length === 1 && !others.length && spans[0].ambiguous && !hasTarget && !COMPARED_WITH_RANGE.test(text) && !COMPARISON_TARGET.test(text.replace(spans[0].text, ' '));
    if (!twoMonths) {
      const singles = withYears([...spans.map(span => ({ month: span.startMonth, year: span.year })), ...others.map(match => ({ month: monthIndex(match[1]), year: match[2] ? Number(match[2]) : null }))], finalizedThrough).slice(spans.length);
      const items = [...spans.map(span => ({ range: span.range, text: span.text })), ...singles.map((item, index) => ({ range: monthRange(item.year, item.month), text: others[index][0] }))].sort((a, b) => a.range.start.localeCompare(b.range.start));
      const last = items[items.length - 1];
      if (items.length >= 2 && comparing) return { range: clip(last.range), comparison: items[0].range, reason: `${title(items[0].text)} and ${title(last.text)} named in the question`, consumed };
      return { range: clip(spans[0].range), reason: `${title(spans[0].text)} named in the question`, consumed };
    }
  }

  // One day or an open range: "on December 10", "10th December 2026", "since December 1".
  const day = singleDay(text, finalizedThrough);
  if (day) {
    const open = /\b(?:since|from|after|starting)\s+(?:the\s+)?$/.test(text.slice(0, day.index));
    return { range: clip({ start: day.date, end: open ? today : day.date }), reason: open ? `since ${formatRange({ start: day.date, end: day.date })}` : 'date named in the question', consumed: [new RegExp(day.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')] };
  }

  // Named months: "November", "Nov 2026", "October and November", "October vs November".
  const named = [...text.matchAll(new RegExp(`\\b${MONTH_RE}(?:\\s+(\\d{4}))?\\b`, 'g'))]
    .filter(match => !(match[1] === 'may' && !/\bmay\s+\d{4}\b|\bin may\b|\bfor may\b|\bmay (?:and|vs|to)\b/.test(text)))
    .map(match => ({ month: monthIndex(match[1]), year: match[2] ? Number(match[2]) : null, text: match[0].replace(/^./, c => c.toUpperCase()) }));
  if (named.length) {
    const ranges = withYears(named, finalizedThrough).map(item => monthRange(item.year, item.month)).sort((a, b) => a.start.localeCompare(b.start));
    const consumed = [new RegExp(`\\b${MONTH_RE}(?:\\s+\\d{4})?\\b`, 'g')];
    if (ranges.length >= 2 && comparing) return { range: clip(ranges[ranges.length - 1]), comparison: ranges[0], reason: `${named.map(item => item.text).join(' and ')} named in the question`, consumed };
    if (ranges.length >= 2 && /\b(through|to|until|and|-|–)\b/.test(text)) return { range: clip({ start: ranges[0].start, end: ranges[ranges.length - 1].end }), reason: `${named.map(item => item.text).join(' to ')} named in the question`, consumed };
    return { range: clip(ranges[0]), reason: `${named[0].text} named in the question`, consumed };
  }
  if (/\bpast (calendar )?month\b/.test(text)) return { range: previousCompleteMonth(finalizedThrough), reason: 'last complete calendar month', consumed: [/\bpast (calendar )?month\b/g] };
  if (/\b(last|previous|prior) (calendar )?month\b/.test(text) && !/\b(than|vs\.?|versus|compared (?:to|with)|against)\s+(?:the\s+)?(last|previous|prior) (calendar )?month\b/.test(text)) return { range: previousCompleteMonth(finalizedThrough), reason: 'last complete calendar month', consumed: [/\b(last|previous|prior) (calendar )?month\b/g] };
  return null;
  }
}

const THAN_PERIOD = (period: string) => new RegExp(`\\b(?:than|vs\\.?|versus|with|to|against|and)\\s+(?:the\\s+)?(?:${period})\\b`);
/** Periods relative to today: this/last week, today, yesterday, this month, last year. */
function calendarPeriod(text: string, today: string): { range: Range; reason: string; consumed: RegExp[] } | null {
  const comparing = /\b(compar\w*|vs\.?|versus|against|than)\b/.test(text);
  const monday = mondayOf(today);
  const thisWeek = /\b(?:this|current)\s+(?:calendar\s+)?week\b|\bweek[- ]to[- ]date\b|\bwtd\b/;
  const lastWeek = /\b(?:last|past|previous|prior|preceding)\s+(?:(?:complete|completed|full|whole|calendar)\s+)*week\b/;
  if (thisWeek.test(text)) return { range: { start: monday, end: addDays(monday, 6) }, reason: 'current calendar week (Monday to Sunday)', consumed: [new RegExp(thisWeek.source, 'g')] };
  // "November compared with the previous week" names a comparison, not the reporting period.
  if (lastWeek.test(text) && !(comparing && /\b(?:previous|prior|preceding)\s+week\b/.test(text) && !/\b(?:last|past)\s+week\b/.test(text))) return { range: { start: addDays(monday, -7), end: addDays(monday, -1) }, reason: 'last complete calendar week (Monday to Sunday)', consumed: [/\b(?:last|past)\s+(?:(?:complete|completed|full|whole|calendar)\s+)*week\b/g] };
  if (/\bday before yesterday\b/.test(text)) return { range: { start: addDays(today, -2), end: addDays(today, -2) }, reason: 'day before yesterday', consumed: [/\bday before yesterday\b/g] };
  if (/\byesterday\b/.test(text) && !THAN_PERIOD('yesterday').test(text)) return { range: { start: addDays(today, -1), end: addDays(today, -1) }, reason: 'yesterday', consumed: [/\byesterday\b/g] };
  if (/\btoday\b/.test(text) && !/\b(?:to|until|till|through|up to|and)\s+today\b/.test(text)) return { range: { start: today, end: today }, reason: 'today', consumed: [/\btoday\b/g] };
  const now = new Date(`${today}T00:00:00Z`);
  if (/\b(?:last|previous) (?:calendar )?year\b/.test(text) && !comparing && !/\b(?:same|chang\w*|gr[eo]w\w*|increas\w*|decreas\w*|declin\w*|drop\w*|gain\w*|lost|from|over|yoy|year[- ]over[- ]year)\b/.test(text)) return { range: { start: `${now.getUTCFullYear() - 1}-01-01`, end: `${now.getUTCFullYear() - 1}-12-31` }, reason: 'last calendar year', consumed: [/\b(?:last|previous) (?:calendar )?year\b/g] };
  if (/\b(?:this|current)\s+(?:calendar\s+)?month\b|\bmonth[- ]to[- ]date\b|\bmtd\b/.test(text)) return { range: { start: iso(utc(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: iso(utc(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)) }, reason: 'current calendar month', consumed: [/\b(?:this|current)\s+(?:calendar\s+)?month\b|\bmonth[- ]to[- ]date\b|\bmtd\b/g] };
  return null;
}

/** A single named day; a number before a month is a day only when written as one ("on 10 December", "10th December"). */
function singleDay(text: string, finalizedThrough: string): { date: string; text: string; index: number } | null {
  const after = text.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4}))?(?!\\s+(?:keywords?|quer|pages?|terms?|urls?|countries))`));
  const before = after ? null : text.match(new RegExp(`\\b(?:(?:on|for|since|from)\\s+(?:the\\s+)?(\\d{1,2})|(\\d{1,2})(?:st|nd|rd|th))\\s+(?:of\\s+)?${MONTH_RE}(?:,?\\s+(\\d{4}))?\\b`));
  const match = after ?? before;
  if (!match) return null;
  const [month, day, year] = after ? [after[1], after[2], after[3]] : [before![3], before![1] ?? before![2], before![4]];
  const make = (value: number) => iso(utc(value, monthIndex(month), Number(day)));
  const phrase = after ? match[0] : match[0].replace(/^(?:on|for|since|from)\s+(?:the\s+)?/, '');
  const index = (match.index ?? 0) + match[0].length - phrase.length;
  if (year) return { date: make(Number(year)), text: phrase, index };
  const current = make(Number(finalizedThrough.slice(0, 4)));
  // Without a year: the latest such day, allowing for the last few days that are not finalized yet.
  return { date: current > todayFrom(finalizedThrough) ? make(Number(finalizedThrough.slice(0, 4)) - 1) : current, text: phrase, index };
}

function detectSources(text: string, client: ClientConfig): SourcePlan {
  const requested: SourceId[] = [];
  if (/\b(gsc|search console|google search)\b/.test(text)) requested.push('gsc');
  if (/\bsemrush\b/.test(text)) requested.push('semrush');
  if (/\b(ga4|google analytics|sessions?|conversions?|engagement rate|bounce rate|users)\b/.test(text)) requested.push('ga4');
  if (/\bbing\b/.test(text)) requested.push('bing');
  const marketing = /\b(overall|whole|all|total|combined)\b.*\b(marketing|digital|channel)s?\b.*\bperformance\b|\bmarketing performance\b|\ball (?:available )?sources\b/.test(text);
  let reason: string; let wanted: SourceId[];
  if (requested.length) { wanted = requested; reason = 'named in the question'; }
  else if (marketing) { wanted = ['gsc', 'semrush', 'ga4']; reason = 'overall marketing performance uses every relevant source that is available'; }
  else if (/\b(search volume|keyword difficulty|\bkd\b|cpc|competitors?|estimated traffic|traffic cost|domain rank|authority score|backlinks?|serp features?)\b/.test(text)) { wanted = ['semrush']; reason = 'Semrush metrics requested'; }
  else { wanted = ['gsc']; reason = 'search performance questions use Google Search Console by default'; }
  const status = (id: SourceId) => client.sources[id]?.status ?? 'not_connected';
  const unavailable = wanted.filter(id => status(id) === 'not_connected').map(id => ({ id, label: client.sources[id]?.label ?? SOURCE_LABEL[id], reason: `${client.sources[id]?.label ?? SOURCE_LABEL[id]} is not connected for ${client.name}` }));
  const selected = wanted.filter(id => status(id) !== 'not_connected');
  const notes: string[] = [];
  if (selected.includes('semrush')) notes.push('Semrush figures come from the stored Semrush snapshots (estimates); live Semrush retrieval is not used.');
  if (selected.includes('gsc') && selected.includes('semrush')) notes.push('Search Console clicks are measured; Semrush traffic is an estimate. They are shown side by side and never added together.');
  const semrushSnapshot = selected.includes('semrush') && /\b(latest|current|most recent|newest)\b/.test(text) ? 'latest' : 'period';
  return { selected, explicit: requested.length > 0, reason, unavailable, notes, semrushSnapshot, periodGaps: [] };
}

/** "high impressions but low CTR", "low CTR despite many impressions" (either order, within one sentence). */
const HIGH_IMPRESSIONS = '(?:high|higher|highest|many|most|lots of|large|strong)\\s+(?:number of\\s+)?(?:impressions?|visibility)';
const LOW_CTR = '(?:low|lower|lowest|poor|weak|bad)\\s+(?:ctrs?|click[- ]through(?: rates?)?)';
const LOW_CTR_OPPORTUNITY = new RegExp(`\\b${HIGH_IMPRESSIONS}\\b[^.?!]*\\b${LOW_CTR}\\b|\\b${LOW_CTR}\\b[^.?!]*\\b${HIGH_IMPRESSIONS}\\b`);

function detectEntity(text: string): Entity {
  if (/\bsearch appearance|rich results?\b/.test(text)) return 'searchAppearance';
  if (/\b(by|per|across|each|split by|breakdown by)\s+(device|devices|device type)\b|\bdevice (?:split|mix|breakdown|performance)\b|\bmobile (?:vs\.?|versus|and) desktop\b/.test(text)) return 'device';
  if (/\b(by|per|across|each|split by|breakdown by)\s+(country|countries|market|markets|region|regions)\b|\b(?:top\s+\S+\s+)?(countries|markets)\b/.test(text)) return 'country';
  if (/\b(keywords?|quer(?:y|ies)|search terms?|terms)\b/.test(text)) return 'keywords';
  if (/\b(landing pages?|pages|page performance|urls?|articles?|blog posts?)\b/.test(text) || /\bpage\b(?!\s+(?:one|two|three|1|2|3)\b)/.test(text)) return 'pages';
  if (/\b(trend|over time|history|historical|monthly|weekly|daily|each month|by month|per month|month by month|month[- ]over[- ]month|last \S+ (?:complete )?(?:calendar )?months)\b/.test(text)) return 'trend';
  return 'overview';
}

function detectSort(text: string, entity: Entity): SortSpec {
  // Ranked by impressions among the low-CTR rows, so the largest missed audience comes first.
  if (LOW_CTR_OPPORTUNITY.test(text)) return { metric: 'impressions', direction: 'desc', explicit: true };
  const metricOf = (word: string): MetricName | null => METRIC_WORDS.find(([, re]) => new RegExp(`^(?:${re.source})$`).test(word.trim()))?.[0] ?? null;
  const words = '(impressions?|visibility|ctr|click[- ]through(?: rate)?|(?:average\\s+)?positions?|rankings?|clicks?|traffic)';
  if (/\b(gain(?:ed|ing)?|lost|losing|los(?:e|es)|declin\w*|drop\w*|grew|growth|increas\w*|decreas\w*|biggest (?:gains?|loss(?:es)?|changes?))\b.*\bclicks?\b|\bclicks?\b.*\b(gain(?:ed)?|lost|declin\w*|drop\w*)\b/.test(text)) {
    const losing = /\b(lost|losing|los(?:e|es)|declin\w*|drop\w*|decreas\w*|loss)\b/.test(text) && !/\bgain/.test(text);
    return { metric: 'click_change', direction: losing ? 'asc' : 'desc', explicit: true };
  }
  const patterns: [RegExp, 'desc' | 'asc' | 'best' | 'worst'][] = [
    [new RegExp(`\\b(?:sorted|ranked|ordered|sort|rank|order)\\s+by\\s+(?:the\\s+)?(?:highest\\s+|most\\s+)?${words}`), 'desc'],
    [new RegExp(`\\b(?:most|more|highest|higher|largest|biggest|greatest|top|max(?:imum)?)\\s+(?:number\\s+of\\s+)?${words}`), 'desc'],
    [new RegExp(`\\b(?:lowest|lower|least|fewest|fewer|smallest|minimum)\\s+(?:number\\s+of\\s+)?${words}`), 'asc'],
    [new RegExp(`\\b(?:best|strongest)\\s+${words}`), 'best'],
    [new RegExp(`\\b(?:worst|weakest|poorest)\\s+${words}`), 'worst'],
    [new RegExp(`\\b${words}\\s+(?:from\\s+)?(?:highest|most)\\b`), 'desc'],
    [new RegExp(`\\bby\\s+${words}\\b`), 'desc'],
    [new RegExp(`\\bwith\\s+(?:the\\s+)?(?:most|more|highest)\\s+${words}`), 'desc'],
  ];
  for (const [pattern, mode] of patterns) {
    const match = text.match(pattern);
    const metric = match ? metricOf(match[1]) : null;
    if (!metric) continue;
    if (metric === 'position') {
      // A lower average position is better: "best", "highest" or "top" ranking sorts ascending;
      // "worst" or "lowest" ranking sorts the largest position numbers first.
      return { metric, direction: mode === 'worst' || mode === 'asc' ? 'desc' : 'asc', explicit: true };
    }
    return { metric, direction: mode === 'asc' || mode === 'worst' ? 'asc' : 'desc', explicit: true };
  }
  return { metric: entity === 'country' || entity === 'device' ? 'clicks' : 'clicks', direction: 'desc', explicit: false };
}

function detectLimit(text: string): number | null {
  const unit = '(?:non[- ]?branded\\s+|unbranded\\s+|branded\\s+|brand\\s+|generic\\s+|organic\\s+|search\\s+|landing\\s+|mobile\\s+|desktop\\s+)*(?:keywords?|quer(?:y|ies)|terms?|pages?|urls?|countries|markets|results?|rows|items|devices)';
  const number = '(\\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|hundred)';
  for (const pattern of [new RegExp(`\\b(?:top|first|best|worst|bottom|leading)\\s+${number}\\b`), new RegExp(`\\b${number}\\s+${unit}\\b`)]) {
    const match = text.match(pattern);
    if (match) { const value = toNumber(match[1]); if (Number.isFinite(value) && value >= 1 && value <= 10000 && !(value >= 1990 && value <= 2100)) return value; }
  }
  return null;
}

function detectFilters(prompt: string, text: string, entity: Entity): IntentFilters {
  const filters: IntentFilters = { brand: null, queryContains: [], queryExcludes: [], pageContains: null, positionMin: null, positionMax: null, device: null, country: null, minClicks: null, maxClicks: null, minImpressions: null, maxImpressions: null, minCtr: null, maxCtr: null, highImpressionsLowCtr: LOW_CTR_OPPORTUNITY.test(text) };
  if (/\bnon[- ]?brand(?:ed)?\b|\bunbranded\b|\bgeneric (?:keywords?|quer(?:y|ies)|terms?)\b|\b(?:without|excluding|exclude|excl\.?) (?:the )?brand(?:ed)?\b/.test(text)) filters.brand = 'non_branded';
  else if (/\bbrand(?:ed)? (?:keywords?|quer(?:y|ies)|terms?|search(?:es)?)\b|\bbranded\b/.test(text)) filters.brand = 'branded';
  // Quoted text is a keyword filter: "keywords containing "vpn"".
  for (const match of prompt.matchAll(/["“”']([^"“”']{2,60})["“”']/g)) {
    const before = prompt.slice(Math.max(0, (match.index ?? 0) - 25), match.index).toLowerCase();
    (/\b(excluding|exclude|without|except|not containing|minus)\s*$/.test(before) ? filters.queryExcludes : filters.queryContains).push(match[1].trim().toLowerCase());
  }
  const contains = text.match(/\b(?:containing|contain|that contain|with the (?:word|term)|including the (?:word|term)|mentioning)\s+([a-z0-9][a-z0-9 .+-]{1,40}?)(?=$|[,.?;]|\s+(?:in|for|from|during|over|with|by|sorted|ranked|and|on)\b)/);
  if (contains && !filters.queryContains.length) filters.queryContains.push(contains[1].trim());
  const excludes = text.match(/\b(?:excluding|exclude|except|without)\s+(?!brand|branded|the brand)([a-z0-9][a-z0-9 .+-]{1,40}?)(?=$|[,.?;]|\s+(?:in|for|from|during|over|by|sorted|and)\b)/);
  if (excludes && !filters.queryExcludes.length && !/^(?:any|a|the)\b/.test(excludes[1])) filters.queryExcludes.push(excludes[1].trim());
  if (entity !== 'pages') { filters.queryContains = filters.queryContains.slice(0, 3); } else if (filters.queryContains.length) { filters.pageContains = filters.queryContains[0]; filters.queryContains = []; }
  const path = prompt.match(/(?:^|\s)(\/[a-z0-9][a-z0-9\-_/.]*)/i);
  if (path) filters.pageContains = path[1];
  const range = text.match(/\b(?:positions?|rank(?:ing|ed|s)?)\s+(?:between\s+)?(\d{1,3})\s*(?:-|–|to|and)\s*(\d{1,3})\b/);
  if (range) { filters.positionMin = Math.min(Number(range[1]), Number(range[2])); filters.positionMax = Math.max(Number(range[1]), Number(range[2])); }
  else if (/\b(?:page two|page 2|second page)\b/.test(text)) { filters.positionMin = 11; filters.positionMax = 20; }
  else if (/\bstriking[- ]distance\b/.test(text)) { filters.positionMin = 11; filters.positionMax = 20; }
  else if (/\b(?:first page|page one|page 1)\b/.test(text)) { filters.positionMin = 1; filters.positionMax = 10; }
  else { const top = text.match(/\b(?:in|within|inside)\s+(?:the\s+)?top\s+(\d{1,3}|three|five|ten|twenty)\s*(?:positions?|results?|rankings?|spots?)?\b/); if (top) { filters.positionMin = 1; filters.positionMax = toNumber(top[1]); } }
  if (/\b(?:on|from|for)\s+mobile\b|\bmobile (?:keywords?|quer(?:y|ies)|pages?|traffic|clicks|users|search(?:es)?)\b/.test(text) && entity !== 'device') filters.device = 'mobile';
  else if (/\b(?:on|from|for)\s+desktop\b|\bdesktop (?:keywords?|quer(?:y|ies)|pages?|traffic|clicks|search(?:es)?)\b/.test(text) && entity !== 'device') filters.device = 'desktop';
  else if (/\b(?:on|from|for)\s+tablets?\b/.test(text) && entity !== 'device') filters.device = 'tablet';
  if (entity !== 'country') {
    const index = countryNameIndex();
    const names = [...index.keys()].sort((a, b) => b.length - a.length);
    for (const name of names) {
      const re = new RegExp(`\\b(?:in|from|for)\\s+(?:the\\s+)?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`);
      if (re.test(text)) { const code = index.get(name)!; filters.country = { code, name: countryName(code) }; break; }
    }
  }
  const threshold = /\b(at least|more than|over|above|greater than|min(?:imum)?(?: of)?|fewer than|less than|under|below|at most|max(?:imum)?(?: of)?)\s+([\d,.]+[km]?)\s*(%?)\s*(clicks?|impressions?|ctr|click[- ]through rate)?/g;
  for (const match of text.matchAll(threshold)) {
    const value = toNumber(match[2]); if (!Number.isFinite(value)) continue;
    const metric = match[4] ? (/impression/.test(match[4]) ? 'impressions' : /ctr|through/.test(match[4]) ? 'ctr' : 'clicks') : (match[3] === '%' ? 'ctr' : null);
    if (!metric) continue;
    const lower = /^(at least|more than|over|above|greater than|min)/.test(match[1]);
    if (metric === 'clicks') lower ? (filters.minClicks = value) : (filters.maxClicks = value);
    else if (metric === 'impressions') lower ? (filters.minImpressions = value) : (filters.maxImpressions = value);
    else lower ? (filters.minCtr = value) : (filters.maxCtr = value);
  }
  const ctrFirst = text.match(/\b(?:ctr|click[- ]through rate)\s+(?:of\s+)?(below|under|less than|above|over|more than|at least)\s+([\d.]+)\s*%?/);
  if (ctrFirst) { const value = Number(ctrFirst[2]); /^(below|under|less)/.test(ctrFirst[1]) ? (filters.maxCtr = value) : (filters.minCtr = value); }
  return filters;
}

function describe(intent: Pick<QueryIntent, 'entity' | 'limit' | 'filters' | 'sort' | 'answerKind'>): string {
  const noun: Record<Entity, string> = { keywords: 'keywords', pages: 'pages', device: 'performance by device', country: 'countries', searchAppearance: 'search appearance types', trend: 'performance trend', overview: 'search performance' };
  const brand = intent.filters.brand === 'non_branded' ? 'non-branded ' : intent.filters.brand === 'branded' ? 'branded ' : '';
  const metricLabel: Record<string, string> = { clicks: 'clicks', impressions: 'impressions', ctr: 'CTR', position: 'average position', click_change: 'click change', position_change: 'position change' };
  const sorted = intent.sort.metric === 'click_change' ? (intent.sort.direction === 'asc' ? ' that lost the most clicks' : ' that gained the most clicks') : intent.sort.metric === 'position' ? ` by ${intent.sort.direction === 'asc' ? 'best' : 'worst'} average position` : ` by ${intent.sort.direction === 'asc' ? 'lowest ' : ''}${metricLabel[intent.sort.metric]}`;
  if (intent.filters.highImpressionsLowCtr && (intent.entity === 'keywords' || intent.entity === 'pages')) return `${intent.limit ? `Top ${intent.limit} ` : ''}${brand}${noun[intent.entity]} with high impressions and low CTR`.replace(/^./, c => c.toUpperCase());
  if (intent.entity === 'keywords' || intent.entity === 'pages' || intent.entity === 'country') return `${intent.limit ? `Top ${intent.limit} ` : ''}${brand}${noun[intent.entity]}${sorted}`.replace(/^./, c => c.toUpperCase());
  return noun[intent.entity].replace(/^./, c => c.toUpperCase());
}

const wholeMonth = (range: Range) => wholeMonths(range) === 1;
const COMPARED_WITH_MONTH = new RegExp(`\\b(?:with|to|vs\\.?|versus|against|than)\\s+(?:in\\s+)?${MONTH_RE}\\b`);
const COMPARED_WITH_RANGE = new RegExp(`\\b(?:with|vs\\.?|versus|against|than|compar\\w*(?:\\s+(?:that|this|it))?\\s+to)\\s+(?:the\\s+)?(?:period\\s+)?(?:from\\s+|between\\s+)?${MONTH_RE}(?:\\s+\\d{4})?\\s*(?:to|through|until|and|-|–|—)\\s*${MONTH_RE}\\b`);

export type InterpretOptions = { finalizedThrough: string; prior?: { range: Range; intent?: QueryIntent | null } | null; clientId?: string };

export function interpretQuestion(prompt: string, options: InterpretOptions): QueryIntent {
  prompt = normalizeQuestion(prompt);
  const client = loadClientConfig(options.clientId ?? DEFAULT_CLIENT_ID);
  const text = prompt.toLowerCase().replace(/\s+/g, ' ').trim();
  const explicitClient = client.aliases.some(alias => text.includes(alias));
  const sources = detectSources(text, client);

  // Period: the question, then the conversation, then the previous complete month.
  let found = resolvePeriod(prompt, options.finalizedThrough);
  // A follow-up naming a period inside the previous answer's longer period ("how did November compare with
  // the peak month?") is answered from that period's data, not a new, narrower retrieval. Any other question that
  // names a period ("show performance for November 2026") is about exactly that period.
  const prior = options.prior?.range;
  // "Compare that with October": the only month named is the comparison; the report period is the one under discussion.
  if (found && !found.comparison && (wholeMonth(found.range) ? COMPARED_WITH_MONTH.test(text) : wholeMonths(found.range) > 1 && COMPARED_WITH_RANGE.test(text))) {
    const base = prior ?? previousCompleteMonth(options.finalizedThrough);
    if (found.range.end < base.start) found = { ...found, range: base, comparison: found.range, reason: prior ? 'same period as the previous answer' : 'previous complete calendar month (no period was specified)', clipped: false };
  }
  // Weeks, days and dates written out always apply, and "more than 100 clicks" compares nothing.
  if (found && prior && !found.comparison && wholeMonths(found.range) > 0 && /\b(compar\w*|vs\.?|versus|against|than(?!\s+[\d,.]+)|relative to)\b/.test(text) && found.range.start >= prior.start && found.range.end <= prior.end && dayCount(found.range) < dayCount(prior)) found = null;
  const followUp = Boolean(options.prior) && !found;
  const range = found?.range ?? options.prior?.range ?? previousCompleteMonth(options.finalizedThrough);
  const basis = found ? 'question' : options.prior ? 'conversation' : 'default';
  const reason = found ? found.reason : options.prior ? 'same period as the previous answer' : 'previous complete calendar month (no period was specified)';
  let clarification: string | null = null; let issue: AskIssue | null = null;
  const available = formatRange({ start: options.finalizedThrough, end: options.finalizedThrough });
  if (found?.invalid) { clarification = found.invalid; issue = { kind: 'invalid_period', suggestions: [] }; }
  else if (range.start > options.finalizedThrough) { clarification = `Search Console data is available through ${available}, so there is no data for ${formatRange(range)} yet. Google publishes final figures about three days after each day ends.`; issue = { kind: 'period_unavailable', suggestions: [] }; }
  else if (!found && UNRESOLVED_PERIOD.test(text) && !/\b(compar\w*|vs\.?|versus|against|than|same|chang\w*|gr[eo]w\w*|increas\w*|decreas\w*|declin\w*|drop\w*|gain\w*|lost|los\w*|from|over|yoy|mom)\b/.test(text)) { clarification = `I couldn't work out the period “${text.match(UNRESOLVED_PERIOD)![0]}”. You can name a week, month, quarter or exact dates. Data is available through ${available}.`; issue = { kind: 'invalid_period', suggestions: [] }; }
  // The requested period extends beyond finalized data and was cut short (e.g. "December" on Dec 19).
  const partial = Boolean(found?.clipped);

  // Comparison: a second named month wins; otherwise the question's wording (with the reporting-period phrase removed).
  let stripped = text;
  for (const re of found?.consumed ?? []) stripped = stripped.replace(re, ' ');
  // "Compare GSC and Semrush" compares sources, not periods.
  const comparesSources = sources.selected.length + sources.unavailable.length >= 2 && /\b(compar\w*|vs\.?|versus|against)\b/.test(text) && !found?.comparison;
  let comparison: ComparisonPolicy = comparesSources ? { requested: false, kind: null, reason: 'the question compares data sources, not periods' } : found?.comparison
    ? { requested: true, kind: 'custom', custom: found.comparison, reason: `question compares ${describePeriod(range)} with ${describePeriod(found.comparison)}` }
    : comparisonPolicy(found?.consumed.some(re => re.source.includes('(last|previous|prior) (calendar )?month') || re.source.includes('week\\b') || re.source.includes('?year\\b')) ? stripped : text, range);

  let entity = detectEntity(text);
  // "Now show them by clicks": a follow-up that refers back keeps the previous subject.
  const previousIntent = options.prior?.intent ?? null;
  const namedMetrics = METRIC_WORDS.filter(([, re]) => new RegExp(`\\b(?:${re.source})\\b`).test(text));
  const refersBack = /\b(them|those|these|they|it|same|that list|the list|instead)\b/.test(text);
  // "And last week?" or "What about October?" asks the previous question again for another period.
  const samePeriodless = Boolean(found) && /^(?:and|also|now|then|what about|how about|ok|okay)\b/.test(text) && !namedMetrics.length && text.split(' ').length <= 8;
  const continues = Boolean(previousIntent) && entity === 'overview' && ((followUp && (refersBack || (/\b(?:only|just)\b/.test(text) && !namedMetrics.length && text.split(' ').length <= 6))) || (Boolean(found) && refersBack && /\b(same|them|those|these)\b/.test(text)) || samePeriodless);
  if (continues) entity = previousIntent!.entity;
  let sort = detectSort(text, entity);
  // The same list keeps its ranking unless the question names another one.
  if ((followUp || continues) && previousIntent && entity === previousIntent.entity && !sort.explicit && previousIntent.sort.explicit && previousIntent.sort.metric !== 'click_change' && previousIntent.sort.metric !== 'position_change') sort = previousIntent.sort;
  const filters = detectFilters(prompt, text, entity);
  const limit = detectLimit(text);
  // "Top 10 for last week" names no subject: keywords are the usual list, and the answer says so.
  const assumedKeywords = entity === 'overview' && limit !== null && /\b(?:top|best|worst|leading|bottom)\b/.test(text);
  if (assumedKeywords) entity = 'keywords';
  const metrics = METRIC_WORDS.filter(([, re]) => new RegExp(`\\b(?:${re.source})\\b`).test(text)).map(([metric]) => metric);
  const granularity = /\b(daily|by day|per day|each day)\b/.test(text) ? 'day' : /\b(weekly|by week|per week|each week|week[- ]over[- ]week)\b/.test(text) ? 'week' : /\b(monthly|by month|per month|each month|month[- ]over[- ]month|month by month)\b/.test(text) ? 'month' : null;
  const wantsDistribution = /\b(ranking|position|rank)s?\s+distribution\b|\bdistribution of (?:rankings?|positions?)\b|\bhow many (?:keywords?|quer(?:y|ies)) (?:rank|are in|sit)\b/.test(text);

  let answerKind: AnswerKind;
  const changeQuestion = comparison.requested || sort.metric === 'click_change';
  // Asked about change without naming a period: whole months are compared with whole calendar months.
  // (A follow-up inside a longer history, e.g. "compare with the peak month", is answered from that history instead.)
  if (changeQuestion && !comparison.kind && !comparesSources && !(basis === 'conversation' && wholeMonths(range) !== 1)) comparison = withDefaultComparison(comparison, range);
  if (!sources.selected.length) answerKind = 'unavailable';
  else if (comparesSources || sources.selected.length > 1) answerKind = 'report';
  else if (/\b(report|executive summary|comprehensive|full analysis|marketing performance|deep dive)\b/.test(text)) answerKind = 'report';
  else if (wantsDistribution && !limit && !/\btop\b/.test(text)) answerKind = 'distribution';
  else if ((entity === 'keywords' || entity === 'pages') && (limit || sort.explicit || /\b(top|best|worst|most|least|highest|lowest|leading)\b/.test(text))) answerKind = changeQuestion && sort.metric === 'click_change' ? 'comparison' : 'ranking';
  else if (entity === 'country' && (limit || /\btop\b/.test(text))) answerKind = 'ranking';
  else if (entity === 'device' || entity === 'country' || entity === 'searchAppearance') answerKind = 'breakdown';
  else if (changeQuestion) answerKind = 'comparison';
  else if (entity === 'trend' || granularity) answerKind = 'history';
  else if ((entity === 'keywords' || entity === 'pages')) answerKind = 'ranking';
  else if (/^(how many|how much|what (?:was|were|is|are)|did|total)\b/.test(text) && metrics.length <= 2) answerKind = 'metric';
  // "Clicks yesterday", "CTR for last week": the named figures, not a performance summary.
  else if (metrics.length && metrics.length <= 2 && text.split(' ').length <= 9 && !/\b(perform\w*|summar\w*|overview|traffic|visibility|rankings?|why|explain|analy\w*|how)\b/.test(text)) answerKind = 'metric';
  else answerKind = 'summary';

  const intent: QueryIntent = {
    client: { id: client.id, name: client.name, explicit: explicitClient }, sources,
    period: { range, label: describePeriod(range), basis, reason, partial, ...(found?.requested ? { requested: found.requested } : {}) },
    comparison, entity, metrics, sort, limit: answerKind === 'ranking' || answerKind === 'comparison' ? limit ?? (entity === 'country' ? 20 : entity === 'keywords' || entity === 'pages' ? ((followUp || continues) && previousIntent?.limit ? previousIntent.limit : 10) : limit) : limit,
    filters, granularity, answerKind, wantsDistribution, clarification, issue, assumption: null, description: '',
    bothDirections: sort.metric === 'click_change' && /\b(gain\w*|grew|increas\w*|rose|won)\b/.test(text) && /\b(lost|los(?:e|ing|ers?)|declin\w*|drop\w*|decreas\w*|fell)\b/.test(text),
  };
  // A follow-up keeps the previous question's filters unless it states new ones ("now only mobile").
  if ((followUp || continues) && options.prior?.intent && entity === options.prior.intent.entity) {
    const previous = options.prior.intent.filters;
    intent.filters = { ...previous, ...Object.fromEntries(Object.entries(filters).filter(([, value]) => Array.isArray(value) ? value.length : value !== null && value !== false)) } as IntentFilters;
  }
  intent.description = sources.selected.length > 1
    ? `${entity === 'keywords' ? 'Keyword performance' : 'Performance'}: ${sources.selected.map(id => client.sources[id]?.label ?? SOURCE_LABEL[id]).join(' and ')}`
    : sources.selected[0] === 'semrush' ? `Semrush ${entity === 'keywords' ? 'keyword rankings' : 'search visibility'}` : intent.bothDirections ? `Top ${intent.limit ?? 10} ${entity === 'keywords' ? 'keywords' : 'pages'} gaining and losing clicks` : describe(intent);
  const rankedList = answerKind === 'ranking' && (entity === 'keywords' || entity === 'pages');
  if (rankedList && !sort.explicit && !filters.highImpressionsLowCtr) intent.assumption = `${assumedKeywords ? 'Showing keywords, ranked' : 'Ranked'} by clicks${namedMetrics.some(([metric]) => metric === 'position') ? '; the Avg position column shows where each one ranks' : ''}. You can also ask for a ranking by impressions, CTR or average position.`;
  // Nothing in the question relates to search performance: ask, instead of answering something else.
  if (!intent.clarification && answerKind !== 'unavailable' && !found && entity === 'overview') {
    const smallTalk = /^(?:hi|hello|hey|thanks?|thank you|ok|okay|test|testing|help|yes|no|good (?:morning|afternoon|evening))\b[\s!.?a-z]{0,20}$/.test(text);
    if (smallTalk || (!options.prior && !SEARCH_VOCABULARY.test(text))) {
      const short = smallTalk || text.split(' ').length <= 4;
      intent.clarification = short ? 'What would you like to see? Tell me the subject, such as keywords, pages, countries or overall performance, and the period if you need a specific one.' : `I can answer questions about ${client.name}'s search performance: clicks, impressions, CTR, average position, keywords, landing pages, countries and devices. This question seems to be about something else.`;
      intent.issue = { kind: short ? 'ambiguous' : 'unsupported', suggestions: [] };
    }
  }
  if (intent.issue) intent.issue.suggestions = suggestionsFor(intent, options.finalizedThrough, found?.invalid ? range : null);
  if (answerKind === 'unavailable') intent.issue = { kind: 'source_unavailable', suggestions: suggestionsFor(intent, options.finalizedThrough, null) };
  return intent;
}

const UNRESOLVED_PERIOD = /\b(?:last|past|previous|this|next|coming|upcoming)\s+(?:weekend|night|hour|\d+\s+hours?|season|summer|winter|spring|autumn|decade|week|month|quarter|year)\b|\btomorrow\b/;
const SEARCH_VOCABULARY = /\b(?:seo|search\w*|google|organic|sites?|website|brand\w*|traffic|perform\w*|rank\w*|position\w*|ctr|click\w*|impression\w*|visib\w*|keywords?|quer(?:y|ies)|terms?|pages?|urls?|content|blogs?|articles?|countr\w*|markets?|regions?|devices?|mobile|desktop|trend\w*|report\w*|summar\w*|overview|data|results?|metrics?|kpis?|numbers|figures|stats|statistics|insights?|analy\w*|opportunit\w*|recommend\w*|grow\w*|grew|improv\w*|declin\w*|drop\w*|increas\w*|decreas\w*|compar\w*|chang\w*|doing|semrush|bing|analytics|audience|visitors?|users?|competitors?|month\w*|week\w*|dail\w*|quarter\w*|year\w*)\b/;

/** Questions that can be asked instead, close to what was asked and valid for the data available. */
function suggestionsFor(intent: QueryIntent, finalizedThrough: string, corrected: Range | null): string[] {
  const subject = intent.entity === 'pages' ? 'pages' : intent.entity === 'keywords' ? 'keywords' : null;
  const count = intent.limit ?? 10;
  if (intent.issue?.kind === 'invalid_period' && corrected && corrected.start <= finalizedThrough && corrected.start !== previousCompleteMonth(finalizedThrough).start) return [`${subject ? `Show the top ${count} ${subject} by clicks` : 'Show search performance'} from ${corrected.start} to ${corrected.end}`];
  if (intent.issue?.kind === 'invalid_period' || intent.issue?.kind === 'period_unavailable') return subject ? [`Show the top ${count} ${subject} by clicks for last week`, `Show the top ${count} ${subject} by clicks for last month`] : ['Show search performance for last week', 'Show search performance for last month'];
  return ['Show the top 10 keywords by clicks for last week', 'How did search performance change last month?', 'Show clicks by country for last month'];
}

/** Whether a keyword/page row passes the question's filters (applied by code to the complete dataset). */
export type FilterableRow = { text: string; clicks: number; impressions: number; ctr: number; position: number; branded?: boolean };
export function passesFilters(row: FilterableRow, filters: IntentFilters): boolean {
  if (filters.brand === 'non_branded' && row.branded) return false;
  if (filters.brand === 'branded' && row.branded === false) return false;
  const text = row.text.toLowerCase();
  if (filters.queryContains.some(term => !text.includes(term.toLowerCase()))) return false;
  if (filters.queryExcludes.some(term => text.includes(term.toLowerCase()))) return false;
  if (filters.positionMin !== null && !(row.position >= filters.positionMin - 0.5)) return false;
  if (filters.positionMax !== null && !(row.position > 0 && row.position < filters.positionMax + 0.5)) return false;
  if (filters.minClicks !== null && row.clicks < filters.minClicks) return false;
  if (filters.maxClicks !== null && row.clicks > filters.maxClicks) return false;
  if (filters.minImpressions !== null && row.impressions < filters.minImpressions) return false;
  if (filters.maxImpressions !== null && row.impressions > filters.maxImpressions) return false;
  if (filters.minCtr !== null && row.ctr * 100 < filters.minCtr) return false;
  if (filters.maxCtr !== null && row.ctr * 100 > filters.maxCtr) return false;
  return true;
}

/** Plain-language list of the filters in effect, for answers and report details. */
export function describeFilters(filters: IntentFilters): string[] {
  const parts: string[] = [];
  if (filters.brand === 'non_branded') parts.push('Non-branded keywords only');
  if (filters.brand === 'branded') parts.push('Branded keywords only');
  if (filters.highImpressionsLowCtr) parts.push('High impressions and low CTR');
  for (const term of filters.queryContains) parts.push(`Containing “${term}”`);
  for (const term of filters.queryExcludes) parts.push(`Excluding “${term}”`);
  if (filters.pageContains) parts.push(`Pages containing “${filters.pageContains}”`);
  if (filters.positionMin !== null || filters.positionMax !== null) parts.push(`Average position ${filters.positionMin ?? 1}–${filters.positionMax ?? '∞'}`);
  if (filters.device) parts.push(`${filters.device[0].toUpperCase()}${filters.device.slice(1)} searches`);
  if (filters.country) parts.push(`Searches from ${filters.country.name}`);
  if (filters.minClicks !== null) parts.push(`At least ${filters.minClicks.toLocaleString('en-US')} clicks`);
  if (filters.maxClicks !== null) parts.push(`At most ${filters.maxClicks.toLocaleString('en-US')} clicks`);
  if (filters.minImpressions !== null) parts.push(`At least ${filters.minImpressions.toLocaleString('en-US')} impressions`);
  if (filters.maxImpressions !== null) parts.push(`At most ${filters.maxImpressions.toLocaleString('en-US')} impressions`);
  if (filters.minCtr !== null) parts.push(`CTR of at least ${filters.minCtr}%`);
  if (filters.maxCtr !== null) parts.push(`CTR of at most ${filters.maxCtr}%`);
  return parts;
}

export { COUNTRY_CODES };
