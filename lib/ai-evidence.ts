import { formatRange, type ComparisonKind, type Range } from './reporting-periods';

/**
 * Structured evidence for every figure Claude may state.
 *
 * Tools register Evidence records (metric, exact value, unit, period, entity,
 * comparison). Claude cites them as {{metric:scope}} tokens instead of typing
 * numbers; the server substitutes the value, chooses direction words
 * deterministically ("lower", "worse"), and audits the narrative:
 * unknown citations, numbers typed without a citation, sentences whose stated
 * period or metric does not match the cited evidence, and unhedged speculation
 * are all marked as unverified.
 */

export type EvidenceUnit = 'count' | 'percent' | 'position' | 'share_percent' | 'percent_change' | 'percentage_points' | 'position_change' | 'count_change' | 'rank' | 'text';
export type MetricFamily = 'clicks' | 'impressions' | 'ctr' | 'position' | /** GA4 sessions: measured visits, not clicks. */ 'sessions' | /** Estimated visits (Ahrefs, Semrush): neither clicks nor sessions. */ 'estimate' | 'other';
export type Evidence = {
  key: string; metric: string; family: MetricFamily; value: number; unit: EvidenceUnit;
  /** For unit 'text': a code-generated description (e.g. a trend pattern) rendered verbatim. */
  text?: string;
  period: Range & { label: string };
  entity: { dimension: string; value: string; label: string };
  comparison?: { kind: Exclude<ComparisonKind, 'none'>; label: string; period: Range & { label: string }; currentValue: number; previousValue: number };
  source: string;
  /** Part of the ranked list currently shown, so highest/lowest claims can be checked against it. */
  listed?: boolean;
  /** Row of a complete list, so "most" can be read from it. */
  complete?: boolean;
};

/** Column names shown in the data that people (and Claude) naturally use as metric names. */
const METRIC_ALIASES: Record<string, string> = { ctr_pct: 'ctr', avg_position: 'position', average_position: 'position' };

export class EvidenceRegistry {
  private readonly records = new Map<string, Evidence>();
  add(record: Omit<Evidence, 'period'> & { period: Range }) {
    const evidence: Evidence = { ...record, period: { ...record.period, label: formatRange(record.period) } };
    this.records.set(record.key, evidence);
    return evidence;
  }
  get(key: string) {
    const [metric, ...scope] = key.split(':');
    return this.records.get(key) ?? (METRIC_ALIASES[metric] ? this.records.get([METRIC_ALIASES[metric], ...scope].join(':')) : undefined) ?? null;
  }
  /** Marks the rows of a ranked list; an earlier list of the same kind no longer counts. */
  markListed(dimension: string, cites: readonly string[]) {
    const scopes = new Set(cites);
    for (const [key, record] of this.records) if (record.entity.dimension === dimension) {
      const [metric, ...scope] = key.split(':');
      this.records.set(key, { ...record, listed: metric === record.family && scopes.has(scope.join(':')) });
    }
  }
  /** Whether evidence about this kind of thing was retrieved. */
  has(dimension: string) { return [...this.records.values()].some(record => record.entity.dimension === dimension); }
  get size() { return this.records.size; }
  all() { return [...this.records.values()]; }
}

export function familyOf(metric: string): MetricFamily {
  if (/^ctr/.test(metric)) return 'ctr';
  if (/^click/.test(metric)) return 'clicks';
  if (/^impression/.test(metric)) return 'impressions';
  if (/^position/.test(metric)) return 'position';
  if (/^ga4_sessions/.test(metric)) return 'sessions';
  if (/^(?:ahrefs|semrush)_estimated_(?:visits|traffic)/.test(metric)) return 'estimate';
  return 'other';
}

// ---------------------------------------------------------------- rendering

export type Modifier = 'default' | 'abs' | 'signed';

