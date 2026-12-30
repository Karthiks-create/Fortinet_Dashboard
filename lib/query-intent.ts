import { COUNTRY_CODES, countryName, countryNameIndex } from './country-names';
import { comparisonPolicy, dayCount, withDefaultComparison, describePeriod, formatRange, mondayOf, previousCompleteMonth, requestedMonthRange, precedingRange, wholeMonths, withoutComparisonTarget, type ComparisonPolicy, type Range } from './reporting-periods';
import { DEFAULT_CLIENT_ID, loadClientConfig, type ClientConfig } from './client-config';
import { asksForChange, carryPlan, chooseSources, connectedSources, joinPlan, leadFigures, misplacedFigures, missingMetrics, namedSources, namesLinkFigures, namesSearchFigures, namesVisitFigures, planProviders, providerLimits, sourceLabel, sourceState, withoutProviderWords, type PlanContext, type ProviderPlan } from './provider-intent';
import { correctSpelling, REPORTING_WORDS } from './question-spelling';
import { positionRangeText, withinPositions } from './ranking-metrics';
import { categoriesOf, categoryRule, detectCategories, explainRule, findCategory, joinNames, matchedOn, pagesOf, resolveCategory, ruleMatcher, subjectNoun, type MatchOn } from './categories';

/**
 * Deterministic interpretation of an Ask AI question. Everything a question can
 * specify in plain language — client, source, period, comparison, entity, metrics,
 * filters, sorting, result count, granularity and answer layout — is resolved here
 * by code, before Claude is involved. When every word of the question is accounted for,
 * Claude's tool calls are constrained to this interpretation, so a "top 10 non-branded
 * keywords by impressions" request cannot become 100 keywords sorted by clicks. When words
 * are left over (`unresolved`), code does not guess: Claude plans the retrieval instead.
 */

export type MetricName = 'clicks' | 'impressions' | 'ctr' | 'position';
export type SourceId = 'gsc' | 'semrush' | 'ga4' | 'ahrefs' | 'bing';
export type Entity = 'keywords' | 'pages' | 'device' | 'country' | 'searchAppearance' | 'trend' | 'overview';
export type AnswerKind = 'metric' | 'summary' | 'ranking' | 'comparison' | 'history' | 'breakdown' | 'distribution' | 'report' | 'unavailable';
export type SortSpec = { metric: MetricName | 'click_change' | 'position_change'; direction: 'asc' | 'desc'; explicit: boolean };
export type IntentFilters = {
  brand: 'branded' | 'non_branded' | null;
  queryContains: string[]; queryExcludes: string[]; pageContains: string | null;
  positionMin: number | null; positionMax: number | null;
  device: 'mobile' | 'desktop' | 'tablet' | null; country: { code: string; name: string } | null;
  /** Two or more countries to put side by side; `country` is empty then. */
  countries?: { code: string; name: string }[];
  minClicks: number | null; maxClicks: number | null; minImpressions: number | null; maxImpressions: number | null; minCtr: number | null; maxCtr: number | null;
  /** "High impressions but low CTR": thresholds are calculated from the retrieved rows (lib/low-ctr.ts). */
  highImpressionsLowCtr: boolean;
  /** Topics by name (config/clients/<id>.json, or a term matched literally); a row matches any of them. */
  topics?: string[];
  /** Website sections; combined with topics when both are named ("SASE product pages"). */
  sections?: string[];
  /** Exactly these pages ("those pages" in a follow-up). */
  pages?: string[];
  /** Topics are matched on keywords or on page URLs. */
  matchOn?: MatchOn | null;
  /** Also match the topic's configured related terms. */
  related?: boolean;
  /** Categories left out ("excluding blog pages"). */
  excludeCategories?: string[];
};
export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year';
export type SourcePlan = {
  selected: SourceId[]; explicit: boolean; reason: string;
  unavailable: { id: SourceId; label: string; reason: string }[];
  notes: string[];
  /** Stored Semrush snapshot to read: the reporting month, or the latest one when the question asks for it. */
  semrushSnapshot: 'period' | 'latest';
  /** Month (YYYY-MM) whose Semrush figures stand next to the ones shown. */
  semrushCompare?: string;
  /** The question settles its sources, by name or by the figures it asks for. Nothing else may answer it. */
  decided?: boolean;
  /** Only "traffic" or "performance" was asked for: a follow-up may keep the source under discussion. */
  open?: boolean;
  /** Connected sources without data for the requested period, stated to the user (never replaced by another period). */
  periodGaps: string[];
};
/** What stopped a question from being answered as asked. The wording never blames the user for a limit of the application. */
export type AskIssue = { kind: 'no_match' | 'ambiguous' | 'unsupported' | 'invalid_period' | 'period_unavailable' | 'source_unavailable' | /** New provider data that costs units and waits for a confirmation. */ 'paid_confirmation'; suggestions: string[] };
export type QueryIntent = {
  client: { id: string; name: string; explicit: boolean };
  sources: SourcePlan;
  period: { range: Range; label: string; basis: 'question' | 'conversation' | 'default'; reason: string; partial: boolean; /** The full period asked for, when only part of it has final data. */ requested?: Range };
  comparison: ComparisonPolicy;
  entity: Entity; metrics: MetricName[]; sort: SortSpec; limit: number | null;
  filters: IntentFilters; granularity: Grain | null;
  answerKind: AnswerKind; wantsDistribution: boolean;
  /** Topics or sections shown side by side ("compare SASE and SD-WAN"). */
  compareTopics: string[];
  /** Each keyword with the page that appeared for it ("which page ranks for each keyword"). */
  keywordPages: boolean;
  /** Totals together with the page list ("SASE page performance"). */
  withPages: boolean;
  /** "Why did our clicks fall, and which pages lost the most?": the list needs the change of the whole as well. */
  withTotals?: boolean;
  /** Words the code could not place. `term` is the one that reads like a subject, `asCategory` when it was called a category. */
  unresolved: { words: string[]; term: string | null; asCategory: boolean };
  /** Gainers and losers both requested ("top 20 that gained and top 20 that lost clicks"). */
  bothDirections: boolean;
  clarification: string | null;
  /** Why the question cannot be answered as asked, for the conversational message (see AskIssue). */
  issue: AskIssue | null;
  /** Defaults chosen for a question that left something open, e.g. the ranking metric. Shown with the answer. */
  assumption: string | null;
  /** GA4, Ahrefs and Semrush reports the question needs, besides Search Console (lib/provider-intent.ts). */
  providers?: ProviderPlan | null;
  /** The period discussed before this one, for "compare both months". */
  earlierRange?: Range;
  /** Business-language description of what was asked, e.g. "Top 10 non-branded keywords by impressions". */
  description: string;
};

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const METRIC_WORDS: [MetricName, RegExp][] = [['impressions', /impressions?|visibility/], ['ctr', /ctr|click[- ]through(?: rate)?/], ['position', /(?:average\s+)?positions?|rankings?|rank/], ['clicks', /clicks?|traffic/]];

const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (value: string, days: number) => { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return iso(date); };
/** Today, derived from the finalized-data date so that both always agree. */
const todayFrom = (finalizedThrough: string) => addDays(finalizedThrough, Math.max(Number(process.env.GSC_REPORTING_LAG_DAYS ?? 3) || 0, 0));