export function formatEvidence(evidence: Evidence, modifier: Modifier = 'default'): string {
  const v = evidence.value; const abs = Math.abs(v);
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  switch (evidence.unit) {
    case 'text': return evidence.text ?? '';
    case 'count': return /domain_rating|_position$/.test(evidence.metric ?? '') && !Number.isInteger(v) ? v.toFixed(1) : Math.round(v).toLocaleString('en-US');
    case 'percent': return `${v.toFixed(2)}%`;
    case 'share_percent': return `${v.toFixed(1)}%`;
    case 'position': return v.toFixed(2);
    case 'percent_change':
      if (modifier === 'abs') return `${abs.toFixed(1)}%`;
      if (modifier === 'signed') return `${sign}${abs.toFixed(1)}%`;
      return abs.toFixed(1) === '0.0' ? 'unchanged (0.0%)' : `${abs.toFixed(1)}% ${v < 0 ? 'lower' : 'higher'}`;
    case 'rank': {
      // A position in a code-sorted list: "19th".
      const n = Math.round(v); const tens = n % 100; const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
      return `${n}${suffix}`;
    }
    case 'count_change':
      // Absolute change in a count, e.g. clicks: "8,025 more" / "23,025 fewer".
      if (modifier === 'abs') return Math.round(abs).toLocaleString('en-US');
      if (modifier === 'signed') return `${sign}${Math.round(abs).toLocaleString('en-US')}`;
      return Math.round(abs) === 0 ? 'unchanged (0)' : `${Math.round(abs).toLocaleString('en-US')} ${v < 0 ? 'fewer' : 'more'}`;
    case 'percentage_points':
      if (modifier === 'abs') return `${abs.toFixed(2)} pp`;
      if (modifier === 'signed') return `${sign}${abs.toFixed(2)} pp`;
      return abs.toFixed(2) === '0.00' ? 'unchanged (0.00 pp)' : `${abs.toFixed(2)} pp ${v < 0 ? 'lower' : 'higher'}`;
    case 'position_change':
      // Positive = the position number rose = worse ranking.
      if (modifier === 'abs') return abs.toFixed(2);
      if (modifier === 'signed') return `${sign}${abs.toFixed(2)}`;
      return abs.toFixed(2) === '0.00' ? 'unchanged (0.00 positions)' : `${abs.toFixed(2)} position${abs.toFixed(2) === '1.00' ? '' : 's'} ${v > 0 ? 'worse' : 'better'}`;
  }
}

/** Plain-language change from previous to current: "5.9% lower", "0.05 pp higher", "0.06 positions worse". */
export function changeWords(unit: 'count' | 'percent' | 'position', current: number, previous: number) {
  const evidence = (value: number, kind: 'percent_change' | 'percentage_points' | 'position_change') => formatEvidence({ value, unit: kind } as Evidence);
  if (unit === 'position') return evidence(current - previous, 'position_change');
  if (unit === 'percent') return evidence(current - previous, 'percentage_points');
  return previous ? evidence(((current - previous) / previous) * 100, 'percent_change') : 'not comparable (previous value is 0)';
}

// ---------------------------------------------------------------- period mentions

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_PATTERN = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const monthIndex = (name: string) => MONTH_NAMES.findIndex(month => month.slice(0, 3) === name.slice(0, 3));
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

export type Mention = { text: string; candidates: Range[]; month: boolean; /** "June to August 2026": the two months named. */ ends?: Mention[] };

/** Explicit date or period mentions in a sentence; years are inferred from the report year when omitted. */
export function findPeriodMentions(sentence: string, reportYear: number): Mention[] {
  const mentions: Mention[] = [];
  const years = (explicit?: string) => explicit ? [Number(explicit)] : [reportYear, reportYear - 1];
  let rest = sentence;
  const take = (regex: RegExp, build: (m: RegExpExecArray) => Mention | null) => {
    rest = rest.replace(regex, (...args) => { const m = args.slice(0, -2) as unknown as RegExpExecArray; const mention = build(m); if (mention) mentions.push(mention); return ' '.repeat(String(args[0]).length); });
  };
  take(/(\d{4}-\d{2}-\d{2})\s*(?:to|–|—|-|→)\s*(\d{4}-\d{2}-\d{2})/g, m => ({ text: m[0], candidates: [{ start: m[1], end: m[2] }], month: false }));
  take(/\d{4}-\d{2}-\d{2}/g, m => ({ text: m[0], candidates: [{ start: m[0], end: m[0] }], month: false }));
  // "Oct 26 – Nov 1", "Oct 26, 2026 – Nov 1, 2026"
  take(new RegExp(`\\b${MONTH_PATTERN}\\.? (\\d{1,2})(?:, (\\d{4}))?\\s*(?:–|—|-|to)\\s*${MONTH_PATTERN}\\.? (\\d{1,2})(?:, (\\d{4}))?`, 'g'), m => ({ text: m[0], month: false, candidates: years(m[6] ?? m[3]).map(year => ({ start: ymd(m[3] ? Number(m[3]) : (monthIndex(m[1]) > monthIndex(m[4]) ? year - 1 : year), monthIndex(m[1]), Number(m[2])), end: ymd(year, monthIndex(m[4]), Number(m[5])) })) }));
  // "Nov 2–8", "November 2-8, 2026"
  take(new RegExp(`\\b${MONTH_PATTERN}\\.? (\\d{1,2})\\s*(?:–|—|-|to)\\s*(\\d{1,2})(?:, (\\d{4}))?`, 'g'), m => ({ text: m[0], month: false, candidates: years(m[4]).map(year => ({ start: ymd(year, monthIndex(m[1]), Number(m[2])), end: ymd(year, monthIndex(m[1]), Number(m[3])) })) }));
  // "Nov 4", "Nov 4, 2026"
  take(new RegExp(`\\b${MONTH_PATTERN}\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:, (\\d{4}))?\\b`, 'g'), m => ({ text: m[0], month: false, candidates: years(m[3]).map(year => ({ start: ymd(year, monthIndex(m[1]), Number(m[2])), end: ymd(year, monthIndex(m[1]), Number(m[2])) })) }));
  // "June to August 2026", "September – November 2026"
  take(new RegExp(`\\b${MONTH_PATTERN}(?: (\\d{4}))?\\s*(?:to|through|–|—|-)\\s*${MONTH_PATTERN}(?: (\\d{4}))?\\b`, 'g'), m => {
    const month = (name: string, year: number): Range => ({ start: ymd(year, monthIndex(name), 1), end: ymd(year, monthIndex(name), lastDay(year, monthIndex(name))) });
    const spans = years(m[4] ?? m[2]).map(year => ({ first: month(m[1], m[2] ? Number(m[2]) : monthIndex(m[1]) > monthIndex(m[3]) ? year - 1 : year), last: month(m[3], year) }));
    return { text: m[0], month: false, candidates: spans.map(span => ({ start: span.first.start, end: span.last.end })), ends: [{ text: m[1], month: true, candidates: spans.map(span => span.first) }, { text: m[3], month: true, candidates: spans.map(span => span.last) }] };
  });
  // "October", "October 2026" (capitalized only; "may" as a verb is ignored)
  take(new RegExp(`\\b${MONTH_PATTERN}(?: (\\d{4}))?\\b`, 'g'), m => ({ text: m[0], month: true, candidates: years(m[2]).map(year => ({ start: ymd(year, monthIndex(m[1]), 1), end: ymd(year, monthIndex(m[1]), lastDay(year, monthIndex(m[1]))) })) }));
  return mentions;
}

const same = (a: Range, b: Range) => a.start === b.start && a.end === b.end;
const contains = (outer: Range, inner: Range) => outer.start <= inner.start && outer.end >= inner.end;

/** Does a period mention describe this evidence's reporting or comparison period? */
function mentionFits(mention: Mention, evidence: Evidence): boolean {
  if (mention.ends?.every(end => mentionFits(end, evidence))) return true;
  const periods = [evidence.period, ...(evidence.comparison ? [evidence.comparison.period] : [])];
  return mention.candidates.some(candidate => periods.some(period => {
    if (same(candidate, period)) return true;
    // A span of full weeks covers any week or day mentioned inside it.
    if ((evidence.entity.dimension === 'full_weeks' || evidence.entity.dimension === 'full_months') && contains(period, candidate)) return true;
    // A property total for Oct 2–31 must not be described as "October".
    if (evidence.entity.dimension === 'property') return false;
    // A day or week inside a mentioned month or range is consistent with it.
    return contains(candidate, period);
  }));
}

// ---------------------------------------------------------------- narrative audit

export type NarrativeIssues = { unknownCitations: string[]; uncitedNumbers: string[]; periodConflicts: string[]; metricMismatches: string[]; speculation: string[]; unsupportedWording: string[]; falseRankings: string[] };
export type RenderedNarrative = { text: string; citations: { key: string; display: string; evidence: Evidence }[]; issues: NarrativeIssues };

const TOKEN = /\{\{\s*([a-z_][a-z0-9_]*:[^{}|]+?)\s*(?:\|\s*(abs|signed))?\s*\}\}/gi;
/** Anything still shaped like a placeholder after rendering (malformed token). */
const LEFTOVER = /\{\{[^{}]*\}\}/g;
/** Ordinals ("18th") are rank claims; outside a citation they are unverified. */
const ORDINAL = /(?<![\w.])(\d+)(?:st|nd|rd|th)\b/gi;
// Digits joined to letters ("120g", "60f", "ipv6") are names, not figures.
const NUMBER = /(?<![\w.\-/])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(\s?%|\s?[kKmM](?![a-zA-Z])|\s?pp\b)?(?![\w])/g;
const SPECULATION = /\b(holidays?|thanksgiving|christmas|black friday|cyber monday|new year|seasonal\w*|seasonality|algorithm\w*|core update|google update|competitor\w*|outages?|migration|redesign|campaigns?|press(?! releases?)|news|launch\w*|weekend effect)\b/i;
const HEDGE = /\b(may|might|could|possibl\w*|potential\w*|perhaps|hypothes\w*|unverified|not verified|not confirmed|cannot be confirmed|to investigate|investigate|check whether|whether|if)\b/i;
/** A metric word (optionally after "average") immediately following a value. */
const UNIT_AFTER = /^\s*(?:(?:by|in)\s+)?((?:average\s+)?(?:clicks?|impressions?|ctr|click-through rate|positions?)|(?:organic\s+|direct\s+)?sessions?)\b/i;
const CLAUSE = /[;,]\s*|\s+(?:while|whereas|but|although)\s+/i;
/**
 * Magnitude or stability characterisations that no tool result defines. Code
 * supplies trend patterns, ranges and changes as citations instead, so these
 * words are never backed by a defined measure and are flagged when used.
 */