const ABBREVIATIONS: [RegExp, string][] = [
  // Names of the sources, and what people call their figures.
  [/\bsem[\s-]+rush\b|\bsem?rsh\b|\bsemrus\b/gi, 'semrush'], [/\ba[\s-]?hrefs?\b|\bhrefs\b|\bahre?fs?\b|\bahrfes?\b/gi, 'ahrefs'], [/\bga[\s-]4\b|\bg4a?\b/gi, 'ga4'], [/\bgoogle analytic\b/gi, 'google analytics'], [/\bg\s?s\s?c\b|\b(?:google )?search consol\b/gi, 'gsc'],
  [/\bback[\s-]+links?\b/gi, 'backlinks'], [/\bref(?:erring)?[\s-]+domains?\b/gi, 'referring domains'], [/\bsov\b/gi, 'share of voice'], [/\bpage[\s-]?veiws?\b/gi, 'page views'],
  [/\b(?:sho|shw|shwo|hsow)\b/gi, 'show'], [/\b(?:giv|gve|gimme)\b/gi, 'give'], [/\b(?:plz|pls|plss)\b/gi, 'please'], [/\b(?:wat|wht)\b/gi, 'what'], [/\b(?:hw)\b/gi, 'how'], [/\blst\b/gi, 'last'], [/\b(?:mnth|mnt)\b/gi, 'month'],
  [/\bkey[\s-]words?\b|\bkw'?s?\b|\bkwds?\b|\bkeywor[ds]\b|\bkeywrods?\b|\bkeywrds?\b|\bkeyowrds?\b|\bkewords?\b|\bkeywrod?s\b/gi, 'keywords'],
  [/\bavg\.?(?=\s)/gi, 'average'], [/\bpos\b\.?/gi, 'position'], [/\b(?:imps?|impr|imprs|impress|impresions?|impressons?)\b/gi, 'impressions'], [/\bclciks?\b|\bcliks?\b/gi, 'clicks'],
  [/\bprev\b\.?/gi, 'previous'], [/\bwks\b/gi, 'weeks'], [/\bwk\b/gi, 'week'], [/\b(?:mths|mnths)\b/gi, 'months'], [/\b(?:mth|mnth)\b/gi, 'month'], [/\bqtr\b/gi, 'quarter'], [/\bperf\b/gi, 'performance'],
  [/\b(?:over|during|across|within|in|for)\s+the\s+(?:past|last)\s+year\b/gi, 'over the last 12 months'], [/\b(?:the\s+)?past year\b/gi, 'the last 12 months'],
  [/\b(?:last|past)\s*(\d{1,3})\s*d\b/gi, 'last $1 days'], [/\bl(7|14|28|30|90)d\b/gi, 'last $1 days'], [/\b(last|past|previous)\s+(?:a\s+)?couple\s+(?:of\s+)?/gi, '$1 two '], [/\b(last|past|previous)\s+few\s+/gi, '$1 three '], [/\b(last|past|previous)\s+fortnight\b/gi, '$1 14 days'],
];
/** Common abbreviations and misspellings in their full form; quoted text (a literal keyword) is left alone. */
export function normalizeQuestion(prompt: string) {
  return prompt.split(/(["“][^"“”]*["”])/).map((part, index) => index % 2 ? part : ABBREVIATIONS.reduce((text, [pattern, full]) => text.replace(pattern, full), part)).join('');
}
/** Reporting words as they were meant. Subjects of a question are never changed (see question-spelling.ts). */
export function readableQuestion(prompt: string, clientId = DEFAULT_CLIENT_ID): { text: string; corrections: { from: string; to: string }[] } {
  const client = loadClientConfig(clientId); const countries = countryNameIndex();
  const subject = (word: string) => KNOWN_WORDS.has(word) || !withoutProviderWords(word).trim() || /^forti/.test(word) || client.aliases.includes(word) || client.brand.productNames.some(name => name.toLowerCase().split(' ').includes(word)) || countries.has(word) || detectCategories(word, client.id).found.length > 0;
  return correctSpelling(normalizeQuestion(prompt), subject, [...REPORTING_WORDS, ...categoryNames(client.id).map(name => name.toLowerCase()).filter(name => /^[a-z]{9,}$/.test(name))]);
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

/** What the figures of each source mean when they stand next to each other. */
function notesFor(selected: SourceId[]): string[] {
  const notes: string[] = [];
  if (selected.includes('semrush')) notes.push('Semrush figures are third-party estimates.');
  if (selected.includes('gsc') && selected.includes('semrush')) notes.push('Search Console clicks are measured; Semrush traffic is an estimate. They are shown side by side and never added together.');
  if (selected.includes('ga4') && selected.includes('gsc')) notes.push('GA4 sessions are visits measured on the website; Search Console clicks are counted by Google Search. They are shown side by side and never added together.');
  return notes;
}

/** `joined`: sources of the previous answer that stay when the question adds one. */
function detectSources(text: string, client: ClientConfig, entity: Entity, hasSubject: boolean, joined: SourceId[] = []): SourcePlan {
  const chosen = chooseSources(text, client, entity, hasSubject);
  const requested: SourceId[] = [];
  if (/\b(gsc|search console|google search)\b/.test(text)) requested.push('gsc');
  if (/\bsemrush\b/.test(text)) requested.push('semrush');
  if (/\b(ga4|google analytics|sessions?|conversions?|engagement rate|bounce rate|users)\b/.test(text) || namesVisitFigures(text)) requested.push('ga4');
  if (/\bbing\b/.test(text)) requested.push('bing');
  const marketing = /\b(overall|whole|all|total|combined)\b.*\b(marketing|digital|channel)s?\b.*\bperformance\b|\bmarketing performance\b|\b(?:all|every) (?:(?:of|the|our|available|connected|four|4|data) )*sources?\b/.test(text);
  let reason: string; let wanted: SourceId[];
  if (chosen) { wanted = chosen.wanted; reason = chosen.reason; }
  else if (requested.length) { wanted = requested; reason = 'named in the question'; }
  else if (marketing) { wanted = ['gsc', 'semrush', 'ga4']; reason = 'overall marketing performance uses every relevant source that is available'; }
  // Links are in Ahrefs only: without it that is said, and other figures are not shown in their place.
  else if (namesLinkFigures(text)) { wanted = [...(namesSearchFigures(text) ? ['gsc' as const] : []), 'ahrefs']; reason = 'link data requested'; }
  else if (/\b(search volume|keyword difficulty|\bkd\b|cpc|competitors?|estimated traffic|traffic cost|domain rank|authority score|serp features?)\b/.test(text)) { wanted = [...(/\b(?:clicks?|impressions?|ctr)\b/.test(text) ? ['gsc' as const] : []), 'semrush']; reason = 'Semrush metrics requested'; }
  else { wanted = ['gsc']; reason = 'search performance questions use Google Search Console by default'; }
  const misplaced = misplacedFigures(text, client);
  wanted = (['gsc', 'ga4', 'ahrefs', 'semrush', 'bing'] as SourceId[]).filter(id => wanted.includes(id) || joined.includes(id) || misplaced.add.includes(id));
  const status = (id: SourceId) => sourceState(client, id);
  const unavailable = wanted.filter(id => status(id) === 'not_connected').map(id => ({ id, label: sourceLabel(client, id), reason: `${sourceLabel(client, id)} is not connected for ${client.name}` }));
  const selected = wanted.filter(id => status(id) !== 'not_connected');
  const absent = missingMetrics(text);
  const semrushSnapshot = selected.includes('semrush') && /\b(latest|current|most recent|newest)\b/.test(text) ? 'latest' : 'period';
  const explicit = chosen ? chosen.explicit : requested.length > 0;
  return { selected, explicit, reason, unavailable, notes: notesFor(selected), semrushSnapshot, decided: explicit || Boolean(chosen && !chosen.open) || namesSearchFigures(text) || requested.length > 0, open: Boolean(chosen?.open), periodGaps: [...misplaced.notes, ...(absent.length ? [`${joinNames(absent).replace(/^./, letter => letter.toUpperCase())} ${absent.length > 1 ? 'are' : 'is'} not part of the connected data.`] : [])] };
}

/** "high impressions but low CTR", "low CTR despite many impressions" (either order, within one sentence). */
const HIGH_IMPRESSIONS = '(?:high|higher|highest|many|most|lots of|large|strong)\\s+(?:number of\\s+)?(?:impressions?|visibility)';
const LOW_CTR = '(?:low|lower|lowest|poor|weak|bad)\\s+(?:ctrs?|click[- ]through(?: rates?)?)';
const LOW_CTR_OPPORTUNITY = new RegExp(`\\b${HIGH_IMPRESSIONS}\\b[^.?!]*\\b${LOW_CTR}\\b|\\b${LOW_CTR}\\b[^.?!]*\\b${HIGH_IMPRESSIONS}\\b`);

function detectEntity(asked: string): Entity {
  const text = asked.replace(/\bpage ?views?\b/g, ' ');
  if (/\bsearch appearance|rich results?\b/.test(text)) return 'searchAppearance';
  if (/\b(by|per|across|each|split by|breakdown by)\s+(device|devices|device type)\b|\bdevice (?:split|mix|breakdown|performance)\b|\bmobile (?:vs\.?|versus|and) desktop\b/.test(text)) return 'device';
  if (/\b(by|per|across|each|split by|breakdown by)\s+(country|countries|market|markets|region|regions)\b|\b(?:top\s+\S+\s+)?(countries|markets)\b|\bcountry(?:[- ](?:level|wise))? (?:performance|breakdown|split|data|report|traffic|rankings?|list)\b/.test(text)) return 'country';
  if (/\b(keywords?|quer(?:y|ies)|search terms?|terms)\b/.test(text)) return 'keywords';
  if (/\b(landing pages?|pages|page performance|urls?|articles?|blog posts?)\b/.test(text) || /\bpage\b(?!\s+(?:one|two|three|1|2|3)\b)/.test(text)) return 'pages';
  if (/\b(trend|over time|history|historical|monthly|weekly|daily|each month|by month|per month|month by month|month[- ]over[- ]month|last \S+ (?:complete )?(?:calendar )?months)\b/.test(text)) return 'trend';
  return 'overview';
}

/** "ranking movements", "position changes", "which keywords moved up", "dropped in rankings". */
const RANK_MOVEMENT = /\b(?:rank\w*|positions?)\s+(?:movements?|changes?|shifts?|gains?|loss(?:es)?|improvements?|declines?|drops?|fluctuations?)\b|\b(?:movements?|changes?|shifts?)\s+in\s+(?:the\s+)?(?:average\s+)?(?:rank\w*|positions?)\b|\b(?:moved|climbed|jumped|slipped)\s+(?:up|down)\b|\bmovers\b|\b(?:improv\w*|gain\w*|lost|losing|dropp\w*|drop|declin\w*|fell|rose)\s+(?:in\s+|their\s+|the\s+)*(?:average\s+)?(?:rank\w*|positions?)\b/;
const RANK_UP = /\b(?:up|improv\w*|gain\w*|climb\w*|rose|better)\b/;
const RANK_DOWN = /\b(?:down|drop\w*|declin\w*|lost|losing|loss(?:es)?|fell|slip\w*|worse\w*)\b/;

function detectSort(text: string, entity: Entity): SortSpec {
  // Ranked by impressions among the low-CTR rows, so the largest missed audience comes first.
  if (LOW_CTR_OPPORTUNITY.test(text)) return { metric: 'impressions', direction: 'desc', explicit: true };
  if (entity === 'keywords' && RANK_MOVEMENT.test(text)) return { metric: 'position_change', direction: RANK_DOWN.test(text) && !RANK_UP.test(text) ? 'asc' : 'desc', explicit: true };
  const metricOf = (word: string): MetricName | null => METRIC_WORDS.find(([, re]) => new RegExp(`^(?:${re.source})$`).test(word.trim()))?.[0] ?? null;
  const words = '(impressions?|visibility|ctr|click[- ]through(?: rate)?|(?:average\\s+)?positions?|rankings?|clicks?|traffic)';
  if (/\b(gain(?:ed|ing)?|lost|losing|los(?:e|es)|declin\w*|drop\w*|grew|growth|increas\w*|decreas\w*|biggest (?:gains?|loss(?:es)?|changes?))\b.*\bclicks?\b|\bclicks?\b.*\b(gain(?:ed)?|lost|declin\w*|drop\w*)\b/.test(text)) {
    const losing = /\b(lost|losing|los(?:e|es)|declin\w*|drop\w*|decreas\w*|loss)\b/.test(text) && !/\bgain/.test(text);
    return { metric: 'click_change', direction: losing ? 'asc' : 'desc', explicit: true };
  }
  // "Which keywords declined?": by clicks, because no other figure is named.
  const noun = entity === 'keywords' ? '(?:keywords?|quer(?:y|ies)|terms?)' : '(?:pages?|articles?|urls?)';
  const moving = entity === 'keywords' || entity === 'pages' ? text.match(new RegExp(`\\b(?:which|what) (?:\\w+ ){0,3}?${noun} (?:have |has )?(declined|dropped|fell|decreased|improved|grew|gained|increased|rose)\\b|^(?:(?:show|give|get|list|me|the|top|\\d+) )*(declining|declined|dropping|falling|improving|improved|growing) ${noun}\\b`)) : null;
  if (moving && !/\b(?:impressions?|ctr|rank\w*|positions?)\b/.test(text)) return { metric: 'click_change', direction: /^(?:declin|dropp?|fell|fall|decreas)/.test(moving[1] ?? moving[2]) ? 'asc' : 'desc', explicit: true };
  const patterns: [RegExp, 'desc' | 'asc' | 'best' | 'worst'][] = [
    [new RegExp(`\\b(?:sorted|ranked|ordered|sort|rank|order)\\s+by\\s+(?:the\\s+)?(?:highest\\s+|most\\s+)?${words}`), 'desc'],
    [new RegExp(`\\b(?:most|more|highest|higher|largest|biggest|greatest|top|max(?:imum)?)\\s+(?:number\\s+of\\s+)?${words}`), 'desc'],
    [new RegExp(`\\b(?:lowest|lower|least|fewest|fewer|smallest|minimum)\\s+(?:number\\s+of\\s+)?${words}`), 'asc'],
    [new RegExp(`\\b(?:best|strongest)\\s+${words}`), 'best'],
    [new RegExp(`\\b(?:worst|weakest|poorest)\\s+${words}`), 'worst'],
    [new RegExp(`\\b${words}\\s+(?:from\\s+)?(?:highest|most)\\b`), 'desc'],
    [new RegExp(`\\bby\\s+${words}\\b`), 'desc'],
    [/\b(?:generating|driving|getting|receiving|earning|bringing(?: in)?)\s+(?:the\s+)?(?:most\s+|more\s+)?(impressions|clicks|traffic)\b/, 'desc'],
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

const KEYWORD_PAGES = /\b(?:which|what)\s+(?:landing\s+)?(?:pages?|urls?)\b[^.?!]*\b(?:each|every|these|those|for)\b[^.?!]*\b(?:keywords?|quer(?:y|ies))\b|\b(?:keywords?|quer(?:y|ies))\s+(?:and|with|by|per|with their|and their)\s+(?:their\s+)?(?:landing\s+|ranking\s+)?(?:pages?|urls?)\b|\b(?:keyword|query)[\s/-]+(?:and[\s-]+)?(?:page|url)\s+(?:combinations?|pairs?|performance)\b/;
const EXCLUDES = /\b(?:excluding|exclude|except|without)\s+(?!brand|branded|the brand|non)([a-z0-9][a-z0-9 .+-]{1,40}?)(?=$|[,.?;]|\s+(?:in|for|from|during|over|by|sorted|and|last|this|past|previous)\b)/;
const CONTAINS_PHRASE = /\b(?:containing|contain|that contain|with the (?:word|term)|including the (?:word|term)|mentioning)\s+([a-z0-9][a-z0-9 .+-]{1,40}?)(?=$|[,.?;]|\s+(?:in|for|from|during|over|with|by|sorted|ranked|and|on|last|this|past|previous|that|since|between|which|who)\b)/;
/** The question without literal text (quotes, "containing …", "excluding …", URL paths), which never names a topic. */
// A quote goes together with its "containing"; otherwise the words after it would be taken for the literal.
const QUOTED = /(?:\b(?:not\s+)?(?:containing|contains?|mentioning|including|excluding|exclude|except|without|minus|(?:with|including)\s+the\s+(?:word|term))\s+)?(?:["“”][^"“”]{2,60}["“”]|(?<=\s)'[^']{2,60}'(?=\W|$))/g;
const withoutLiterals = (text: string) => text.replace(QUOTED, ' ').replace(CONTAINS_PHRASE, ' ').replace(EXCLUDES, ' ').replace(/(^|\s)\/[a-z0-9][a-z0-9\-_/.]*/g, ' ');

function detectFilters(prompt: string, text: string, entity: Entity, clientId: string): IntentFilters {
  const filters: IntentFilters = { brand: null, queryContains: [], queryExcludes: [], pageContains: null, positionMin: null, positionMax: null, device: null, country: null, minClicks: null, maxClicks: null, minImpressions: null, maxImpressions: null, minCtr: null, maxCtr: null, highImpressionsLowCtr: LOW_CTR_OPPORTUNITY.test(text) };
  if (/\bnon[- ]?brand(?:ed)?\b|\bunbranded\b|\bgeneric (?:keywords?|quer(?:y|ies)|terms?)\b|\b(?:without|excluding|exclude|excl\.?) (?:the )?brand(?:ed)?\b/.test(text)) filters.brand = 'non_branded';
  else if (/\bbrand(?:ed)? (?:keywords?|quer(?:y|ies)|terms?|search(?:es)?)\b|\bbranded\b/.test(text)) filters.brand = 'branded';
  // Quoted text is a keyword filter: "keywords containing "vpn"".
  for (const match of prompt.matchAll(/["“”']([^"“”']{2,60})["“”']/g)) {
    const before = prompt.slice(Math.max(0, (match.index ?? 0) - 25), match.index).toLowerCase();
    (/\b(excluding|exclude|without|except|not containing|minus)\s*$/.test(before) ? filters.queryExcludes : filters.queryContains).push(match[1].trim().toLowerCase());
  }
  const contains = text.match(/\b(?:containing|contain|that contain|with the (?:word|term)|including the (?:word|term)|mentioning)\s+([a-z0-9][a-z0-9 .+-]{1,40}?)(?=$|[,.?;]|\s+(?:in|for|from|during|over|with|by|sorted|ranked|and|on|last|this|past|previous|that|since|between|which|who)\b)/);
  if (contains && !filters.queryContains.length) filters.queryContains.push(contains[1].trim());
  const excludes = text.match(EXCLUDES);
  const excluded = excludes && !/^(?:any|a|the)\b/.test(excludes[1]) ? excludes[1].trim() : null;
  const excludedCategory = excluded ? findCategory(excluded, clientId) : null;
  if (excludedCategory) filters.excludeCategories = [excludedCategory.name];
  else if (excluded && !filters.queryExcludes.length) filters.queryExcludes.push(excluded.replace(/\s+(?:keywords?|quer(?:y|ies)|terms?)$/, ''));
  if (entity !== 'pages') { filters.queryContains = filters.queryContains.slice(0, 3); } else if (filters.queryContains.length) { filters.pageContains = filters.queryContains[0]; filters.queryContains = []; }
  const path = prompt.match(/(?:^|\s)(\/[a-z0-9][a-z0-9\-_/.]*)/i);
  if (path) filters.pageContains = path[1];
  const range = text.match(/\b(?:positions?|rank(?:ing|ed|s)?)\s+(?:between\s+)?(\d{1,3})\s*(?:-|–|to|and)\s*(\d{1,3})\b/);
  if (range) { filters.positionMin = Math.min(Number(range[1]), Number(range[2])); filters.positionMax = Math.max(Number(range[1]), Number(range[2])); }
  else if (/\bposition (?:1|one)\b(?!\s*(?:-|–|to|and|through)\s*\d)/.test(text)) { filters.positionMin = 1; filters.positionMax = 1; }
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
    // "in Germany or in India": every country that is named, not only the first one.
    if (filters.country) {
      const escaped = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'); const group = text.match(new RegExp(`\\b(?:in|from|for|between|of)\\s+(?:the\\s+)?(?:${escaped})(?![a-z])(?:\\s*(?:,|and|or|vs\\.?|versus|with|than|to)(?:\\s+(?:and|or))?\\s+(?:(?:in|from|for)\\s+)?(?:the\\s+)?(?:${escaped})(?![a-z]))+`));
      const codes = group ? [...new Set([...group[0].matchAll(new RegExp(`(?<![a-z])(?:${escaped})(?![a-z])`, 'g'))].map(match => index.get(match[0])!))] : [];
      if (codes.length > 1) { filters.countries = codes.slice(0, 10).map(code => ({ code, name: countryName(code) })); filters.country = null; }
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

export function describeRequest(intent: Pick<QueryIntent, 'entity' | 'limit' | 'filters' | 'sort' | 'answerKind'> & Partial<Pick<QueryIntent, 'compareTopics' | 'bothDirections' | 'keywordPages'>>, clientId = DEFAULT_CLIENT_ID): string {
  const subject = Boolean(intent.filters.topics?.length || intent.filters.sections?.length);
  if (intent.compareTopics?.length) return `${intent.filters.brand ? `${intent.filters.brand === 'branded' ? 'Branded' : 'Non-branded'} search performance` : 'Search performance'}: ${joinNames(intent.compareTopics)}`;
  const noun: Record<Entity, string> = { keywords: 'keywords', pages: 'pages', device: 'performance by device', country: 'countries', searchAppearance: 'search appearance types', trend: 'performance trend', overview: 'search performance' };
  if (subject) {
    noun.keywords = subjectNoun('keywords', intent.filters, clientId); noun.pages = subjectNoun('pages', intent.filters, clientId);
    const about = subjectNoun('performance', intent.filters, clientId);
    for (const entity of ['device', 'searchAppearance', 'trend', 'overview'] as const) noun[entity] += ` of ${about}`;
    noun.country = `countries for ${about}`;
  }
  if (intent.filters.pages?.length) noun.keywords = listedPages(intent.filters.pages.length, true);
  const brand = intent.filters.brand === 'non_branded' ? 'non-branded ' : intent.filters.brand === 'branded' ? 'branded ' : '';
  const metricLabel: Record<string, string> = { clicks: 'clicks', impressions: 'impressions', ctr: 'CTR', position: 'average position', click_change: 'click change', position_change: 'position change' };
  const sorted = intent.sort.metric === 'position_change' ? (intent.bothDirections ? ' with the largest ranking movements' : intent.sort.direction === 'asc' ? ' that dropped most in ranking' : ' that improved most in ranking') : intent.sort.metric === 'click_change' ? (intent.sort.direction === 'asc' ? ' that lost the most clicks' : ' that gained the most clicks') : intent.sort.metric === 'position' ? ` by ${intent.sort.direction === 'asc' ? 'best' : 'worst'} average position` : ` by ${intent.sort.direction === 'asc' ? 'lowest ' : ''}${metricLabel[intent.sort.metric]}`;
  if (intent.filters.highImpressionsLowCtr && (intent.entity === 'keywords' || intent.entity === 'pages')) return `${intent.limit ? `Top ${intent.limit} ` : ''}${brand}${noun[intent.entity]} with high impressions and low CTR`.replace(/^./, c => c.toUpperCase());
  if (intent.keywordPages) return `${intent.limit ? `Top ${intent.limit} ` : ''}${brand}${subject ? subjectNoun('keywords', intent.filters, clientId) : 'keywords'} with their pages${sorted}`.replace(/^./, c => c.toUpperCase());
  if (intent.entity === 'keywords' || intent.entity === 'pages' || intent.entity === 'country') return `${intent.limit ? `Top ${intent.limit} ` : ''}${brand}${noun[intent.entity]}${sorted}`.replace(/^./, c => c.toUpperCase());
  return noun[intent.entity].replace(/^./, c => c.toUpperCase());
}

const wholeMonth = (range: Range) => wholeMonths(range) === 1;
const COMPARED_WITH_MONTH = new RegExp(`\\b(?:with|to|vs\\.?|versus|against|than)\\s+(?:in\\s+)?${MONTH_RE}\\b`);
const COMPARED_WITH_RANGE = new RegExp(`\\b(?:with|vs\\.?|versus|against|than|compar\\w*(?:\\s+(?:that|this|it))?\\s+to)\\s+(?:the\\s+)?(?:period\\s+)?(?:from\\s+|between\\s+)?${MONTH_RE}(?:\\s+\\d{4})?\\s*(?:to|through|until|and|-|–|—)\\s*${MONTH_RE}\\b`);

/** A question that leans on the one before: "and …", "what about …". */
const BOTH_PERIODS = /\b(?:both|(?:these|those|the) two)(?: of)?(?: the| these| those)? (?:months?|periods?|weeks?|quarters?|years?)\b|\bcompare (?:them both|both(?: of them)?|the two)[ .?!]*$/;
const FOLLOW_UP = /^(?:and|also|now|then|what about|how about|ok|okay)\b/;
const ADDS_SOURCE = /^(?:(?:and|now|then|also|please|ok|okay|can you|could you) )*(?:add|include|overlay|combine|versus|vs\.?|against|alongside)\b/;
const OTHER_SOURCE = /\b(?:other|another|different|both|second|all the) (?:data )?(?:sources?|providers?|tools?|platforms?)\b/;
/** "Compare that with GA4", "how does it compare with Semrush?", "add Ahrefs backlinks". */
const joinsPrevious = (text: string) => ADDS_SOURCE.test(text) || (/\b(?:compar\w*|vs\.?|versus|against|alongside|together with|combined? with|side by side|next to)\b/.test(text) && (/\b(?:it|this|that|these|those|them|same)\b/.test(text) || /^(?:(?:and|now|then|please) )*(?:compare|combine) (?:with|to|against)\b/.test(text) || /\bhow (?:does|do) [\w ]{2,24} compare\b/.test(text)));
const SOURCE_EXAMPLE: Partial<Record<SourceId, string>> = { gsc: 'Show search performance from Search Console', ga4: 'Show website sessions from GA4', ahrefs: 'Show tracked keyword rankings from Ahrefs', semrush: 'Show the Semrush traffic estimate' };

export type InterpretOptions = { finalizedThrough: string; prior?: { range: Range; intent?: QueryIntent | null; /** Pages in the previous answer's table. */ pages?: string[] } | null; clientId?: string };

export function interpretQuestion(prompt: string, options: InterpretOptions): QueryIntent {
  const read = readableQuestion(prompt, options.clientId ?? DEFAULT_CLIENT_ID); prompt = read.text;
  const client = loadClientConfig(options.clientId ?? DEFAULT_CLIENT_ID);
  const text = prompt.toLowerCase().replace(/\s+/g, ' ').trim();
  const previousIntent = options.prior?.intent ?? null;
  // Topics and website sections are read first, so that "articles" or "network security" is not taken for something else.
  const { found: categories, rest } = detectCategories(withoutLiterals(text), client.id);
  const names = [...new Set(categories.map(item => item.category.name))].slice(0, 5);
  const core = rest.replace(/\s+/g, ' ').trim();
  const explicitClient = client.aliases.some(alias => text.includes(alias));
  let sources = detectSources(text, client, detectEntity(core), names.length > 0);
  // The previous sources stay when the question adds one to them; otherwise its own figures decide.
  const previousSources = previousIntent?.sources.selected ?? [];
  const joins = previousSources.length > 0 && Boolean(sources.decided) && joinsPrevious(text) && [...sources.selected, ...sources.unavailable.map(item => item.id)].some(id => !previousSources.includes(id));
  if (joins) sources = { ...detectSources(text, client, detectEntity(core), names.length > 0, previousSources), reason: 'the sources of the previous answer and the one added to them' };

  // Period: the question, then the conversation, then the previous complete month.
  // "What about the previous month?" in a conversation means the month before the one just discussed.
  const earlier = options.prior ? precedingInConversation(text, options.prior.range) : null;
  let found = earlier ?? resolvePeriod(prompt, options.finalizedThrough);
  // A follow-up naming a period inside the previous answer's longer period ("how did November compare with
  // the peak month?") is answered from that period's data, not a new, narrower retrieval. Any other question that
  // names a period ("show performance for November 2026") is about exactly that period.
  const prior = options.prior?.range;
  // "Compare both months": the two periods just discussed, the later one against the earlier one.
  if (!found && prior && BOTH_PERIODS.test(text) && previousIntent?.earlierRange) {
    const [first, second] = [previousIntent.earlierRange, prior].sort((a, b) => a.start.localeCompare(b.start));
    found = { range: second, comparison: first, reason: 'the two periods just discussed', consumed: [], clipped: previousIntent.period.partial && second === prior } as PeriodResult;
  }
  // "Did it fall between October and November?": the later month against the earlier one, not both as one period.
  if (found && !found.comparison && wholeMonths(found.range) === 2 && new RegExp(`\\b(?:between|from)\\s+${MONTH_RE}(?:\\s+\\d{4})?\\s+(?:and|to)\\s+${MONTH_RE}\\b`).test(text) && /\b(?:f[ae]ll\w*|dr[o]p\w*|declin\w*|decreas\w*|los[et]\w*|lost|gr[eo]w\w*|ris\w+|rose|increas\w*|gain\w*|improv\w*|chang\w*|differ\w*)\b/.test(text)) {
    const last = `${found.range.end.slice(0, 7)}-01`; found = { ...found, range: { start: last, end: found.range.end }, comparison: { start: found.range.start, end: addDays(last, -1) } };
  }
  // "Compare that with October": the only month named is the comparison; the report period is the one under discussion.
  if (found && !found.comparison && (wholeMonth(found.range) ? COMPARED_WITH_MONTH.test(text) : wholeMonths(found.range) > 1 && COMPARED_WITH_RANGE.test(text))) {
    const base = prior ?? previousCompleteMonth(options.finalizedThrough);
    if (found.range.end < base.start) found = { ...found, range: base, comparison: found.range, reason: prior ? 'same period as the previous answer' : 'previous complete calendar month (no period was specified)', clipped: false };
  }
  // Weeks, days and dates written out always apply, and "more than 100 clicks" compares nothing.
  if (found && prior && !found.comparison && wholeMonths(found.range) > 0 && /\b(compar\w*|vs\.?|versus|against|than(?!\s+[\d,.]+)|relative to)\b/.test(text) && found.range.start >= prior.start && found.range.end <= prior.end && dayCount(found.range) < dayCount(prior)) found = null;
  const followUp = Boolean(options.prior) && !found;
  let range = found?.range ?? options.prior?.range ?? previousCompleteMonth(options.finalizedThrough);
  let basis: QueryIntent['period']['basis'] = found ? 'question' : options.prior ? 'conversation' : 'default';
  let reason = found ? found.reason : options.prior ? 'same period as the previous answer' : 'previous complete calendar month (no period was specified)';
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
  let comparesSources = sources.selected.length + sources.unavailable.length >= 2 && /\b(compar\w*|vs\.?|versus|against)\b/.test(text) && !found?.comparison;
  let comparison: ComparisonPolicy = comparesSources ? { requested: false, kind: null, reason: 'the question compares data sources, not periods' } : found?.comparison
    ? { requested: true, kind: 'custom', custom: found.comparison, reason: `question compares ${describePeriod(range)} with ${describePeriod(found.comparison)}` }
    : comparisonPolicy(earlier || found?.consumed.some(re => re.source.includes('(last|previous|prior) (calendar )?month') || re.source.includes('week\\b') || re.source.includes('?year\\b')) ? stripped : text, range);

  // "Compared with the previous month" during a longer period: its last month against the month before, not three months against one.
  if (!found && prior && comparison.kind === 'previous_month' && wholeMonths(range) > 1) {
    range = { start: `${range.end.slice(0, 7)}-01`, end: range.end }; basis = 'question'; reason = 'last month of the period under discussion, to compare it with the month before';
  }

  const COMPARES = /\b(?:compar\w*|vs\.?|versus|against|difference between)\b/;
  const topicNames = names.filter(name => findCategory(name, client.id)?.kind === 'topic'); const sectionNames = names.filter(name => !topicNames.includes(name));
  let entity = detectEntity(core);
  const wantsDistribution = /\b(ranking|position|rank)s?\s+distribution\b|\bdistribution of (?:rankings?|positions?)\b|\bhow many (?:keywords?|quer(?:y|ies)) (?:rank|are in|sit)\b|\b(?:rank(?:ing)?|position|keyword) (?:buckets?|bands?)\b/.test(text);
  if (entity === 'overview' && (wantsDistribution || RANK_MOVEMENT.test(core))) entity = 'keywords';
  // "Top articles", "which product pages lost clicks": the section itself names the pages.
  if (entity === 'overview' && sectionNames.length && (detectLimit(core) || detectSort(core, 'pages').explicit || /\b(?:top|best|worst|list|which)\b/.test(core))) entity = 'pages';
  const pagesNamed = categories.some(item => new RegExp(`${item.text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(?:(?:category|section|content|landing|web|website|product|solution)\\s+)*(?:pages?|urls?|section|content|category|articles?)\\b`).test(text));
  // "SASE page performance": the totals of those pages, with the pages listed.
  const withPages = names.length > 0 && entity === 'pages' && !detectLimit(core) && !detectSort(core, 'pages').explicit && !COMPARES.test(core) && /\bpages?\s+(?:performance|summary|overview|report|traffic)\b|\bperformance\s+(?:of|for)\b/.test(core) && !/\b(?:top|best|worst|which|list)\b/.test(core);
  if (withPages) entity = 'overview';
  // "SASE keyword trend": the topic's keywords over time, not a list.
  const keywordTrend = names.length > 0 && entity === 'keywords' && /\b(?:trends?|over time|histor\w*|month by month|(?:by|per|each) (?:day|week|month|quarter)|daily|weekly|monthly|quarterly)\b/.test(core) && !detectLimit(core) && !detectSort(core, 'keywords').explicit;
  if (keywordTrend) entity = 'trend';
  // "Now show them by clicks": a follow-up that refers back keeps the previous subject.
  const namedMetrics = METRIC_WORDS.filter(([, re]) => new RegExp(`\\b(?:${re.source})\\b`).test(text));
  const refersToAnswer = /\b(?:this|that)\b(?!\s+(?:week|month|quarter|year|period|day))/.test(core);
  const refersBack = /\b(them|those|these|they|it|same|that list|the list|instead)\b/.test(text);
  // "And last week?" or "What about October?" asks the previous question again for another period.
  const samePeriodless = Boolean(found) && /^(?:and|also|now|then|what about|how about|ok|okay)\b/.test(text) && !namedMetrics.length && text.split(' ').length <= 8;
  // "Show this in a table": the same answer, laid out as asked.
  const sameAnswer = Boolean(previousIntent) && followUp && entity === 'overview' && !names.length && !namedMetrics.length && !sources.explicit && (refersToAnswer || refersBack) && /\b(?:tables?|charts?|graphs?|list)\b/.test(text) && !COMPARES.test(text) && text.split(' ').length <= 12;
  if (sameAnswer && !comparison.kind && previousIntent!.comparison.requested) comparison = previousIntent!.comparison;
  const continues = Boolean(previousIntent) && entity === 'overview' && (sameAnswer || (followUp && (refersBack || (/\b(?:only|just)\b/.test(text) && !namedMetrics.length && text.split(' ').length <= 6))) || (Boolean(found) && refersBack && /\b(same|them|those|these)\b/.test(text)) || samePeriodless
    // "What about SD-WAN?", "Compare that with ZTNA": the same question about another topic.
    || (names.length > 0 && !withPages && !keywordTrend && (/^(?:and|also|now|then|what about|how about|ok|okay)\b/.test(text) || /^(?:please )?compare (?:with|to|against)\b/.test(text) || refersBack || refersToAnswer))
    || (followUp && /^(?:now |and |then |please )*(?:exclude|excluding|without|remove|only|just)\b/.test(text)));
  if (continues) entity = previousIntent!.entity;
  // Added to a list of pages, devices or countries: the same list from both. GA4 has no list of keywords, so totals are compared.
  if (joins && entity === 'overview' && ['pages', 'device', 'country'].includes(previousIntent!.entity)) entity = previousIntent!.entity;
  if (joins && entity === 'keywords' && detectEntity(core) !== 'keywords' && sources.selected.includes('ga4')) entity = 'overview';
  let sort = detectSort(core, entity);
  // The same list keeps its ranking unless the question names another one.
  if ((followUp || continues) && previousIntent && entity === previousIntent.entity && !sort.explicit && previousIntent.sort.explicit && previousIntent.sort.metric !== 'click_change' && previousIntent.sort.metric !== 'position_change') sort = previousIntent.sort;
  const filters = detectFilters(prompt, text, entity, client.id);
  if (filters.countries && (entity === 'overview' || entity === 'trend')) entity = 'country';
  else if (filters.countries) {
    // A list of keywords or pages is for one country at a time.
    const [first, ...others] = filters.countries; filters.country = first; delete filters.countries;
    sources = { ...sources, periodGaps: [...sources.periodGaps, `This list is for ${first.name} only. Ask the same question for ${joinNames(others.map(item => item.name))} to compare them.`] };
  }
  const limit = detectLimit(core);
  // "Top 10 for last week" names no subject: keywords are the usual list, and the answer says so.
  const assumedKeywords = entity === 'overview' && limit !== null && /\b(?:top|best|worst|leading|bottom)\b/.test(text);
  // In a conversation it is about the list, or the source, just discussed.
  const bareTop = assumedKeywords && Boolean(previousIntent) && !joins && !sources.explicit && !namedMetrics.length && !names.length && !filters.queryContains.length;
  const sameList = bareTop && previousIntent!.sources.selected.join() === 'gsc' && ['pages', 'country', 'device'].includes(previousIntent!.entity);
  if (assumedKeywords) entity = sameList ? previousIntent!.entity : 'keywords';
  // Topics: those in the question, else those under discussion, unless the question is about the whole site or starts afresh.
  const previousNames = previousIntent ? [...previousIntent.compareTopics, ...(previousIntent.compareTopics.length ? [] : [...(previousIntent.filters.topics ?? []), ...(previousIntent.filters.sections ?? [])])] : [];
  const wholeSite = /\b(?:overall|entire|whole|site[- ]?wide|property[- ]level|all (?:of )?(?:the )?(?:site|website|topics|categories))\b/.test(core) || new RegExp(`\\b(?:${client.aliases.map(alias => alias.replace(/\./g, '\\.')).join('|')})(?:'s)?\\s+(?:(?:total|search|organic|website|site)\\s+)*(?:performance|traffic|clicks|impressions|visibility)\\b`).test(core);
  const startsAfresh = Boolean(found) && !earlier && entity !== 'overview' && !continues && !refersBack && !refersToAnswer && !/^(?:and|also|now|then|what about|how about|ok|okay)\b/.test(text);
  // "The keywords for those pages": exactly the pages in the previous answer, not their topic.
  const thosePages = sources.selected.includes('ahrefs') && entity !== 'pages' && !names.length && /\b(?:their|those|these|them)\b/.test(core) && options.prior?.pages?.length ? options.prior.pages : entity === 'keywords' && !names.length && /\b(?:those|these|them|the same|the listed|the above|the declining|the losing|(?:its|their))\b[^.?!]*\bpages?\b|\bpages?\s+(?:above|listed)\b/.test(core) ? options.prior?.pages ?? [] : [];
  const inherits = !names.length && !thosePages.length && previousNames.length > 0 && !wholeSite && !startsAfresh;
  const isSection = (name: string) => findCategory(name, client.id)?.kind === 'section';
  const asksComparison = COMPARES.test(core) && !found?.comparison;
  // "SASE compared with the previous month" compares periods of one topic, whatever was discussed before.
  const comparesPeriods = (Boolean(comparison.kind) && !refersBack) || /\b(?:compar\w*(?:\s+(?:to|with|against))?|vs\.?|versus|against)\s+(?:the\s+|a\s+|its\s+)?(?:last|previous|prior|preceding|earlier|same|year|month|week|quarter|january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(core);
  let compareTopics: string[] = [];
  if (names.length >= 2 && !(topicNames.length && sectionNames.length === 1) && (asksComparison || entity === 'overview' || entity === 'trend')) compareTopics = names;
  else if (names.length === 1 && asksComparison && !comparesPeriods && previousNames.length && !previousNames.includes(names[0])) compareTopics = [...previousNames, ...names].slice(0, 5);
  else if (inherits && previousIntent!.compareTopics.length && entity !== 'pages' && !(entity === 'keywords' && !continues)) compareTopics = previousIntent!.compareTopics;
  // "Only the Cyberglossary pages" narrows the topic under discussion; any other name replaces it.
  const narrows = sectionNames.length === names.length && /\b(?:only|just|within)\b/.test(core) && !compareTopics.length;
  const subject = compareTopics.length ? [] : names.length ? [...(narrows ? previousNames.filter(name => !isSection(name)) : []), ...names] : inherits ? previousNames : [];
  const subjectFilters = { topics: subject.filter(name => !isSection(name)), sections: subject.filter(isSection), excludeCategories: filters.excludeCategories ?? [], related: /\b(?:related|semantic\w*|similar|associated)\b/.test(core) && entity === 'keywords' && !pagesNamed };
  // Lists of keywords match a topic on the keyword; performance and pages match it on the page URL.
  const matchOn: MatchOn | null = !(subject.length || compareTopics.length) ? null : pagesNamed || withPages || entity === 'pages' ? 'pages' : entity === 'keywords' || keywordTrend || /\b(?:keywords?|quer(?:y|ies)|search terms?|searches)\b/.test(core) ? 'queries' : inherits && previousIntent!.entity !== 'pages' && previousIntent!.filters.matchOn && previousIntent!.entity !== 'overview' ? previousIntent!.filters.matchOn : 'pages';
  // Topics compared with each other, not periods, unless a period to compare with is named as well.
  if (compareTopics.length && !comparison.kind) comparison = { requested: false, kind: null, reason: 'the question compares topics, not periods' };
  const metrics = namedMetrics.map(([metric]) => metric);
  const granularity: Grain | null = /\b(quarterly|by quarter|per quarter|each quarter|quarter[- ]over[- ]quarter|quarter by quarter)\b/.test(text) ? 'quarter' : /\b(yearly|annual(?:ly)?|by year|per year|each year)\b/.test(text) ? 'year' : /\b(daily|by day|per day|each day)\b/.test(text) ? 'day' : /\b(weekly|by week|per week|each week|week[- ]over[- ]week)\b/.test(text) ? 'week' : /\b(monthly|by month|per month|each month|month[- ]over[- ]month|month by month)\b/.test(text) ? 'month' : null;

  // GA4, Ahrefs and Semrush reports. A follow-up keeps the previous sources only when they can answer it.
  const namesFigures = /\b(?:clicks?|impressions?|ctr|click-through|search console|gsc|semrush|brand\w*)\b/.test(text); const leansBack = FOLLOW_UP.test(text) || refersBack || refersToAnswer;
  const context: PlanContext = { selected: sources.selected, entity, asked: assumedKeywords ? entity : detectEntity(core), joins, bareTop, follows: Boolean(previousIntent) && !wholeSite && !startsAfresh && (continues || followUp || leansBack), hasSubject: subject.length > 0 || compareTopics.length > 0, limit, compares: COMPARES.test(core), previous: previousIntent?.providers ?? null, previousSources, carries: Boolean(previousIntent) && !joins && !sources.explicit && !namesFigures && !wholeSite && !startsAfresh && (sources.open ? leansBack : sources.selected.join() === 'gsc' && !sources.unavailable.length && (continues || followUp || leansBack || text.split(' ').length <= 8)) };
  const carried = carryPlan(text, context);
  if (carried) sources = { ...sources, selected: carried.sources, reason: 'the same sources as the previous answer', unavailable: [], notes: notesFor(carried.sources), ...(!found && previousIntent ? { semrushSnapshot: previousIntent.sources.semrushSnapshot } : {}) };
  const planned = carried ? carried.plan : joins ? joinPlan(text, context) : planProviders(text, context);
  const named = leadFigures(text); const lead = named.length ? named : carried?.plan?.lead ?? []; const providers = planned && lead.length ? { ...planned, lead } : planned;
  if (bareTop && providers && carried) entity = providers.calls.some(call => call.input.list === 'session_start_pages' || call.input.list === 'landing_pages' || call.input.list === 'pages') ? 'pages' : providers.semrush === 'pages' ? 'pages' : previousIntent!.entity === 'overview' ? 'keywords' : previousIntent!.entity;
  if (providers) {
    // Reports of one source side by side, or change that the question asks for: compare whole periods.
    const joined = providers.calls.some(call => call.name === 'page_comparison' || call.input.sort_by === 'change');
    if ((joined || (!comparison.requested && providers.calls.length > 0 && /\b(?:grow\w*|grew|chang\w*|gain\w*|declin\w*|increas\w*|decreas\w*|drop\w*|fell|rose|lost)\b/.test(text) && asksForChange(text))) && !comparison.kind) comparison = withDefaultComparison({ requested: true, kind: null, reason: 'the question asks about change' }, range);
    if (carried && comparison.requested) comparesSources = false;
    // New and lost links are a list of changes already; without another period, the latest one is shown.
    if (providers.calls.length && providers.calls.every(call => call.input.list === 'new_and_lost') && !found && !COMPARES.test(text)) comparison = { requested: false, kind: null, reason: 'the list itself shows what is new and lost' };
    // Desktop next to mobile compares devices, not periods.
    if (!comparison.kind && new Set(providers.calls.map(call => call.input.device).filter(Boolean)).size > 1) comparison = { requested: false, kind: null, reason: 'the question compares devices, not periods' };
    // Asked for something only Search Console records: its list is shown, with the reason.
    if (!providers.calls.length && !providers.semrush) sources = { ...sources, selected: ['gsc'] };
  }

  // "How many keywords rank in the top 10?" asks for a count within a range, not for ten keywords.
  const countsRange = wantsDistribution && filters.positionMax !== null && (!limit || limit === filters.positionMax);
  let answerKind: AnswerKind;
  const changeQuestion = comparison.requested || sort.metric === 'click_change' || sort.metric === 'position_change';
  // Asked about change without naming a period: whole months are compared with whole calendar months.
  // (A follow-up inside a longer history, e.g. "compare with the peak month", is answered from that history instead.)
  if (changeQuestion && !comparison.kind && !comparesSources && !(basis === 'conversation' && wholeMonths(range) !== 1)) comparison = withDefaultComparison(comparison, range);
  if (!sources.selected.length) answerKind = 'unavailable';
  else if (compareTopics.length) answerKind = 'comparison';
  else if (providers?.gscIncluded) answerKind = 'ranking';
  else if (comparesSources || sources.selected.length > 1) answerKind = 'report';
  else if (providers?.calls.length) answerKind = providers.calls.some(call => call.input.list) ? 'ranking' : comparison.requested || providers.calls.length > 1 ? 'comparison' : 'summary';
  else if (providers?.semrush) answerKind = 'ranking';
  else if (/\b(report|executive summary|comprehensive|full analysis|marketing performance|deep dive)\b/.test(text)) answerKind = 'report';
  else if (countsRange || (wantsDistribution && !limit && !/\btop\b/.test(text))) answerKind = 'distribution';
  else if ((entity === 'keywords' || entity === 'pages') && (limit || sort.explicit || /\b(top|best|worst|most|least|highest|lowest|leading)\b/.test(text))) answerKind = changeQuestion && (sort.metric === 'click_change' || sort.metric === 'position_change') ? 'comparison' : 'ranking';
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
    comparison, entity, metrics, sort, limit: answerKind === 'ranking' || answerKind === 'comparison' ? limit ?? (entity === 'country' ? 20 : entity === 'keywords' || entity === 'pages' ? ((followUp || continues) && previousIntent?.limit ? previousIntent.limit : 10) : limit) : countsRange ? null : limit,
    filters, granularity, answerKind, wantsDistribution, clarification, issue, assumption: null, description: '', ...(providers ? { providers } : {}), compareTopics, withPages, ...(changeQuestion && (entity === 'keywords' || entity === 'pages') && /\b(?:why|overall|in total)\b/.test(text) ? { withTotals: true } : {}), keywordPages: (entity === 'keywords' || entity === 'pages') && !compareTopics.length && KEYWORD_PAGES.test(core), unresolved: { words: [], term: null, asCategory: false },
    bothDirections: sort.metric === 'position_change' ? RANK_UP.test(core) === RANK_DOWN.test(core) : sort.metric === 'click_change' && /\b(gain\w*|grew|increas\w*|rose|won)\b/.test(text) && /\b(lost|los(?:e|ing|ers?)|declin\w*|drop\w*|decreas\w*|fell)\b/.test(text),
  };
  // A follow-up keeps the previous question's filters unless it states new ones ("now only mobile").
  if ((followUp || continues) && options.prior?.intent && entity === options.prior.intent.entity) {
    const previous = options.prior.intent.filters;
    intent.filters = { ...previous, ...Object.fromEntries(Object.entries(filters).filter(([, value]) => Array.isArray(value) ? value.length : value !== null && value !== false)) } as IntentFilters;
  } else if (previousIntent && !wholeSite && !startsAfresh) {
    // The same subject seen another way, or in another source, keeps who searched and from where.
    const previous = previousIntent.filters;
    intent.filters = { ...filters, device: filters.device ?? (entity === 'device' ? null : previous.device), country: filters.country ?? (entity === 'country' ? null : previous.country), brand: filters.brand ?? (entity === 'keywords' || entity === 'overview' || entity === 'trend' ? previous.brand : null) };
  }
  intent.filters = { ...intent.filters, ...subjectFilters, matchOn, excludeCategories: subjectFilters.excludeCategories.length ? subjectFilters.excludeCategories : continues || followUp ? previousIntent?.filters.excludeCategories ?? [] : [] };
  if (filters.country || entity !== 'country') delete intent.filters.countries;
  if (thosePages.length) intent.filters.pages = thosePages; else if (names.length || wholeSite) delete intent.filters.pages;
  if (thosePages.length && providers) intent.filters.pages = thosePages.slice(0, 100);
  if (providers) { sources = { ...sources, periodGaps: [...sources.periodGaps, ...providers.notes, ...providerLimits(providers, intent)] }; intent.sources = sources; }
  intent.unresolved = unresolvedWords(providers || sources.unavailable.length ? withoutProviderWords(core) : core, client, Boolean(found));
  const providerSubject = joinNames([...compareTopics, ...subject]);
  intent.description = providers && (providers.calls.length || providers.semrush) ? `${providers.calls.length ? (sources.selected.length > 1 && !providers.gscIncluded ? 'Performance' : providers.description) : providers.description}${providerSubject ? `: ${providerSubject}` : ''}${thosePages.length ? `, ${listedPages(thosePages.length, true)}` : ''}${sources.selected.length > 1 ? ` (${sources.selected.map(id => sourceLabel(client, id)).join(', ')})` : ''}`
    : sources.selected.length > 1
    ? `${entity === 'keywords' ? 'Keyword performance' : 'Performance'}: ${sources.selected.map(id => sourceLabel(client, id)).join(' and ')}`
    : sources.selected[0] === 'semrush' ? `Semrush ${entity === 'keywords' ? 'keyword rankings' : 'search visibility'}` : intent.bothDirections && sort.metric === 'click_change' ? `Top ${intent.limit ?? 10} ${subjectNoun(entity === 'keywords' ? 'keywords' : 'pages', intent.filters, client.id)} gaining and losing clicks` : describeRequest(intent, client.id);
  const rankedList = !providers && answerKind === 'ranking' && (entity === 'keywords' || entity === 'pages');
  // Semrush has no clicks, impressions or CTR, so its list is never described as ranked by them.
  if (rankedList && entity === 'keywords' && sources.selected.join() === 'semrush') intent.assumption = 'Shown in the order Semrush supplied them. This is a sample of keywords with estimated positions, not a ranking by clicks.';
  else if (rankedList && !sort.explicit && !filters.highImpressionsLowCtr && sources.selected.includes('gsc')) intent.assumption = `${assumedKeywords ? 'Showing keywords, ranked' : 'Ranked'} by clicks${namedMetrics.some(([metric]) => metric === 'position') ? '; the Avg position column shows where each one ranks' : ''}. You can also ask for a ranking by impressions, CTR or average position.`;
  const rules = [...compareTopics, ...subject];
  // Semrush estimates cover the whole website; that a topic does not apply to them is said below.
  if (rules.length && sources.selected.join() !== 'semrush') {
    const inheritedNote = inherits ? `Continuing with ${joinNames(rules)} from the previous question; ask for overall performance to see the whole site.` : '';
    intent.assumption = [inheritedNote, shortRule(rules, matchOn ?? 'pages', client.id, subjectFilters.related), intent.assumption].filter(Boolean).join(' ');
  }
  // Nothing in the question relates to search performance: ask, instead of answering something else.
  if (!providers && !intent.clarification && answerKind !== 'unavailable' && !found && entity === 'overview' && !names.length) {
    const smallTalk = /^(?:hi|hello|hey|thanks?|thank you|ok|okay|test|testing|help|yes|no|good (?:morning|afternoon|evening))\b[\s!.?a-z]{0,20}$/.test(text);
    if (smallTalk || (!options.prior && !SEARCH_VOCABULARY.test(text))) {
      const short = smallTalk || text.split(' ').length <= 4;
      intent.clarification = short ? 'What would you like to see? Tell me the subject, such as keywords, pages, countries or overall performance, and the period if you need a specific one.' : `I can answer questions about ${client.name}'s search performance: clicks, impressions, CTR, average position, keywords, landing pages, countries and devices. This question seems to be about something else.`;
      intent.issue = { kind: short ? 'ambiguous' : 'unsupported', suggestions: [] };
    }
  }
  // "Use the other source": which one is a guess, so it is asked.
  if (!intent.clarification && OTHER_SOURCE.test(text) && !namedSources(text).length && !namedMetrics.length) {
    const choices = connectedSources(client).filter(id => SOURCE_EXAMPLE[id] && !(previousSources.length === 1 && previousSources[0] === id));
    intent.clarification = `Which source would you like to see? You can choose ${choices.map(id => sourceLabel(client, id)).join(', ').replace(/, ([^,]*)$/, ' or $1')}.`;
    intent.issue = { kind: 'ambiguous', suggestions: choices.map(id => SOURCE_EXAMPLE[id]!) };
    return intent;
  }
  // Only figures that no connected provider supplies: said plainly instead of showing others.
  const absent = missingMetrics(text);
  if (absent.length && entity === 'overview' && !namedMetrics.length && sources.selected.join() === 'semrush') {
    intent.clarification = sources.periodGaps[0] ?? `${absent[0]} is not part of the connected data.`;
    intent.issue = { kind: 'unsupported', suggestions: [...(sourceState(client, 'ahrefs') === 'connected' ? ['What is our domain rating in Ahrefs?'] : []), SOURCE_EXAMPLE.semrush!] };
    return intent;
  }
  // Semrush figures cover the whole domain: the subject and filters in effect do not apply to them.
  if (intent.sources.selected.includes('semrush')) {
    const { filters } = intent; const kept = [...(filters.topics ?? []), ...(filters.sections ?? []), ...(filters.pages?.length || filters.pageContains ? ['the selected pages'] : []), ...(filters.brand ? [filters.brand === 'branded' ? 'branded searches' : 'non-branded searches'] : []), ...(filters.country ? [filters.country.name] : []), ...(filters.device ? [filters.device] : [])];
    if (kept.length) intent.sources.periodGaps.push(`The Semrush estimates cover the whole website, so they are not limited to ${joinNames(kept)}.`);
  }
  // Backlinks were just discussed and Semrush is named next: its data here has none.
  if (!joins && sources.selected.join() === 'semrush' && previousIntent?.providers?.calls.some(call => call.input.report === 'backlinks') && !namesLinkFigures(text) && text.split(' ').length <= 6) intent.sources.periodGaps.push('Semrush data does not include backlinks. These are its traffic and keyword estimates.');
  const earlierRange = !prior ? undefined : prior.start === range.start && prior.end === range.end ? previousIntent?.earlierRange : prior;
  if (earlierRange) intent.earlierRange = earlierRange;
  if (read.corrections.length) intent.assumption = [`Read ${read.corrections.slice(0, 3).map(item => `“${item.from}” as “${item.to}”`).join(', ')}.`, intent.assumption].filter(Boolean).join(' ');
  if (intent.issue) intent.issue.suggestions = suggestionsFor(intent, options.finalizedThrough, found?.invalid ? range : null);
  if (answerKind === 'unavailable') intent.issue = { kind: 'source_unavailable', suggestions: suggestionsFor(intent, options.finalizedThrough, null) };
  return intent;
}

/** One line under the answer: what counts as the topic. The full rules are in the report details. */
export function shortRule(names: string[], on: MatchOn, clientId: string, related: boolean): string {
  const categories = names.map(name => resolveCategory(name, clientId));
  const byQuery = categories.filter(item => matchedOn(item, on) === 'queries'); const byPage = categories.filter(item => matchedOn(item, on) === 'pages');
  const quote = (terms: string[]) => terms.filter(term => /^[\x20-\x7f]+$/.test(term)).map(term => `“${term}”`).join(', ').replace(/, ([^,]*)$/, ' or $1');
  return [
    ...byQuery.map(item => `${item.name} keywords are those containing ${quote([...item.keywords, ...(related ? item.related : [])])}.`),
    ...byPage.map(item => (item.kind === 'section' ? `${pagesOf([item.name])} are those under ${item.paths[0]}.` : `${item.name} pages are those with ${quote(item.urls)} in the URL.`)),
  ].join(' ');
}

/** The period before the one under discussion: "what about the previous month?", "and the week before?". */
function precedingInConversation(text: string, prior: Range): PeriodResult | null {
  if (/\b(?:compar\w*|vs\.?|versus|against|than)\b/.test(text)) return null;
  const match = text.match(/\b(?:previous|prior|preceding)\s+(?:calendar\s+)?(week|month|quarter|year|period)\b|\b(week|month|quarter|year)\s+before\b(?:\s+(?:that|it))?/);
  if (!match || !(/^(?:and|also|now|then|what about|how about|ok|okay|same)\b/.test(text) || text.split(' ').length <= 3)) return null;
  const unit = match[1] ?? match[2]; const start = parse(prior.start);
  let range: Range;
  if (unit === 'month') range = { start: iso(utc(start.getUTCFullYear(), start.getUTCMonth() - 1, 1)), end: iso(utc(start.getUTCFullYear(), start.getUTCMonth(), 0)) };
  else if (unit === 'week') { const monday = mondayOf(prior.start); range = { start: addDays(monday, -7), end: addDays(monday, -1) }; }
  else if (unit === 'quarter') { const quarter = Math.floor(start.getUTCMonth() / 3) * 3; range = { start: iso(utc(start.getUTCFullYear(), quarter - 3, 1)), end: iso(utc(start.getUTCFullYear(), quarter, 0)) }; }
  else if (unit === 'year') { const back = (value: string) => { const date = parse(value); date.setUTCFullYear(date.getUTCFullYear() - 1); return iso(date); }; range = { start: back(prior.start), end: back(prior.end) }; }
  else range = precedingRange(prior);
  return { range, reason: `the ${unit} before the previous answer`, consumed: [new RegExp(match[0], 'g')] };
}

/** Words of a question that code understands or that carry no request of their own. Anything else is reported, never ignored. */
const KNOWN_WORDS = new Set(`a an the and or of in on at to for from by with without as is are was were be been being am do does did done doing has have had having it its this that these those they them their there here i me my we us our you your he she who what which when where why how can could would should will shall may might must let lets please pls kindly just only also too very really more most much many less least few fewer some any all each every both either other others another same such than then now again still yet not no non yes ok okay hi hello hey thanks thank if so because but about into over under between within during per vs versus against via up down out off
show shows showing shown give gives get gets got tell find list display see view want need like know look looks looking check pull fetch provide share send bring brings bringing drive drives driving driven make made create generate prepare build put take help explain describe summarize summarise summary summaries analyze analyse analysis analyses report reports reporting overview insight insights detail details detailed deep dive breakdown breakdowns break split splits mix distribution distributions comprehensive full complete completed quick brief short simple simply exactly exact single
search searches searched searching seo google organic console gsc semrush ga4 bing analytics web website websites site sites property domain traffic visibility performance performances perform performs performed performing result results data dataset table tables csv excel export download chart charts graph number numbers figure figures stat stats statistic statistics metric metrics kpi kpis total totals overall entire whole sum average mean avg rate rates share shares count counts
click clicks impression impressions ctr ctrs position positions rank ranks ranked ranking rankings keyword keywords query queries term terms phrase phrases page pages url urls landing section sections category categories topic topics content article articles post posts device devices mobile desktop tablet tablets country countries market markets region regions appearance appearances rich feature features
top best worst leading bottom highest higher high lowest lower low largest larger biggest bigger greatest strongest strong weakest weak poor poorest good better bad great smallest small maximum minimum max min first second third last next past previous prior preceding recent recently latest current currently newest earlier later before after since until till through ago new old
day days daily week weeks weekly weekend month months monthly quarter quarters quarterly year years yearly annual annually today yesterday date dates period periods time times calendar trailing equivalent equal length ytd mtd qtd wtd yoy mom ending
change changes changed changing compare compares compared comparing comparison comparisons difference differences different gain gains gained gaining gainers lose loses losing lost loss losses losers grow grows grew grown growing growth increase increases increased increasing decrease decreases decreased decreasing decline declines declined declining drop drops dropped dropping fall falls fell fallen rise rises rose risen improve improves improved improving improvement improvements move moves moved moving movement movements movers mover climbed climb jumped slipped shift shifts fluctuation fluctuations worsen worsened trend trends trending pattern patterns history historical peak
brand brands branded unbranded nonbranded nonbrand generic filter filters filtered filtering filtered sort sorted order ordered exclude excluding excluded except include includes including included contain contains containing remove removing related relevant associated belonging relating based regarding respect terms
opportunity opportunities recommend recommendation recommendations recommended suggest suggestion suggestions suggested action actions focus prioritize prioritise priority priorities next steps step plan strategy strategic review assess assessment evaluate evaluation stand stands stood out notable key main important significant interesting finding findings takeaway takeaways matter matters mattered importance impactful concerning worrying worry surprising surprise surprised conclusion conclusions conclude implication implications deserve deserves attention urgent reason reasons cause causes caused driver drivers driving affect affected impact happened happening happen going went come comes came work works working well executive marketing channel channels source sources available
below above beyond observed individual while record records recorded visits reached led
striking distance appear appears appeared appearing receive receives received receiving earn earned use uses used using people users visitors visited visit visits audience add adds added adding overlay alongside together combine combined back say says both source sources one two three four five six seven eight nine ten eleven twelve fifteen twenty thirty forty fifty sixty ninety hundred thousand million records rows items item rows them everything anything something thing things stuff client company team percent percentage threshold least across along around how's what's
jan january feb february mar march apr april may jun june jul july aug august sep sept september oct october nov november dec december q1 q2 q3 q4 st nd rd th vs. ranked drove lose losing active scored snapshot estimate estimates estimated volume difficulty kd cpc cost competitor competitors authority score backlink backlinks serp session sessions conversion conversions engagement bounce users cumulative dimension dimensions combination combinations pair pairs respectively`.split(/\s+/));
const SUBJECT_AFTER = '(?:keywords?|quer(?:y|ies)|search terms?|searches|terms|pages?|content|traffic|performance|clicks|impressions|visibility|rankings?|positions?|trends?|categor(?:y|ies)|sections?|topics?)';
function unresolvedWords(core: string, client: ClientConfig, hasPeriod: boolean): QueryIntent['unresolved'] {
  void hasPeriod;
  let text = core;
  for (const alias of [...client.aliases].sort((a, b) => b.length - a.length)) text = text.split(alias).join(' ');
  const countries = countryNameIndex(); const places = [...countries.keys()].filter(name => text.includes(name)).sort((a, b) => b.length - a.length);
  for (const name of places) text = text.replace(new RegExp(`(?<![a-z])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'g'), ' ');
  const tokens = text.replace(/['’]s\b/g, '').split(/[^\p{L}\p{N}&+#-]+/u).filter(Boolean);
  const known = (token: string) => KNOWN_WORDS.has(token) || /^[\d-]+(?:st|nd|rd|th|k|m)?$/.test(token) || /^-+$/.test(token) || token.split('-').every(part => !part || KNOWN_WORDS.has(part) || /^\d+$/.test(part));
  const words = [...new Set(tokens.filter(token => !known(token)))];
  if (!words.length) return { words, term: null, asCategory: false };
  // The longest run of unknown words that stands where a subject stands: "ransomware keywords", "performance for phishing".
  const runs: string[] = []; let run: string[] = [];
  for (const token of [...tokens, '']) { if (token && !known(token)) run.push(token); else { if (run.length) runs.push(run.join(' ')); run = []; } }
  const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\W+');
  const subject = runs.filter(item => item.split(' ').length <= 4).sort((a, b) => b.length - a.length).find(item => new RegExp(`${escaped(item)}\\s+(?:landing\\s+|related\\s+|search\\s+)?${SUBJECT_AFTER}\\b|\\b(?:for|about|on|of|around|regarding|to|with|and)\\s+(?:an?\\s+|the\\s+|our\\s+)?${escaped(item)}(?=$|[?.!,]|\\s+(?:in|for|last|this|over|during|from|by)\\b)`).test(core)) ?? null;
  return { words, term: subject, asCategory: Boolean(subject && new RegExp(`${escaped(subject)}\\s+(?:categor(?:y|ies)|sections?)\\b|\\b(?:category|section)\\s+(?:called\\s+|named\\s+)?${escaped(subject)}`).test(core)) };
}

const UNRESOLVED_PERIOD = /\b(?:last|past|previous|this|next|coming|upcoming)\s+(?:weekend|night|hour|\d+\s+hours?|season|summer|winter|spring|autumn|decade|week|month|quarter|year)\b|\btomorrow\b/;
const SEARCH_VOCABULARY = /\b(?:seo|search\w*|google|organic|sites?|website|brand\w*|traffic|perform\w*|rank\w*|position\w*|ctr|click\w*|impression\w*|visib\w*|keywords?|quer(?:y|ies)|terms?|pages?|urls?|content|blogs?|articles?|countr\w*|markets?|regions?|devices?|mobile|desktop|trend\w*|report\w*|summar\w*|overview|data|results?|metrics?|kpis?|numbers|figures|stats|statistics|insights?|analy\w*|opportunit\w*|recommend\w*|grow\w*|grew|improv\w*|declin\w*|drop\w*|increas\w*|decreas\w*|compar\w*|chang\w*|doing|semrush|bing|analytics|audience|visitors?|users?|competitors?|month\w*|week\w*|dail\w*|quarter\w*|year\w*)\b/;

/** Questions that can be asked instead, close to what was asked and valid for the data available. */
function suggestionsFor(intent: QueryIntent, finalizedThrough: string, corrected: Range | null): string[] {
  const subject = intent.entity === 'pages' ? 'pages' : intent.entity === 'keywords' ? 'keywords' : null;
  const count = intent.limit ?? 10;
  if (intent.issue?.kind === 'invalid_period' && corrected && corrected.start <= finalizedThrough && corrected.start !== previousCompleteMonth(finalizedThrough).start) return [`${subject ? `Show the top ${count} ${subject} by clicks` : 'Show search performance'} from ${corrected.start} to ${corrected.end}`];
  if (intent.issue?.kind === 'invalid_period' || intent.issue?.kind === 'period_unavailable') return subject ? [`Show the top ${count} ${subject} by clicks for last week`, `Show the top ${count} ${subject} by clicks for last month`] : ['Show search performance for last week', 'Show search performance for last month'];
  if (intent.unresolved.asCategory) return ['Show SASE performance for last month', 'Show the top 10 keywords for Cyberglossary pages'].filter(question => detectCategories(question.toLowerCase(), intent.client.id).found.length);
  return ['Show the top 10 keywords by clicks for last week', 'How did search performance change last month?', 'Show clicks by country for last month'];
}

/** Topic, section and exclusion rules for returned keywords or pages: Search Console applied them already, except those it cannot express. */
/** `all`: there is no rule, so every row belongs. */
export function categoryMatcher(kind: MatchOn, filters: IntentFilters, clientId = DEFAULT_CLIENT_ID): ((text: string) => boolean) & { all: boolean } {
  const of = (names: string[] | undefined) => (names ?? []).map(name => resolveCategory(name, clientId));
  const wanted = filters.matchOn ?? kind;
  const rules = [of(filters.topics).filter(item => matchedOn(item, wanted) === kind), of(filters.sections).filter(() => kind === 'pages')].filter(list => list.length);
  const required = rules.map(list => list.map(item => ruleMatcher(categoryRule([item], kind, filters.related))));
  const left = of(filters.excludeCategories).filter(item => matchedOn(item, kind) === kind).map(item => ruleMatcher(categoryRule([item], kind)));
  return Object.assign((text: string) => required.every(list => list.some(matches => matches(text))) && !left.some(matches => matches(text)), { all: !required.length && !left.length });
}
/** No condition that code has to check row by row (device, country and pages are applied by Search Console). */
export const keepsEveryRow = (filters: IntentFilters) => !filters.brand && !filters.queryContains.length && !filters.queryExcludes.length && !filters.highImpressionsLowCtr
  && [filters.positionMin, filters.positionMax, filters.minClicks, filters.maxClicks, filters.minImpressions, filters.maxImpressions, filters.minCtr, filters.maxCtr].every(value => value === null);

/** Whether a keyword/page row passes the question's filters (applied by code to the complete dataset). */
export type FilterableRow = { text: string; clicks: number; impressions: number; ctr: number; position: number; branded?: boolean; };
export function passesFilters(row: FilterableRow, filters: IntentFilters): boolean {
  if (filters.brand === 'non_branded' && row.branded) return false;
  if (filters.brand === 'branded' && row.branded === false) return false;
  if (filters.queryContains.length || filters.queryExcludes.length) {
    const text = row.text.toLowerCase();
    if (filters.queryContains.some(term => !text.includes(term.toLowerCase()))) return false;
    if (filters.queryExcludes.some(term => text.includes(term.toLowerCase()))) return false;
  }
  if (!withinPositions(row.position, filters.positionMin, filters.positionMax)) return false;
  if (filters.minClicks !== null && row.clicks < filters.minClicks) return false;
  if (filters.maxClicks !== null && row.clicks > filters.maxClicks) return false;
  if (filters.minImpressions !== null && row.impressions < filters.minImpressions) return false;
  if (filters.maxImpressions !== null && row.impressions > filters.maxImpressions) return false;
  if (filters.minCtr !== null && row.ctr * 100 < filters.minCtr) return false;
  if (filters.maxCtr !== null && row.ctr * 100 > filters.maxCtr) return false;
  return true;
}

export const listedPages = (count: number, keywords = false) => `${keywords ? 'keywords for ' : ''}the ${count} page${count === 1 ? '' : 's'} listed before`;

/** Plain-language list of the filters in effect, for answers and report details. */
export function describeFilters(filters: IntentFilters): string[] {
  const parts: string[] = [];
  if (filters.brand === 'non_branded') parts.push('Non-branded keywords only');
  if (filters.brand === 'branded') parts.push('Branded keywords only');
  if (filters.highImpressionsLowCtr) parts.push('High impressions and low CTR');
  if (filters.topics?.length || filters.sections?.length) parts.push(subjectNoun(filters.matchOn === 'queries' ? 'keywords' : 'performance', filters).replace(/^k/, 'K') + (filters.related ? ', including related terms' : ''));
  for (const name of filters.excludeCategories ?? []) parts.push(`Excluding ${name}`);
  for (const term of filters.queryContains) parts.push(`Containing “${term}”`);
  for (const term of filters.queryExcludes) parts.push(`Excluding “${term}”`);
  if (filters.pages?.length) parts.push(listedPages(filters.pages.length, true).replace(/^k/, 'K'));
  if (filters.pageContains) parts.push(`Pages containing “${filters.pageContains}”`);
  if (filters.positionMin !== null || filters.positionMax !== null) parts.push(`Average position ${positionRangeText(filters.positionMin, filters.positionMax)}`);
  if (filters.device) parts.push(`${filters.device[0].toUpperCase()}${filters.device.slice(1)} searches`);
  if (filters.country) parts.push(`Searches from ${filters.country.name}`);
  if (filters.countries?.length) parts.push(`Countries: ${filters.countries.map(item => item.name).join(', ')}`);
  if (filters.minClicks !== null) parts.push(`At least ${filters.minClicks.toLocaleString('en-US')} clicks`);
  if (filters.maxClicks !== null) parts.push(`At most ${filters.maxClicks.toLocaleString('en-US')} clicks`);
  if (filters.minImpressions !== null) parts.push(`At least ${filters.minImpressions.toLocaleString('en-US')} impressions`);
  if (filters.maxImpressions !== null) parts.push(`At most ${filters.maxImpressions.toLocaleString('en-US')} impressions`);
  if (filters.minCtr !== null) parts.push(`CTR of at least ${filters.minCtr}%`);
  if (filters.maxCtr !== null) parts.push(`CTR of at most ${filters.maxCtr}%`);
  return parts;
}

/** The matching rules in effect, in full, for the report details. */
export const explainCategories = (names: readonly string[], on: MatchOn, related = false, clientId = DEFAULT_CLIENT_ID) => names.map(name => explainRule(resolveCategory(name, clientId), on, related));
export const categoryNames = (clientId = DEFAULT_CLIENT_ID) => categoriesOf(clientId).map(item => item.name);

export { COUNTRY_CODES };