export const UNSUPPORTED_WORDING = /\b(steady|steadily|stable|stabili[sz]ed|flat|flatlined|sharp|sharply|significant|significantly|dramatic|dramatically|substantial|substantially|massive|huge|surg(?:e|ed|es|ing)|plung(?:e|ed|es|ing)|plummet(?:ed|s|ing)?|soar(?:ed|s|ing)?|skyrocket(?:ed|s|ing)?|spik(?:e|ed|es)|collaps(?:e|ed|es)|gradual|gradually|slight|slightly|modest|modestly|marginal|marginally|considerable|considerably|remarkabl[ey]|(?:similar|comparable) (?:scale|size|magnitude|level|amount|volume)s?|roughly (?:equal|the same)|about the same|in line with)\b/gi;
const FAMILY_WORDS: [MetricFamily, RegExp][] = [['ctr', /\b(ctr|click[- ]through)/i], ['position', /\b(position|ranking|rank)s?\b/i], ['impressions', /\bimpressions?\b/i], ['clicks', /\bclicks?\b(?![- ]through)/i], ['sessions', /(?<!engaged )\bsessions?\b/i]];

function significantNumbers(text: string) {
  const found: string[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const [raw, whole, decimals = '', suffix = ''] = match;
    const base = Number(whole.replace(/,/g, ''));
    const significant = Boolean(decimals) || whole.includes(',') || suffix.trim() !== '' || base >= 100;
    if (!significant || (!decimals && !suffix && !whole.includes(',') && base >= 1990 && base <= 2100)) continue;
    found.push(raw.trim());
  }
  return found;
}

// ---------------------------------------------------------------- superlatives and thresholds

const SUPERLATIVE = /\b(most|highest|largest|greatest|fewest|lowest|smallest|least|best|worst)\s+(?:average\s+|total\s+|search\s+)?(click[- ]through rates?|clicks?|impressions?|ctr|positions?)\b(?!\s+(?:gain|loss|lost|growth|increase|decline|drop|change))/gi;
const QUALIFIED = /\b(?:second|third|fourth|fifth|next|one of the|among the|not|n't)[\s-]+(?:the\s+|have\s+the\s+)?$/i;
const QUOTED = /["“]([^"“”]+?)[,.]?["”]/g;

/** The quoted names a superlative refers to: the last one before it, plus any joined to it ("a" and "b"). */
function subjectsBefore(text: string) {
  const names = [...text.matchAll(QUOTED)].map(match => ({ name: match[1].toLowerCase(), start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }));
  const subjects = names.slice(-1);
  for (let i = names.length - 2; i >= 0 && subjects.length; i -= 1) {
    if (!/^[,\s]*(?:and|or)?\s*$/i.test(text.slice(names[i].end, names[i + 1].start))) break;
    subjects.unshift(names[i]);
  }
  return subjects.map(item => item.name);
}

/** Highest/lowest claims about listed rows that the rows themselves contradict. */
function contradictedRankings(sentence: string, registry: EvidenceRegistry): string[] {
  const listed = registry.all().filter(record => record.listed);
  if (!listed.length) return [];
  const problems: string[] = [];
  for (const match of sentence.matchAll(SUPERLATIVE)) {
    const at = match.index ?? 0; const before = sentence.slice(0, at); const word = match[1].toLowerCase(); const noun = match[2].toLowerCase();
    if (QUALIFIED.test(before)) continue;
    const family: MetricFamily = /^click[- ]through|^ctr/.test(noun) ? 'ctr' : noun.startsWith('click') ? 'clicks' : noun.startsWith('impression') ? 'impressions' : 'position';
    // "Highest position" is ambiguous (a high rank is a low number), so only best/worst are checked.
    if (family === 'position' && word !== 'best' && word !== 'worst') continue;
    const wantsHigh = family === 'position' ? word === 'worst' : /most|highest|largest|greatest|best/.test(word);
    let rows = subjectsBefore(before).map(name => listed.find(record => record.family === family && record.entity.value.toLowerCase() === name));
    if (!rows.length) {
      const next = sentence.slice(at).split(CLAUSE)[0].match(new RegExp(TOKEN.source, 'i'));
      const cited = next ? registry.get(next[1].trim()) : null;
      rows = cited?.listed && cited.family === family ? [cited] : [];
    }
    const subjects = rows.filter((row): row is Evidence => Boolean(row));
    if (!subjects.length || subjects.length !== rows.length) continue;
    const peers = listed.filter(record => record.family === family && record.entity.dimension === subjects[0].entity.dimension).map(record => record.value).sort((a, b) => wantsHigh ? b - a : a - b);
    if (peers.length < 2) continue;
    const limit = peers[Math.min(subjects.length, peers.length) - 1];
    if (subjects.some(row => wantsHigh ? row.value < limit : row.value > limit)) problems.push(`${subjects.map(row => row.entity.value).join(', ')}: ${match[0]}`);
  }
  return problems;
}

/** Every listed row meets the selection criteria, so a row placed on the wrong side of a threshold is an error. */
function contradictedThreshold(sentence: string, registry: EvidenceRegistry): string[] {
  if (!registry.get('ctr_threshold:criteria')) return [];
  const text = sentence.replace(/\{\{\s*(ctr|impressions)_threshold:criteria[^}]*\}\}/gi, (_whole, metric: string) => `${metric.toLowerCase()} threshold`);
  const ctr = '(?:ctr|click[- ]through(?: rate)?) (?:threshold|cut-?off|criterion)'; const impressions = 'impressions? (?:threshold|cut-?off|criterion)';
  const wrong = [
    new RegExp(`\\b(?:above|over|exceed\\w*|higher than|greater than)\\b[^.;,]{0,40}${ctr}`, 'i'),
    new RegExp(`\\b(?:below|under|lower than|less than|fewer than)\\b[^.;,]{0,40}${impressions}`, 'i'),
    new RegExp(`\\bonly (?:one|two|three|four)\\b[^.;]{0,80}(?:${ctr}|${impressions})`, 'i'),
  ];
  return wrong.some(pattern => pattern.test(text)) ? [sentence.trim()] : [];
}

/** Statements the retrieved data cannot support, whatever figures they cite. */
function unsupportedClaims(sentence: string, cited: readonly Evidence[]): string[] {
  const problems: string[] = [];
  // "{{clicks:overlap}} pages": the figure counts clicks, not pages.
  const wrongUnit = sentence.match(/\{\{\s*(?:clicks|impressions):[^{}]+\}\}\s+(?:\w+\s+)?(?:pages?|keywords?|quer(?:y|ies)|searches|urls?|countries)\b/i);
  if (wrongUnit) problems.push(wrongUnit[0]);
  // The biggest contributor to a total cannot be read from a filtered or top-N list.
  const contributor = sentence.match(/\b(?:largest|biggest|main|primary|top)(?: single)? (?:driver|contributor|source of (?:clicks|traffic))\b|\b(?:largest|biggest|lion's) share of\b|\b(?:drives?|driving|brings?|generates?|accounts? for) (?:the )?(?:most|majority)\b|\bmost of (?:the|its|their|all) (?:clicks|traffic|impressions)\b/i);
  if (contributor && !/share[^{}]*:[^{}]+\}\}/i.test(sentence) && !cited.some(item => item.complete)) problems.push(contributor[0]);
  // "A click issue rather than a visibility issue" is a diagnosis, not a finding.
  const diagnosis = sentence.match(/\b(?:click|ctr|click-through|visibility|ranking|demand|content|engagement)s?[- ](?:issue|problem)\b/i);
  if (diagnosis) problems.push(diagnosis[0]);
  return problems;
}

// ---------------------------------------------------------------- phrasing

const CHANGE = '\\{\\{\\s*(?:clicks_change_pct|clicks_change|impressions_change_pct|ctr_change_pp|position_change|(?:ga4|ahrefs)_\\w+_change(?:_pct|_pp)?):[^{}|]+\\}\\}';
const PLURAL = 'clicks|impressions|organic sessions|engaged sessions|sessions|users|estimated visits|referring domains|backlinks'; const SINGULAR = 'CTR|click-through rate|average position|position|engagement rate|domain rating';
const capital = (text: string) => text.replace(/^./, c => c.toUpperCase());
/** Change citations render as "9.5% lower"; this supplies the verb when the sentence left it out. */
function completePhrasing(sentence: string) {
  return sentence
    .replace(new RegExp(`^(${CHANGE}) in (${PLURAL})\\b`, 'i'), (_whole, token: string, metric: string) => `${capital(metric)} were ${token}`)
    .replace(new RegExp(`^(${CHANGE}) in (${SINGULAR})\\b`, 'i'), (_whole, token: string, metric: string) => `${capital(metric)} was ${token}`)
    .replace(new RegExp(`(?<!\\b(?:in|of) (?:total |average )?)\\b(${PLURAL})(?: changed by)? (?=${CHANGE})`, 'gi'), '$1 were ')
    .replace(new RegExp(`(?<!\\b(?:in|of|with) (?:(?:the|its|their|an) )?)\\b(${SINGULAR})(?: changed by)? (?=${CHANGE})`, 'gi'), '$1 was ')
    .replace(new RegExp(`\\b(?:going|moving|changing) from (${CHANGE})(?! to\\b)`, 'gi'), 'ending $1');
}

const UP = 'rose|increased|grew|climbed|improved'; const DOWN = 'fell|dropped|declined|decreased|worsened';
/**
 * The direction word is set from the cited values: "worsened from 9.61 to 7.12" is an improvement,
 * because a lower average position is better. Words that are already right are left alone.
 */
function correctDirections(sentence: string, registry: EvidenceRegistry): string {
  const token = '\\{\\{\\s*([^{}|]+?)\\s*(?:\\|[^{}]*)?\\}\\}'; const words = `${UP}|${DOWN}`; const up = new RegExp(`^(?:${UP})$`, 'i');
  const right = (verb: string, from: Evidence | null | undefined, to: Evidence | null | undefined) => {
    if (!from || !to || from.family !== to.family || from.unit !== to.unit || from.value === to.value || !['count', 'percent', 'position'].includes(from.unit)) return verb;
    if (from.unit === 'position') { const better = to.value < from.value; return better === up.test(verb) && /improved|worsened/i.test(verb) ? verb : better ? 'improved' : 'worsened'; }
    return to.value > from.value === up.test(verb) ? verb : to.value > from.value ? 'rose' : 'fell';
  };
  return sentence
    .replace(new RegExp(`\\b(${words})( (?:slightly )?from )${token}( to )${token}`, 'gi'), (whole, verb: string, _a: string, from: string, _b: string, to: string) => right(verb, registry.get(from), registry.get(to)) + whole.slice(verb.length))
    .replace(new RegExp(`\\b(${words})( to )${token}( from )${token}`, 'gi'), (whole, verb: string, _a: string, to: string, _b: string, from: string) => right(verb, registry.get(from), registry.get(to)) + whole.slice(verb.length))
    // "Average position worsened" about the totals, without figures.
    .replace(/\b(average position )(improved|worsened)\b(?![^,;.]*\{\{)/gi, (whole, lead: string, verb: string) => {
      const change = registry.get('position_change:total'); if (!change || !change.value || /["“]|\/[a-z]|step|month-over-month/i.test(sentence)) return whole;
      return lead + (change.value < 0 === /improved/i.test(verb) ? verb : change.value < 0 ? 'improved' : 'worsened');
    });
}

/**
 * "{{comparison:total}}" names the earlier period but not the metric. It is resolved only
 * when every other figure in the sentence is about one and the same metric.
 */
function resolveComparisonCites(sentence: string, registry: EvidenceRegistry) {
  if (!/\{\{\s*comparison:total\s*\}\}/i.test(sentence)) return sentence;
  const families = new Set([...sentence.matchAll(TOKEN)].map(token => registry.get(token[1].trim())?.family).filter(Boolean));
  const [family] = families;
  return families.size === 1 && family !== 'other' && registry.get(`${family}:comparison`) ? sentence.replace(/\{\{\s*comparison:total\s*\}\}/gi, `{{${family}:comparison}}`) : sentence;
}

function splitSentences(text: string) {
  return text.split(/(?<=[.!?]["”]?)\s+(?=[A-Z*(\["“]|\{\{)|\n+/).map(part => part.trim()).filter(Boolean);
}

/**
 * Renders citation tokens from evidence and audits every sentence. Problems are
 * marked inline (so nothing unverified reads as fact) and returned in `issues`.
 */
/**
 * `allowedNumbers`: whole numbers from the user's own question ("top 100", "top 20"); echoing a
 * request parameter is not a data claim, so these are not flagged when typed.
 */
export function renderNarrative(raw: string, registry: EvidenceRegistry, reportPeriod: Range, options: { allowedNumbers?: readonly string[] } = {}): RenderedNarrative {
  const allowed = new Set(options.allowedNumbers ?? []);
  const issues: NarrativeIssues = { unknownCitations: [], uncitedNumbers: [], periodConflicts: [], metricMismatches: [], speculation: [], unsupportedWording: [], falseRankings: [] };
  const citations: RenderedNarrative['citations'] = [];
  const reportYear = Number(reportPeriod.end.slice(0, 4));
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const renderedLines = lines.map(line => {
    // Process sentence by sentence so context checks stay local.
    const sentences = line.length ? line.split(/(?<=[.!?]["”]?)\s+(?=[A-Z*(\["“]|\{\{)/) : [''];
    return sentences.map(written => {
      const sentence = correctDirections(resolveComparisonCites(completePhrasing(written), registry), registry);
      const tokens = [...sentence.matchAll(TOKEN)];
      const cited = tokens.map(token => ({ token, evidence: registry.get(token[1].trim()) }));
      // 1. numbers typed without a citation
      const bare = sentence.replace(TOKEN, ' ');
      const typed = [...significantNumbers(bare).filter(value => !allowed.has(value)), ...[...bare.matchAll(ORDINAL)].map(match => match[0])];
      let out = sentence;
      for (const value of typed) { issues.uncitedNumbers.push(value); out = out.replace(new RegExp(`(?<![\\w.])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`), `${value} [unverified]`); }
      // 2. period mentions must fit the cited evidence
      const mentions = findPeriodMentions(bare, reportYear);
      const valid = cited.filter(item => item.evidence).map(item => item.evidence!) as Evidence[];
      // Clause-local: a period named in a clause must fit a citation in that
      // clause; a clause without citations must fit some citation in the sentence.
      const conflicts: Mention[] = [];
      if (valid.length) {
        for (const clause of sentence.split(CLAUSE)) {
          const clauseEvidence = [...clause.matchAll(TOKEN)].map(token => registry.get(token[1].trim())).filter(Boolean) as Evidence[];
          const scope = clauseEvidence.length ? clauseEvidence : valid;
          for (const mention of findPeriodMentions(clause.replace(TOKEN, ' '), reportYear)) if (!scope.some(evidence => mentionFits(mention, evidence))) conflicts.push(mention);
        }
      }
      // 3. metric words next to a citation must match its metric
      let mismatch = false;
      for (const item of cited) {
        if (!item.evidence) continue;
        // Tracked and discovered keywords are different sets; "falling from" the lowest or "rising from" the highest value is backwards.
        const metric = item.evidence.metric; const before = sentence.slice(0, item.token.index ?? 0).split(/[;:]|\bwhile\b|\bwhereas\b/i).pop()!;
        if (/^ahrefs_discovered/.test(metric) && /\btrack/i.test(before.replace(/\{\{[^}]*\}\}/g, ' ')) || /_min$/.test(metric) && /\b(?:fall|fell|declin|drop|decreas)\w*(?: \w+){0,2} from\s*$/i.test(before) || /_max$/.test(metric) && /\b(?:ris|rose|grow|grew|increas|climb)\w*(?: \w+){0,2} from\s*$/i.test(before)) { mismatch = true; issues.metricMismatches.push(`${item.token[1].trim()} described as something else`); }
        if (item.evidence.family === 'other') continue;
        const start = item.token.index ?? 0;
        // A metric word directly after the value ("{{clicks:total}} clicks") is its unit label and decides.
        const unit = sentence.slice(start + item.token[0].length).match(UNIT_AFTER);
        let clause: string;
        if (unit) clause = unit[1];
        else {
          // Otherwise the words before it in the same clause, excluding the previous value's unit label.
          const pieces = sentence.slice(0, start).split(/\{\{[^}]*\}\}/);
          const before = pieces.length > 1 ? pieces[pieces.length - 1].replace(UNIT_AFTER, ' ') : pieces[0];
          clause = before.split(/[,;:|]|\bwhile\b|\band\b|\bbut\b|\bwhereas\b/i).pop()!.slice(-80);
        }
        const named = FAMILY_WORDS.filter(([, pattern]) => pattern.test(clause)).map(([family]) => family);
        // A rank ("ranks 1st by impressions") may be introduced by rank/ranking words as well as its own metric.
        const allowed = item.evidence.unit === 'rank' ? [item.evidence.family, 'position'] : [item.evidence.family];
        if (named.length && !named.some(family => allowed.includes(family))) { mismatch = true; issues.metricMismatches.push(`${item.token[1].trim()} cited after "${clause.trim()}"`); }
      }
      // 4. substitute citations (a comparison period is named once per sentence)
      const statedComparisons = new Set<string>(); let lastPeriod = '';
      // "peaked on 41,349 (Nov 2, 2026)": a value stands at, a date stands on.
      out = out.replace(/\bon (?=\{\{[a-z0-9_]+_(?:min|max):)/g, 'at ');
      out = out.replace(TOKEN, (_whole, keyRaw: string, modifier?: string) => {
        const key = keyRaw.trim(); const evidence = registry.get(key);
        if (!evidence) { issues.unknownCitations.push(key); return '[unverified figure]'; }
        const display = formatEvidence(evidence, (modifier as Modifier) ?? 'default');
        citations.push({ key, display, evidence });
        // Name the period beside the value unless the sentence already names it or it is the report period.
        // The highest or lowest value belongs to one day, week or month, so its date is always given unless the sentence has it.
        const extreme = /_(?:min|max)$/.test(evidence.metric); const named = extreme ? mentions.some(mention => mention.candidates.some(candidate => same(candidate, evidence.period))) : mentions.some(mention => mentionFits(mention, evidence));
        const isReport = evidence.period.start === reportPeriod.start && evidence.period.end === reportPeriod.end;
        // A partial-week value always says so unless the sentence already does.
        const partial = /partial week/.test(evidence.entity.label) && !/partial/i.test(sentence) ? evidence.entity.label.match(/partial week: \d+ of 7 days/)![0] : '';
        // Generated trend text already states the span it covers.
        const statesPeriod = evidence.unit === 'text' && findPeriodMentions(display, reportYear).length > 0;
        // The same period directly after itself is not repeated.
        const sameAsLast = lastPeriod === evidence.period.label; lastPeriod = evidence.period.label;
        const periodText = !isReport && !named && !statesPeriod && !sameAsLast ? evidence.period.label : '';
        const versus = evidence.comparison ? `vs ${evidence.comparison.period.label}` : '';
        const repeated = Boolean(versus) && statedComparisons.has(versus);
        if (versus) statedComparisons.add(versus);
        const context = evidence.comparison ? (repeated ? '' : versus) : [periodText, partial].filter(Boolean).join(', ');
        return context && !(evidence.comparison && mentions.some(mention => mention.candidates.some(candidate => same(candidate, evidence.comparison!.period)))) ? `${display} (${context})` : display;
      });
      if (conflicts.length) {
        const truth = valid.map(evidence => evidence.comparison ? `${evidence.period.label} vs ${evidence.comparison.period.label}` : evidence.period.label);
        issues.periodConflicts.push(`"${conflicts.map(mention => mention.text).join('", "')}" but cited data covers ${[...new Set(truth)].join('; ')}`);
        out += ` [⚠ unverified: the period named here does not match the cited data (${[...new Set(truth)].join('; ')})]`;
      }
      if (mismatch) out += ' [⚠ unverified: a figure is attached to a different metric than the one named]';
      // Highest/lowest and threshold claims must agree with the listed rows
      const contradicted = [...unsupportedClaims(sentence, valid), ...contradictedRankings(sentence, registry), ...contradictedThreshold(sentence, registry)];
      if (contradicted.length) { issues.falseRankings.push(...contradicted); out += ' [⚠ unverified: the listed records do not support this ranking]'; }
      // 5. external causes stated as fact
      // Competitors are a fact of the data, not an explanation, when a list of them was retrieved.
      const causes = registry.has('competitor') ? bare.replace(/\bcompetitor\w*/gi, ' ') : bare;
      if (SPECULATION.test(causes) && !HEDGE.test(bare)) { issues.speculation.push(sentence.trim()); out += ' *(Unverified hypothesis: GSC data does not show the cause.)*'; }
      // 6. magnitude/stability adjectives that no defined measure supports
      // An explicitly hedged hypothesis ("Possible explanation (not verified): …") is already marked as unverified.
      const hedgedHypothesis = /possible explanation \(not verified\)/i.test(sentence);
      const wording = hedgedHypothesis ? [] : [...new Set([...bare.matchAll(UNSUPPORTED_WORDING)].map(match => match[0].toLowerCase()))];
      if (wording.length) { issues.unsupportedWording.push(...wording); out += ` *(Unsupported wording: "${wording.join('", "')}" is not backed by a defined measure; see the cited figures.)*`; }
      // 7. never show an unresolved placeholder
      out = out.replace(LEFTOVER, whole => { issues.unknownCitations.push(whole.slice(2, -2).trim()); return '[unverified figure]'; });
      return out;
    }).join(' ');
  });
  return { text: renderedLines.join('\n').trim(), citations, issues };
}

export function issueCount(issues: NarrativeIssues) {
  return issues.unknownCitations.length + issues.uncitedNumbers.length + issues.periodConflicts.length + issues.metricMismatches.length + issues.speculation.length + issues.unsupportedWording.length + issues.falseRankings.length;
}

export { splitSentences };
