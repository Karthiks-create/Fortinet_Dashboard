import { cleanForAi } from './private-text';
import { createHash, randomUUID } from 'node:crypto';
import * as z from 'zod/mini';
import { date, direction, list, number, pageAddress, text, toolPeriod, topicName, whole } from './tool-schema';
import { saveDataset, type DatasetColumn, type DatasetCell, type DatasetRow, type StoredDataset } from './ai-dataset-store';
import { gscCacheStore, withLargeRequestSlot } from './request-gate';
import { EvidenceRegistry, familyOf, type Evidence, type EvidenceUnit } from './ai-evidence';
import { TREND_METHOD, metricValue, periodLabel, trendFacts, type PeriodKind, type TrendFacts, type TrendMetric } from './trend-facts';
import { countryLabel, countryName } from './country-names';
import { brandMatcherFor, DEFAULT_CLIENT_ID, loadClientConfig, type BrandClassification } from './client-config';
import { brandLabel, compareCells, cutoffDate, fetchLeaders, fetchRows, firstRows, GscRequestLog, lostRows, metricCells, NO_COMPARISON, orderBy, placeOf, readRow, retainedSince, RETENTION_DAYS, saveCompleteList, sortRows, type FetchParams, type GscFilter, type KeyedRow, type Metrics } from './gsc-rows';
import { countPositions, RANK_GROUPS, semrushGroups, withinPositions, type PositionCounts } from './ranking-metrics';
import { listedPages, categoryMatcher, describeFilters, keepsEveryRow, explainCategories, passesFilters, type IntentFilters, type QueryIntent } from './query-intent';
import { categoryRule, findCategory, joinNames, matchedOn, resolveCategory, subjectNoun, type MatchOn } from './categories';
import { describeLowCtrCriteria, isHighImpressionLowCtr, lowCtrCriteria, type LowCtrCriteria } from './low-ctr';
import { loadSemrushAiContext } from './semrush-ai-context';
import { availableSnapshotPeriods, semrushStock, type SemrushSnapshot } from './semrush-snapshots';
import { dayText, semrushDates, semrushDay } from './semrush-dates';
import { PROVIDER_TOOLS, providerSchemas, runProviderTool, SEMRUSH_LIST_NAME, semrushDatasetOf, semrushList, type ProviderDeckData, type ProviderToolContext, type ProviderToolName, type SemrushList } from './provider-ai-tools';
import { providerCallInput, type SemrushReport } from './provider-intent';
import { DataSourceError, ToolInputError } from './tool-errors';
import { businessPeriod, dayCount, defaultComparison, describePeriod, formatRange, resolveComparison, wholeMonths, type ComparisonKind, type ComparisonPolicy, type Range, type ResolvedComparison } from './reporting-periods';

/**
 * Read-only GSC tools for Claude. Each tool retrieves only the GSC data its
 * question needs, keeps the complete rows on the backend (dataset store), does
 * all filtering/sorting/aggregation/comparison in code, and returns a compact,
 * question-specific summary for Claude.
 */

export type { KeyedRow, Metrics, Range };
export { clearGscCacheForTests, cutoffDate, NO_COMPARISON, retainedSince, setGscTransportForTests, sortRows, type GscRawRow } from './gsc-rows';
export type ToolName = 'gsc_search_performance' | 'gsc_keyword_rankings' | 'gsc_page_performance' | 'gsc_breakdown' | 'gsc_topic_comparison' | 'gsc_keyword_page_performance' | 'semrush_snapshot' | ProviderToolName;
type GscToolName = Exclude<ToolName, ProviderToolName>;

// ---------------------------------------------------------------- math

/** Sums clicks/impressions; CTR = clicks / impressions; position is impression-weighted. */
export function aggregateRows(rows: readonly Metrics[]): Metrics {
  const clicks = rows.reduce((sum, row) => sum + row.clicks, 0);
  const impressions = rows.reduce((sum, row) => sum + row.impressions, 0);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? rows.reduce((sum, row) => sum + row.position * row.impressions, 0) / impressions : 0 };
}
const r2 = (value: number) => Math.round(value * 100) / 100;
const r1 = (value: number) => Math.round(value * 10) / 10;
const ctrPct = (ctr: number) => r2(ctr * 100);
const pctChange = (current: number, previous: number) => previous ? ((current - previous) / previous) * 100 : null;
const rounded1 = (value: number | null | undefined) => value === null || value === undefined ? null : r1(value);

function pathOf(page: string) { try { const url = new URL(page); return `${url.pathname}${url.search}` || '/'; } catch { return page; } }

// ---------------------------------------------------------------- input schemas

const base = toolPeriod;
// Up to 1,000 records for the result table; Claude's own list is capped at 100 rows.
const limit = z._default(whole(1, 1000), 15);
const CLAUDE_LIST_MAX = 100;
const rowFilters = {
  position_min: z.optional(number(0, 1000)), position_max: z.optional(number(0, 1000)),
  min_clicks: z.optional(number(0)), min_impressions: z.optional(number(0)), min_ctr: z.optional(number(0, 100)), max_ctr: z.optional(number(0, 100)), high_impressions_low_ctr: z.optional(z.boolean()),
  max_clicks: z.optional(number(0)), max_impressions: z.optional(number(0)),
};
const words = text(1, 120);
const SORTS = ['clicks', 'impressions', 'ctr', 'position'] as const;
/** What a request is about. Turned into Search Console filters by scopeFilters. */
const scope = {
  topics: z.optional(list(topicName, 1, 5)), sections: z.optional(list(topicName, 1, 5)), exclude_categories: z.optional(list(topicName, 0, 5)), match_topics_on: z.optional(z.enum(['keywords', 'pages'])), include_related: z.optional(z.boolean()),
  query_contains: z.optional(z.union([words, list(words, 1, 3)])), query_excludes: z.optional(z.union([words, list(words, 1, 5)])), path_contains: z.optional(words), path_excludes: z.optional(words),
  pages: z.optional(list(pageAddress, 1, 25)),
  brand: z._default(z.enum(['all', 'branded', 'non_branded']), 'all'), device: z.optional(z.enum(['mobile', 'desktop', 'tablet'])), country: z.optional(z.string().check(z.trim(), z.regex(/^[a-zA-Z]{3}$/, 'Use a 3-letter ISO country code, e.g. usa.'))),
};
const schemas = {
  gsc_search_performance: z.strictObject({ ...base, ...scope }),
  gsc_topic_comparison: z.strictObject({ ...base, ...scope, topics: list(topicName, 2, 5), top_keywords: z._default(whole(0, 20), 0) }),
  gsc_keyword_page_performance: z.strictObject({ start: z.optional(date), end: z.optional(date), comparison: z._default(z.literal('none'), 'none'), ...rowFilters, ...scope, sort_by: z._default(z.enum(SORTS), 'clicks'), sort_direction: direction, limit }),
  gsc_keyword_rankings: z.strictObject({ ...base, ...rowFilters, ...scope, sort_by: z._default(z.enum([...SORTS, 'position_change', 'click_change']), 'clicks'), sort_direction: direction, include_distribution: z._default(z.boolean(), false), limit }),
  gsc_page_performance: z.strictObject({ ...base, ...rowFilters, ...scope, sort_by: z._default(z.enum([...SORTS, 'click_change']), 'clicks'), sort_direction: direction, limit }),
  gsc_breakdown: z.strictObject({ ...base, ...scope, dimension: z.enum(['device', 'country', 'searchAppearance']), limit, /** Only these countries, by code. */ countries: z.optional(z.array(z.string()).check(z.maxLength(10))) }),
  semrush_snapshot: z.strictObject({ report: z._default(z.enum(['overview', 'keywords', 'competitors', 'pages', 'subdomains', 'countries', 'new', 'lost', 'improved', 'declined']), 'overview'), limit: z._default(whole(1, 100), 20), compare: z.optional(z.string().check(z.regex(/^\d{4}-\d{2}$/))), query_contains: z.optional(z.array(z.string())), topics: z.optional(z.array(z.string())), position_min: z.optional(z.number()), position_max: z.optional(z.number()), sort_by: z.optional(z.enum(['position'])), snapshot: z._default(z.enum(['period', 'latest']), 'period') }),
} as const;

// The shared parameters are explained once (TOOL_GUIDE) rather than in every schema: definitions count as input tokens.
const rangeProps = {
  start: { type: 'string' }, end: { type: 'string' },
  comparison: { type: 'string', enum: ['none', 'previous_period', 'previous_month', 'previous_year', 'custom'] }, comparison_start: { type: 'string' }, comparison_end: { type: 'string' },
};
const limitProp = { type: 'integer', minimum: 1, maximum: 100 };
const numberProp = { type: 'number' };
const filterProps = {
  sort_direction: { type: 'string', enum: ['desc', 'asc'] }, position_min: numberProp, position_max: numberProp, min_clicks: numberProp, max_clicks: numberProp, min_impressions: numberProp, max_impressions: numberProp, min_ctr: numberProp, max_ctr: numberProp, high_impressions_low_ctr: { type: 'boolean' },
};
const names = { type: 'array', items: { type: 'string' } };
const scopeProps = {
  topics: names, match_topics_on: { type: 'string', enum: ['keywords', 'pages'] }, sections: names, exclude_categories: names, include_related: { type: 'boolean' },
  query_contains: names, query_excludes: names, path_contains: { type: 'string' }, path_excludes: { type: 'string' }, pages: names,
  brand: { type: 'string', enum: ['all', 'branded', 'non_branded'] }, device: { type: 'string', enum: ['mobile', 'desktop', 'tablet'] }, country: { type: 'string' },
};
export const TOOL_GUIDE = `Tool parameters (the same in every tool):
- start, end: YYYY-MM-DD, final data only; omitted = the reporting period given with the question.
- comparison: only when the question is about change. previous_month = the calendar month before; previous_period = the same number of days before; previous_year; custom = comparison_start and comparison_end.
- topics: topics by name, any of them matches. match_topics_on: keywords (searches containing the topic; default for keyword tools) or pages (pages about the topic, with every search that leads to them; default otherwise). sections: website sections by name, combined with topics. exclude_categories leaves topics or sections out. include_related adds configured related terms.
- query_contains (all of the texts), query_excludes, path_contains, path_excludes: literal text in the search or the page URL.
- pages: exact page addresses, or ["previous"] for the pages listed in the previous answer; use it alone, without topics or sections.
- brand: classified by code; never filter brand terms yourself. country: 3-letter ISO code, e.g. usa.
- position_min and position_max: average position, e.g. 11 to 20 for page two. min_ctr and max_ctr: percent. limit: the number of records asked for.`;

export const GSC_AI_TOOLS = [
  { name: 'gsc_search_performance', description: 'Totals (clicks, impressions, CTR, average position) with daily, weekly and monthly trends. Without filters: the whole property. With filters: exactly the matching searches or pages, totalled by Google. Use for performance, totals and trends, overall or for a topic, section, device or country.', input_schema: { type: 'object', properties: { ...rangeProps, ...scopeProps }, additionalProperties: false } },
  { name: 'gsc_keyword_rankings', description: 'Observed search query (keyword) performance with clicks, impressions, CTR and average position. Filtering (brand, text, position, thresholds, device, country) and sorting are applied by code to the complete retrieved data before the top records are selected. sort_by position_change with a comparison lists ranking movements.', input_schema: { type: 'object', properties: { ...rangeProps, ...scopeProps, sort_by: { type: 'string', enum: ['clicks', 'impressions', 'ctr', 'position', 'position_change', 'click_change'] }, ...filterProps, include_distribution: { type: 'boolean', description: 'Include the ranking-position distribution (only when the question asks about ranking distribution).' }, limit: limitProp }, additionalProperties: false } },
  { name: 'gsc_page_performance', description: 'Landing page performance: pages with clicks, impressions, CTR and average position and, with a comparison, the pages that gained or lost the most clicks. Filtering and sorting are applied by code before the top records are selected. Use for page, URL, section or content questions.', input_schema: { type: 'object', properties: { ...rangeProps, ...scopeProps, sort_by: { type: 'string', enum: ['clicks', 'impressions', 'ctr', 'position', 'click_change'] }, ...filterProps, limit: limitProp }, additionalProperties: false } },
  { name: 'gsc_breakdown', description: 'Performance split by device, country or search appearance, with shares of clicks and impressions. Use for device, mobile/desktop, country, market or search-feature questions.', input_schema: { type: 'object', properties: { ...rangeProps, ...scopeProps, dimension: { type: 'string', enum: ['device', 'country', 'searchAppearance'] }, limit: limitProp }, required: ['dimension'], additionalProperties: false } },
  { name: 'gsc_topic_comparison', description: 'Two to five topics or sections side by side for the same period, each totalled by Google with its own filter.', input_schema: { type: 'object', properties: { ...rangeProps, ...scopeProps, top_keywords: { type: 'integer', minimum: 0, maximum: 20, description: 'Also list the top keywords of each.' } }, required: ['topics'], additionalProperties: false } },
  { name: 'gsc_keyword_page_performance', description: 'Keyword and page pairs: which page appeared for which search. Use for "which page ranks for these keywords"; to list the keywords of given pages use gsc_keyword_rankings with pages.', input_schema: { type: 'object', properties: { start: rangeProps.start, end: rangeProps.end, ...scopeProps, sort_by: { type: 'string', enum: ['clicks', 'impressions', 'ctr', 'position'] }, ...filterProps, limit: limitProp }, additionalProperties: false } },
] as const;

/** Offered to Claude only when the question involves Semrush (stored snapshots, zero API units). */
export const SEMRUSH_AI_TOOL = { name: 'semrush_snapshot', description: 'Stored Semrush snapshot for the client (no live Semrush request, no API units): estimated organic keywords, estimated organic traffic, traffic cost, Semrush rank, the Semrush ranking distribution and a limited keyword sample; report competitors, pages or subdomains lists those. Semrush values are third-party estimates; never add them to Search Console figures.', input_schema: { type: 'object', properties: { report: { type: 'string', enum: ['overview', 'keywords', 'competitors', 'pages', 'subdomains'] }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, additionalProperties: false } } as const;

// ---------------------------------------------------------------- results

const METRIC_COLUMNS: DatasetColumn[] = [
  { key: 'clicks', label: 'Clicks', type: 'integer' }, { key: 'impressions', label: 'Impressions', type: 'integer' },
  { key: 'ctr_pct', label: 'CTR', type: 'percent' }, { key: 'avg_position', label: 'Avg position', type: 'position' },
];
const COMPARE_COLUMNS: DatasetColumn[] = [
  { key: 'prev_clicks', label: 'Prev clicks', type: 'integer' }, { key: 'click_change', label: 'Click change', type: 'integer' },
  { key: 'prev_position', label: 'Prev position', type: 'position' }, { key: 'position_change', label: 'Position change (+ = improved)', type: 'position' },
];

export type WeekRow = Metrics & { weekStart: string; first: string; last: string; days: number; complete: boolean };
/** A calendar month clipped to the range; weekStart holds the month's first day so trend facts can treat it like a week. */
export type MonthRow = WeekRow & { month: string; daysInMonth: number };
export type SearchPerformanceDeckData = { kind: 'search_performance'; totals: Metrics; dateAggregate: Metrics; previousTotals: Metrics | null; trend: (Metrics & { date: string })[]; weekly: WeekRow[]; monthly: MonthRow[]; comparison: ResolvedComparison | null; /** Totals added up from keyword rows (a brand filter cannot be applied by Google). */ fromKeywords?: boolean };
export type PageDeckData = { kind: 'page_performance'; matching: number; observed: number; top: ResultRow[]; sortBy: string; direction: 'asc' | 'desc'; filters: string[]; criteria: string | null; comparison: boolean; gainingPages: number; losingPages: number; gainers: { page: string; first: number; last: number; change: number; changePct: number | null }[]; losers: { page: string; first: number; last: number; change: number; changePct: number | null }[]; resultDatasetId: string; fullDatasetId: string };
export type BreakdownDeckData = { kind: 'breakdown'; dimension: 'device' | 'country' | 'searchAppearance'; limit?: number; rows: { label: string; code: string; clicks: number; impressions: number; clickShare: number; impressionShare: number }[] };
export type ResultRow = { label: string; clicks: number; impressions: number; ctr: number; position: number | null; prevClicks?: number | null; clickChange?: number | null; prevPosition?: number | null; positionChange?: number | null; brand?: string };
export type KeywordDeckData = { kind: 'keyword_rankings'; observed: number; matching: number; buckets: { bucket: string; count: number }[]; exactPositionOne: number; distributionIncluded: boolean; top: ResultRow[]; sortBy: string; direction: 'asc' | 'desc'; filters: string[]; criteria: string | null; brand: { filter: 'branded' | 'non_branded'; configured: number; inferred: number; configuredExamples: string[]; inferredExamples: string[]; inferredRule: string; version: string } | null; resultDatasetId: string; fullDatasetId: string; /** Largest ranking changes, when asked for. */ movement?: { up: ResultRow[]; down: ResultRow[]; improved: number; declined: number; minImpressions: number } | null };
export type TopicComparisonDeckData = { kind: 'topic_comparison'; on: MatchOn; brand: BrandFilter; rows: { name: string; label: string; metrics: Metrics; previous: Metrics | null }[]; overlap: Metrics | null; hasTrend: boolean; resultDatasetId: string };
export type KeywordPageDeckData = { kind: 'keyword_pages'; observed: number; matching: number; top: (ResultRow & { page: string })[]; sortBy: string; direction: 'asc' | 'desc'; resultDatasetId: string; fullDatasetId: string };
/** What a filtered result covers: a business label and the matching rules in plain words. */
export type OutcomeScope = { label: string; matchOn: MatchOn | null; names: string[]; rules: string[]; note: string };
export type SemrushDeckData = { kind: 'semrush_snapshot'; period: string | null; snapshotType: string; retrievedAt: string; coverage: string; notes: string[]; /** The day Semrush states for its figures. */ reportedAt?: string; /** Month whose figures are given as `previous`. */ comparedWith?: string; aggregate: { label: string; value: number | null; previous?: number | null; cite: string; /** A position group; left out where sources stand side by side. */ band?: true }[]; keywords: { keyword: string; position: number | null; searchVolume: number | null; traffic: number | null; url: string }[] };
export type ToolOutcome = {
  tool: ToolName; input: Record<string, unknown>; range: Range; comparison: ResolvedComparison | null; comparisonNote: string | null;
  summary: Record<string, unknown>; datasets: StoredDataset[]; deckData: SearchPerformanceDeckData | PageDeckData | BreakdownDeckData | KeywordDeckData | TopicComparisonDeckData | KeywordPageDeckData | SemrushDeckData | ProviderDeckData | null;
  /** When Search Console supplied the oldest list of this result. */
  updatedAt?: string;
  /** Set when the result covers part of the property only. */
  scope?: OutcomeScope | null;
  recordsRetrieved: number; recordsSentToClaude: number; gscRequests: number; cacheHits: number; truncated: boolean;
  /** True when an identical earlier call in the same interaction supplied this outcome. */
  duplicate?: boolean;
};
type ToolResult = Omit<ToolOutcome, 'gscRequests' | 'cacheHits' | 'recordsRetrieved' | 'input' | 'comparisonNote' | 'duplicate' | 'scope'>;

function coverageNote(truncated: boolean, rows: number, scope: string) {
  const noun = ({ 'query rows': 'keywords', 'page rows': 'pages', 'device rows': 'device types', 'country rows': 'countries', 'searchAppearance rows': 'search appearance types' } as Record<string, string>)[scope] ?? scope;
  return truncated
    ? `Showing ${rows.toLocaleString('en-US')} available ${noun}.`
    : `All ${rows.toLocaleString('en-US')} ${noun} Search Console reported for this period.${noun === 'keywords' || noun === 'pages' ? ' Google does not report anonymized queries, so these are observed searches, not every ranking.' : ''}`;
}

/** Exact values for datasets: tables round for display, CSV exports keep these. */
/** Rounded values for the compact summaries Claude reads. */
function summaryCells(row: Metrics) { return [row.clicks, row.impressions, ctrPct(row.ctr), row.impressions ? r2(row.position) : null]; }


/** Exclusive groups, the same as in Standard Reports (lib/ranking-metrics.ts). */
function distribution({ groups }: PositionCounts) {
  return {
    exclusive_buckets: Object.fromEntries(RANK_GROUPS.map((group, index) => [group.range, groups[index]])),
    exact_position_1: groups[0],
  };
}

/** Automated or spam searches ("casino.example -slot", "site:…"): not an audience to improve CTR for. */
const SEARCH_OPERATOR = /(?:^|\s)-[\p{L}\p{N}]|\b(?:site|inurl|intitle|filetype):/iu;
const MOVER_MIN_IMPRESSIONS = 100;
const RANK_TOP = 5;
/** Rank metric named after the list's sort order, so a rank always says which metric it ranks: clicks_rank, impressions_rank, position_rank… */
const rankMetric = (sortBy: string) => `${sortBy === 'click_change' ? 'clicks_change' : sortBy}_rank`;
/**
 * Code-computed orderings of the rows listed to Claude, so superlatives ("highest CTR",
 * "best position") never rest on the model reading a table by eye. Ties keep list order.
 */
export function listRankings(rows: readonly { cite: string; row: Metrics }[]) {
  if (rows.length < 3) return null;
  const order = (value: (row: Metrics) => number, ascending: boolean, eligible: (row: Metrics) => boolean = () => true) =>
    rows.filter(item => eligible(item.row)).map((item, index) => ({ ...item, index })).sort((a, b) => (ascending ? value(a.row) - value(b.row) : value(b.row) - value(a.row)) || a.index - b.index).slice(0, RANK_TOP).map(item => item.cite);
  const shown = (row: Metrics) => row.impressions > 0;
  return {
    note: `Orderings of the ${rows.length} listed rows only (first ${RANK_TOP} of each), computed by code. Any highest/lowest/best/worst/most/least/leading claim about these rows must come from these orderings or the list's own sort order.`,
    clicks_highest_first: order(row => row.clicks, false), impressions_highest_first: order(row => row.impressions, false),
    ctr_highest_first: order(row => row.ctr, false, shown), ctr_lowest_first: order(row => row.ctr, true, shown),
    position_best_first: order(row => row.position, true, shown), position_worst_first: order(row => row.position, false, shown),
  };
}
export const CITATION_GUIDE = 'Write every metric value as a citation token {{metric:cite}} built from the cite keys below, e.g. {{clicks:total}}, {{position:week:2026-11-02}}. Change metrics render their own direction words: {{clicks_change_pct:total}} renders as "5.9% lower" and the absolute change {{clicks_change:total}} as "8,025 more"; add |abs for the bare magnitude after a verb such as rose/fell ({{clicks_change:total|abs}} → "8,025"). Never type a metric value yourself.';
const CHANGE_METRICS = ['clicks_change', 'clicks_change_pct', 'impressions_change_pct', 'ctr_change_pp', 'position_change'];

// ---------------------------------------------------------------- session

type Entity = { dimension: string; value: string; label: string };
type ComparisonRef = { kind: ResolvedComparison['kind']; label: string; range: Range };
type ToolInput = Record<string, unknown> & { start?: string; end?: string; comparison: ComparisonKind; comparison_start?: string; comparison_end?: string };
export type GscToolSessionOptions = { log?: GscRequestLog; policy?: ComparisonPolicy | null; clientId?: string };

export class GscToolSession {
  readonly outcomes: ToolOutcome[] = [];
  readonly evidence = new EvidenceRegistry();
  readonly log: GscRequestLog;
  readonly policy: ComparisonPolicy | null;
  readonly clientId: string;
  /** Identical tool calls in one interaction are answered once (request deduplication). */
  private readonly executed = new Map<string, ToolOutcome>();
  constructor(readonly defaultRange: Range, readonly owner: string, options: GscToolSessionOptions | GscRequestLog = {}) {
    const opts = options instanceof GscRequestLog ? { log: options } : options;
    this.log = opts.log ?? new GscRequestLog(); this.policy = opts.policy ?? null; this.clientId = opts.clientId ?? DEFAULT_CLIENT_ID;
  }

  /** Evidence from an earlier answer in the same conversation, so its cite keys stay valid. */
  preloadEvidence(records: readonly Evidence[]) { for (const record of records) { this.evidence.add(record); this.scopes.add(record.key.split(':')[1] ?? ''); } }
  /** Cite scopes in use; the same report for other input gets a new one ("organic2"), so earlier cites keep their value. */
  private readonly scopes = new Set<string>();
  private scopeId(base: string) { let id = base; for (let n = 2; this.scopes.has(id); n += 1) id = `${base}${n}`; this.scopes.add(id); return id; }

  /** One tool call. The summary is what an AI provider may read, so personal details are removed from it here. */
  async execute(name: string, rawInput: unknown): Promise<ToolOutcome> {
    const outcome = await this.retrieve(name, rawInput);
    if (!outcome.duplicate) outcome.summary = cleanForAi(outcome.summary);
    return outcome;
  }
  private async retrieve(name: string, rawInput: unknown): Promise<ToolOutcome> {
    if (PROVIDER_TOOLS.includes(name)) return this.provider(name as ProviderToolName, rawInput);
    if (!(name in schemas)) throw new ToolInputError(`Unknown tool ${name}.`);
    const parsed = schemas[name as GscToolName].safeParse(rawInput ?? {});
    if (!parsed.success) throw new ToolInputError(parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; '));
    const input = parsed.data as ToolInput;
    if (name === 'semrush_snapshot') return this.remember(name, input, await this.semrushSnapshot(input as never));
    const range = { start: input.start ?? this.defaultRange.start, end: input.end ?? this.defaultRange.end };
    const dedupeKey = JSON.stringify([name, { ...input, start: range.start, end: range.end }]);
    const earlier = this.executed.get(dedupeKey);
    if (earlier) { this.log.cacheHits += 1; return { ...earlier, gscRequests: 0, cacheHits: 1, recordsRetrieved: 0, duplicate: true }; }
    if (range.start > range.end) throw new ToolInputError('start must be on or before end.');
    if (range.end > cutoffDate()) throw new ToolInputError(`GSC data is finalized through ${cutoffDate()}.`);
    if (dayCount(range) > RETENTION_DAYS) throw new ToolInputError('GSC retains about 16 months of data; use a shorter range.');
    if (input.position_min !== undefined && input.position_max !== undefined && Number(input.position_min) > Number(input.position_max)) throw new ToolInputError('position_min must not exceed position_max.');
    if (range.end < retainedSince(15)) throw new ToolInputError('No data is available: GSC keeps about 16 months of data; use a more recent period.');
    const needsComparison = (name === 'gsc_keyword_rankings' && /change/.test(String(input.sort_by))) || (name === 'gsc_page_performance' && input.sort_by === 'click_change');
    let { comparison: resolved, note } = this.chooseComparison(input, range, needsComparison);
    // A comparison period that Search Console no longer keeps would be incomplete, so it is stated instead of shown.
    if (resolved && resolved.range.start < retainedSince()) { note = `${NO_COMPARISON} Search Console keeps about 16 months of data, which does not cover ${formatRange(resolved.range)}.`; resolved = null; }
    const before = { requests: this.log.requests, cacheHits: this.log.cacheHits, rows: this.log.rowsRetrieved, times: this.log.times.length };
    const part = scopeOf(input as ScopeInput, name as ToolName, this.clientId);
    let outcome: ToolResult;
    if (name === 'gsc_search_performance') outcome = await withLargeRequestSlotIf((input as ScopeInput).brand !== 'all', () => this.searchPerformance(range, resolved, input as never, part));
    else if (name === 'gsc_topic_comparison') outcome = await withLargeRequestSlot(() => this.topicComparison(range, resolved, input as never));
    else if (name === 'gsc_keyword_page_performance') outcome = await withLargeRequestSlot(() => this.keywordPages(range, input as never));
    else if (name === 'gsc_breakdown') outcome = await this.breakdown(range, resolved, input as never);
    // Keyword and page lists can hold hundreds of thousands of rows, so only a few are processed at once.
    else outcome = await withLargeRequestSlot(() => name === 'gsc_keyword_rankings' ? this.keywordRankings(range, resolved, input as never) : this.pagePerformance(range, resolved, input as never));
    outcome.summary.comparison_period = resolved ? { kind: resolved.kind, label: resolved.label, start: resolved.range.start, end: resolved.range.end } : 'none';
    if (note) outcome.summary.comparison_note = note;
    if (part) outcome.summary.covers = { label: part.label, rules: part.rules, note: part.note };
    const result: ToolOutcome = { ...outcome, updatedAt: this.updatedSince(before.times), scope: part, input, comparisonNote: note, gscRequests: this.log.requests - before.requests, cacheHits: this.log.cacheHits - before.cacheHits, recordsRetrieved: this.log.rowsRetrieved - before.rows };
    this.outcomes.push(result);
    this.executed.set(dedupeKey, result);
    return result;
  }

  private updatedSince(count: number): string | undefined { return this.log.times.slice(count).sort()[0]; }

  /** GA4, Ahrefs and pages compared across sources (lib/provider-ai-tools.ts). */
  private async provider(name: ProviderToolName, rawInput: unknown): Promise<ToolOutcome> {
    const parsed = providerSchemas[name].safeParse(rawInput ?? {});
    if (!parsed.success) throw new ToolInputError(parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; '));
    const input = parsed.data as unknown as ToolInput; const range = { start: input.start ?? this.defaultRange.start, end: input.end ?? this.defaultRange.end };
    const key = JSON.stringify([name, { ...input, ...range }]); const earlier = this.executed.get(key);
    if (earlier) return { ...earlier, gscRequests: 0, cacheHits: 0, recordsRetrieved: 0, duplicate: true };
    if (range.start > range.end) throw new ToolInputError('start must be on or before end.');
    if (range.end > cutoffDate() && name !== 'ahrefs_report') throw new ToolInputError(`Data is finalized through ${cutoffDate()}.`);
    if (name === 'page_comparison' && dayCount(range) > RETENTION_DAYS) throw new ToolInputError('GSC retains about 16 months of data; use a shorter range.');
    const { comparison: resolved, note } = this.chooseComparison(input, range, name === 'page_comparison' || input.sort_by === 'change');
    const before = { requests: this.log.requests, cacheHits: this.log.cacheHits, rows: this.log.rowsRetrieved, times: this.log.times.length };
    const ctx: ProviderToolContext = {
      owner: this.owner, clientId: this.clientId, range, comparison: resolved, scopeId: base => this.scopeId(base),
      register: (cite, metric, value, unit, period, entity, comparison, complete) => this.register(cite, metric, value, unit, period, entity, name, comparison, complete),
      registerGsc: (scope, row, previous, period, comparison, entity) => { this.registerMetrics(scope, row, period, entity, name); if (previous && comparison) { this.registerMetrics(`${scope}:comparison`, previous, comparison.range, entity, name); this.registerChanges(scope, row, previous, period, entity, name, comparison); } },
      gscPages: (period, scoped) => fetchRows(this.log, { ...period, dimensions: ['page'], filters: scopeFilters(scoped, 'pages', this.clientId) }),
    };
    const run = () => runProviderTool(name, ctx, parsed.data); const outcome = name === 'page_comparison' ? await withLargeRequestSlot(run) : await run();
    const result: ToolOutcome = { tool: name, ...outcome, updatedAt: this.updatedSince(before.times), input, comparisonNote: note, gscRequests: this.log.requests - before.requests, cacheHits: this.log.cacheHits - before.cacheHits, recordsRetrieved: name === 'page_comparison' ? this.log.rowsRetrieved - before.rows : outcome.recordsSentToClaude };
    this.outcomes.push(result); this.executed.set(key, result);
    return result;
  }

  private remember(name: string, input: ToolInput, outcome: ToolResult): ToolOutcome {
    const key = JSON.stringify([name, input]);
    const earlier = this.executed.get(key);
    if (earlier) return { ...earlier, duplicate: true, gscRequests: 0, cacheHits: 0, recordsRetrieved: 0 };
    const result: ToolOutcome = { ...outcome, input, comparisonNote: null, gscRequests: 0, cacheHits: 0, recordsRetrieved: outcome.recordsSentToClaude };
    this.outcomes.push(result); this.executed.set(key, result);
    return result;
  }

  /**
   * Applies the question's comparison policy to the model's requested
   * comparison: no comparison unless the question asks for one (or a
   * change-based sort needs one), and an explicitly named type always wins.
   */
  private chooseComparison(input: ToolInput, range: Range, needed: boolean): { comparison: ResolvedComparison | null; note: string | null } {
    let kind: ComparisonKind = input.comparison;
    let custom: Partial<Range> | undefined = input.comparison_start || input.comparison_end ? { start: input.comparison_start, end: input.comparison_end } : undefined;
    let note: string | null = null;
    const policy = this.policy;
    if (policy) {
      if (!policy.requested && !needed) {
        if (kind !== 'none') note = `Comparison not retrieved: the question does not ask for one (${policy.reason}).`;
        kind = 'none';
      } else if (policy.kind) {
        if (kind !== 'none' && kind !== policy.kind) note = `Comparison set to ${policy.kind.replace('_', ' ')} because the ${policy.reason}.`;
        kind = policy.kind; if (policy.kind === 'custom') custom = policy.custom;
      }
    }
    // Change asked for without naming a period: whole-month reports use complete calendar months, not equal day counts.
    const unnamed = Boolean(policy && policy.requested && !policy.kind) && kind === 'previous_period';
    if ((kind === 'none' && needed) || (unnamed && wholeMonths(range))) {
      const added = kind === 'none';
      const fallback = defaultComparison(range); kind = fallback.kind; custom = fallback.custom;
      if (added) note = `${kind === 'previous_period' ? 'Previous equivalent-length period' : 'Preceding complete calendar month' + (custom ? 's' : '')} added because a change-based sort was requested.`;
    }
    try { return { comparison: resolveComparison(range, kind, custom), note }; }
    catch (error) { throw new ToolInputError((error as Error).message); }
  }

  private register(key: string, metric: string, value: number | null, unit: EvidenceUnit, period: Range, entity: Entity, source: ToolName, comparison?: { ref: ComparisonRef; currentValue: number; previousValue: number }, complete?: boolean) {
    if (value === null || !Number.isFinite(value)) return;
    this.evidence.add({
      key, metric, family: familyOf(metric), value, unit, period, entity, source, ...(complete ? { complete } : {}),
      ...(comparison ? { comparison: { kind: comparison.ref.kind, label: comparison.ref.label, period: { ...comparison.ref.range, label: formatRange(comparison.ref.range) }, currentValue: comparison.currentValue, previousValue: comparison.previousValue } } : {}),
    });
  }

  /** Thresholds of a "high impressions, low CTR" selection, citable like any other figure. */
  private registerCriteria(criteria: LowCtrCriteria, range: Range, entity: Entity, source: ToolName) {
    this.register('impressions_threshold:criteria', 'impressions_threshold', criteria.minImpressions, 'count', range, entity, source);
    this.register('ctr_threshold:criteria', 'ctr_threshold', criteria.maxCtr * 100, 'percent', range, entity, source);
  }

  private registerText(key: string, metric: string, text: string, value: number, period: Range, entity: Entity, source: ToolName) {
    this.evidence.add({ key, metric, family: familyOf(metric), value, unit: 'text', text, period, entity, source });
  }

  /** Registers deterministic patterns and ranges (method: TREND_METHOD) and returns the summary block for Claude. */
  private registerTrendFacts(facts: TrendFacts, kind: PeriodKind, source: ToolName): Record<string, unknown> {
    const suffix = kind === 'week' ? 'full-weeks' : 'full-months';
    const spanRange = { start: facts.span.start, end: facts.span.end };
    const spanEntity: Entity = { dimension: kind === 'week' ? 'full_weeks' : 'full_months', value: `${facts.span.start}..${facts.span.end}`, label: `${kind === 'week' ? 'full weeks' : 'full months'} ${facts.span.label}` };
    const unitOf: Record<TrendMetric, EvidenceUnit> = { clicks: 'count', impressions: 'count', ctr: 'percent', position: 'position' };
    const periodEntity = (row: WeekRow, which: string): Entity => ({ dimension: kind, value: row.weekStart, label: `${which} ${kind === 'week' ? 'full week' : 'full month'} (${periodLabel(row, kind)})` });
    const cites: Record<string, Record<string, string>> = {};
    const preview: Record<string, string> = {};
    for (const item of facts.metrics) {
      const m = item.metric;
      this.registerText(`${m}_pattern:${suffix}`, `${m}_pattern`, item.pattern, item.directions.length, spanRange, spanEntity, source);
      this.register(`${m}_min:${suffix}`, `${m}_min`, metricValue(m, item.lowest), unitOf[m], { start: item.lowest.first, end: item.lowest.last }, periodEntity(item.lowest, 'lowest'), source);
      this.register(`${m}_max:${suffix}`, `${m}_max`, metricValue(m, item.highest), unitOf[m], { start: item.highest.first, end: item.highest.last }, periodEntity(item.highest, 'highest'), source);
      cites[m] = { pattern: `${m}_pattern:${suffix}`, [`lowest_${kind}`]: `${m}_min:${suffix}`, [`highest_${kind}`]: `${m}_max:${suffix}`, [`first_to_last_full_${kind}`]: `${m === 'ctr' ? 'ctr_change_pp' : m === 'position' ? 'position_change' : `${m}_change_pct`}:${kind}s:first-to-last` };
      preview[`${m}_pattern:${suffix}`] = item.pattern;
    }
    if (facts.weekdayWeekend && kind === 'week') {
      const dayType = (value: string, label: string): Entity => ({ dimension: 'day_type', value, label });
      this.registerText(`clicks_weekday_pattern:${suffix}`, 'clicks_weekday_pattern', facts.weekdayWeekend.text, facts.weekdayWeekend.weeksWeekdaysAbove, spanRange, spanEntity, source);
      this.register('clicks_avg:weekdays', 'clicks_avg', facts.weekdayWeekend.weekdayAvg, 'count', spanRange, dayType('weekday', `average clicks per weekday (Mon–Fri), ${facts.span.label}`), source);
      this.register('clicks_avg:weekend-days', 'clicks_avg', facts.weekdayWeekend.weekendAvg, 'count', spanRange, dayType('weekend', `average clicks per weekend day (Sat–Sun), ${facts.span.label}`), source);
      cites.weekday_weekend = { pattern: `clicks_weekday_pattern:${suffix}`, weekday_average_clicks: 'clicks_avg:weekdays', weekend_average_clicks: 'clicks_avg:weekend-days' };
      preview[`clicks_weekday_pattern:${suffix}`] = facts.weekdayWeekend.text;
    }
    return {
      method: TREND_METHOD,
      wording_rule: `Describe trends only with these cited patterns, ranges and changes, e.g. "Clicks {{clicks_pattern:${suffix}}}" or "CTR ranged from {{ctr_min:${suffix}}} to {{ctr_max:${suffix}}}". Do not use characterisations such as steady, stable, flat, sharp, significant, dramatic, gradual, slight or modest: no tool result defines them.`,
      cites, pattern_text: preview,
    };
  }

  private registerMetrics(scope: string, row: Metrics, period: Range, entity: Entity, source: ToolName) {
    this.register(`clicks:${scope}`, 'clicks', row.clicks, 'count', period, entity, source);
    this.register(`impressions:${scope}`, 'impressions', row.impressions, 'count', period, entity, source);
    this.register(`ctr:${scope}`, 'ctr', row.ctr * 100, 'percent', period, entity, source);
    if (row.impressions) this.register(`position:${scope}`, 'position', row.position, 'position', period, entity, source);
  }

  private registerChanges(scope: string, current: Metrics, previous: Metrics, period: Range, entity: Entity, source: ToolName, ref: ComparisonRef) {
    this.register(`clicks_change:${scope}`, 'clicks_change', current.clicks - previous.clicks, 'count_change', period, entity, source, { ref, currentValue: current.clicks, previousValue: previous.clicks });
    this.register(`clicks_change_pct:${scope}`, 'clicks_change_pct', pctChange(current.clicks, previous.clicks), 'percent_change', period, entity, source, { ref, currentValue: current.clicks, previousValue: previous.clicks });
    this.register(`impressions_change_pct:${scope}`, 'impressions_change_pct', pctChange(current.impressions, previous.impressions), 'percent_change', period, entity, source, { ref, currentValue: current.impressions, previousValue: previous.impressions });
    this.register(`ctr_change_pp:${scope}`, 'ctr_change_pp', (current.ctr - previous.ctr) * 100, 'percentage_points', period, entity, source, { ref, currentValue: current.ctr * 100, previousValue: previous.ctr * 100 });
    if (current.impressions && previous.impressions) this.register(`position_change:${scope}`, 'position_change', current.position - previous.position, 'position_change', period, entity, source, { ref, currentValue: current.position, previousValue: previous.position });
  }

  private async searchPerformance(range: Range, resolved: ResolvedComparison | null, input: ScopeInput, part: OutcomeScope | null): Promise<ToolResult> {
    const source = 'gsc_search_performance' as const;
    const filters = scopeFilters(input, 'pages', this.clientId); const byBrand = input.brand !== 'all';
    const brandTotals = byBrand ? (period: Range) => this.brandTotals(period, filters, input) : null;
    const [total, trend, previousTotal] = await Promise.all([
      brandTotals ? brandTotals(range) : fetchRows(this.log, { ...range, dimensions: [], filters }),
      brandTotals ? Promise.resolve({ rows: [] as KeyedRow[], requests: 0, truncated: false }) : fetchRows(this.log, { ...range, dimensions: ['date'], filters }),
      resolved ? (brandTotals ? brandTotals(resolved.range) : fetchRows(this.log, { ...resolved.range, dimensions: [], filters })) : Promise.resolve(null),
    ]);
    const trendRows = trend.rows.map(row => ({ ...row, date: row.key })).sort((a, b) => a.date.localeCompare(b.date));
    const dateAggregate = aggregateRows(trendRows);
    // Property totals come from the dimensionless GSC query; the date-level
    // aggregate is the fallback and the cross-check.
    const strip = (row: KeyedRow): Metrics => ({ clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position });
    const totals = total.rows[0] ? strip(total.rows[0]) : dateAggregate;
    const previousTotals = previousTotal ? (previousTotal.rows[0] ? strip(previousTotal.rows[0]) : aggregateRows([])) : null;

    const property: Entity = { dimension: 'property', value: part ? part.label : 'property', label: part ? `total for ${part.label}` : 'property total' };
    this.registerMetrics('total', totals, range, property, source);
    if (previousTotals && resolved) {
      this.registerMetrics('comparison', previousTotals, resolved.range, property, source);
      this.registerChanges('total', totals, previousTotals, range, property, source, resolved);
    }
    for (const row of trendRows) this.registerMetrics(`day:${row.date}`, row, { start: row.date, end: row.date }, { dimension: 'day', value: row.date, label: formatRange({ start: row.date, end: row.date }) }, source);

    const weeks = weeklyRows(trendRows);
    const weekLabel = (week: WeekRow) => `${formatRange({ start: week.first, end: week.last })}${week.complete ? '' : ` (partial week: ${week.days} of 7 days)`}`;
    const weekEntity = (week: WeekRow): Entity => ({ dimension: 'week', value: week.weekStart, label: weekLabel(week) });
    for (const week of weeks) this.registerMetrics(`week:${week.weekStart}`, week, { start: week.first, end: week.last }, weekEntity(week), source);
    const full = weeks.filter(week => week.complete);
    const weekRef = (week: WeekRow, label: string): ComparisonRef => ({ kind: 'custom', label: `${label}, ${formatRange({ start: week.first, end: week.last })}`, range: { start: week.first, end: week.last } });
    full.slice(1).forEach((week, index) => this.registerChanges(`week:${week.weekStart}`, week, full[index], { start: week.first, end: week.last }, weekEntity(week), source, weekRef(full[index], 'previous full week')));
    if (full.length >= 2) {
      const first = full[0]; const last = full[full.length - 1];
      this.registerChanges('weeks:first-to-last', last, first, { start: last.first, end: last.last }, { dimension: 'week', value: last.weekStart, label: `last full week (${formatRange({ start: last.first, end: last.last })}) vs first full week` }, source, weekRef(first, 'first full week'));
    }

    // Deterministic patterns, ranges and weekday/weekend facts (method in lib/trend-facts.ts).
    const facts = trendFacts(weeks, trendRows);
    const factsSummary = facts ? this.registerTrendFacts(facts, 'week', source) : null;

    // Calendar months, for ranges that span more than one month (e.g. "last 12 complete months").
    const months = range.start.slice(0, 7) === range.end.slice(0, 7) ? [] : brandTotals ? await this.brandMonths(range, brandTotals) : monthlyRows(trendRows, range);
    const monthLabel = (month: MonthRow) => `${periodLabel(month, 'month')}${month.complete ? '' : ` (partial month: ${month.days} of ${month.daysInMonth} days)`}`;
    const monthEntity = (month: MonthRow): Entity => ({ dimension: 'month', value: month.month, label: monthLabel(month) });
    const monthRef = (month: MonthRow, label: string): ComparisonRef => ({ kind: 'custom', label: `${label}, ${periodLabel(month, 'month')}`, range: { start: month.first, end: month.last } });
    for (const month of months) this.registerMetrics(`month:${month.month}`, month, { start: month.first, end: month.last }, monthEntity(month), source);
    const fullMonths = months.filter(month => month.complete);
    fullMonths.slice(1).forEach((month, index) => this.registerChanges(`month:${month.month}`, month, fullMonths[index], { start: month.first, end: month.last }, monthEntity(month), source, monthRef(fullMonths[index], 'previous full month')));
    let monthlySummary: Record<string, unknown> | null = null;
    if (months.length) {
      let peakCite: string | null = null;
      if (fullMonths.length >= 2) {
        const first = fullMonths[0]; const last = fullMonths[fullMonths.length - 1];
        this.registerChanges('months:first-to-last', last, first, { start: last.first, end: last.last }, { dimension: 'month', value: last.month, label: `last full month (${periodLabel(last, 'month')}) vs first full month` }, source, monthRef(first, 'first full month'));
        // Every full month against the full month with the most clicks.
        const peak = fullMonths.reduce((best, month) => (month.clicks > best.clicks ? month : best));
        peakCite = `month:${peak.month}`;
        for (const month of fullMonths) if (month !== peak) this.registerChanges(`month:${month.month}:vs-peak-clicks`, month, peak, { start: month.first, end: month.last }, monthEntity(month), source, monthRef(peak, 'highest-clicks full month'));
      }
      const monthFacts = trendFacts(months, trendRows, 'month');
      monthlySummary = {
        note: 'Calendar months clipped to the period. Partial months (full_month=false) are kept and labelled; their totals cover fewer days and must not be compared with full months. Month-over-month changes compare consecutive FULL months only. Average position: lower is better.',
        columns: ['cite', 'month', 'days', 'full_month', 'clicks', 'impressions', 'ctr_pct', 'avg_position'],
        rows: months.map(month => [`month:${month.month}`, periodLabel(month, 'month'), month.days, month.complete, ...summaryCells(month)]),
        changes: fullMonths.length >= 2 ? {
          month_over_month_cites: fullMonths.slice(1).map(month => `month:${month.month}`), first_to_last_full_month_cite: 'months:first-to-last',
          highest_clicks_full_month: peakCite, versus_highest_clicks_month: 'month:<YYYY-MM>:vs-peak-clicks, e.g. {{clicks_change_pct:month:<YYYY-MM>:vs-peak-clicks}} compares that full month with the highest-clicks full month',
          change_metrics: CHANGE_METRICS,
        } : null,
        ...(monthFacts ? { trend_facts: this.registerTrendFacts(monthFacts, 'month', source) } : {}),
      };
    }
    // Long ranges: monthly rows go to Claude; weekly and daily rows stay in the tables (token limit).
    const long = months.length > 2;

    const daily = trendRows.length <= 45;
    const byClicks = [...trendRows].sort((a, b) => b.clicks - a.clicks);
    const summary: Record<string, unknown> = {
      tool: source, period: { ...range, label: describePeriod(range) }, data_scope: part ? `Google Search Console totals for ${part.label} only, not the whole property.` : 'Property-level totals from Google Search Console (web search, finalized data).', citation_guide: CITATION_GUIDE,
      totals: { cite: 'total', columns: ['clicks', 'impressions', 'ctr_pct', 'avg_position'], values: summaryCells(totals) },
      ...(monthlySummary ? { monthly_trend: monthlySummary } : {}),
      weekly_trend: long ? { note: `${weeks.length} Monday–Sunday weeks are in the weekly table shown to the user; they are not listed here because the range is long. Use the monthly trend.` } : {
        note: 'Monday-start weeks clipped to the period. Partial weeks (full_week=false) are kept and labelled; their totals cover fewer days and must not be compared with full weeks. Week-over-week changes compare consecutive FULL weeks only. Average position: lower is better.',
        columns: ['cite', 'period', 'days', 'full_week', 'clicks', 'impressions', 'ctr_pct', 'avg_position'],
        rows: weeks.map(week => [`week:${week.weekStart}`, formatRange({ start: week.first, end: week.last }), week.days, week.complete, ...summaryCells(week)]),
        changes: full.length >= 2 ? { week_over_week_cites: full.slice(1).map(week => `week:${week.weekStart}`), first_to_last_full_week_cite: 'weeks:first-to-last', change_metrics: CHANGE_METRICS } : null,
      },
      ...(daily ? { daily_trend: { columns: ['cite', 'clicks', 'impressions', 'ctr_pct', 'avg_position'], rows: trendRows.map(row => [`day:${row.date}`, ...summaryCells(row)]) } } : {}),
      ...(factsSummary && !long ? { trend_facts: factsSummary } : {}),
      trend_highlights: byClicks.length ? { highest_clicks_day: `day:${byClicks[0].date}`, lowest_clicks_day: `day:${byClicks[byClicks.length - 1].date}` } : null,
      coverage: { days_returned: trendRows.length, days_in_period: dayCount(range) },
    };
    if (previousTotals && resolved) summary.comparison = { cite: 'comparison', cite_example: '{{clicks:comparison}}, {{ctr:comparison}}', period_label: resolved.label, values: summaryCells(previousTotals), change_cite: 'total', change_metrics: CHANGE_METRICS };

    const about = part ? ` (${part.label})` : '';
    const weeklyDataset = saveDataset({
      owner: this.owner, kind: 'weekly_trend', title: `Weekly search performance${about}`, range,
      columns: [
        { key: 'period', label: 'Week', type: 'text', width: 'label', sortKey: 'week_start' }, { key: 'days', label: 'Days', type: 'text', width: 'label', sortKey: 'day_count' }, ...METRIC_COLUMNS,
        { key: 'week_start', label: 'Week start (Monday)', type: 'text', exportOnly: true }, { key: 'first_day', label: 'First day', type: 'text', exportOnly: true },
        { key: 'last_day', label: 'Last day', type: 'text', exportOnly: true }, { key: 'day_count', label: 'Days in period', type: 'integer', exportOnly: true },
        { key: 'full_week', label: 'Full week', type: 'text', exportOnly: true },
      ],
      rows: weeks.map(week => ({ period: formatRange({ start: week.first, end: week.last }).replace(/, \d{4}$/, ''), days: week.complete ? '7 of 7' : `${week.days} of 7`, ...metricCells(week), week_start: week.weekStart, first_day: week.first, last_day: week.last, day_count: week.days, full_week: week.complete ? 'yes' : 'no' })),
      coverage: { rows: weeks.length, gscRequests: trend.requests, truncated: false, note: 'Weeks run from Monday to Sunday. The Days column shows how many days of a week belong to the selected period. Values are aggregated from daily Search Console data (CTR = clicks ÷ impressions; position impression-weighted).' },
    });
    const monthlyDataset = months.length ? saveDataset({
      owner: this.owner, kind: 'monthly_trend', title: `Monthly search performance${about}`, range,
      columns: [
        { key: 'period', label: 'Month', type: 'text', width: 'label', sortKey: 'month' }, { key: 'days', label: 'Days', type: 'text', width: 'label', sortKey: 'day_count' }, ...METRIC_COLUMNS,
        { key: 'month', label: 'Month (YYYY-MM)', type: 'text', exportOnly: true }, { key: 'first_day', label: 'First day', type: 'text', exportOnly: true },
        { key: 'last_day', label: 'Last day', type: 'text', exportOnly: true }, { key: 'day_count', label: 'Days in period', type: 'integer', exportOnly: true },
        { key: 'full_month', label: 'Full month', type: 'text', exportOnly: true },
      ],
      rows: months.map(month => ({ period: periodLabel(month, 'month'), days: month.complete ? `${month.days} of ${month.daysInMonth}` : `${month.days} of ${month.daysInMonth}`, ...metricCells(month), month: month.month, first_day: month.first, last_day: month.last, day_count: month.days, full_month: month.complete ? 'yes' : 'no' })),
      coverage: { rows: months.length, gscRequests: trend.requests, truncated: false, note: 'The Days column shows how many days of a month belong to the selected period. Values are aggregated from daily Search Console data (CTR = clicks ÷ impressions; position impression-weighted).' },
    }) : null;
    const dataset = saveDataset({ owner: this.owner, kind: 'daily_trend', title: `Daily search performance${about}`, range, columns: [{ key: 'date', label: 'Date', type: 'text', width: 'label' }, ...METRIC_COLUMNS], rows: trendRows.map(row => ({ date: row.date, ...metricCells(row) })), coverage: { rows: trendRows.length, gscRequests: total.requests + trend.requests + (previousTotal?.requests ?? 0), truncated: false, note: `${trendRows.length} of ${dayCount(range)} days reported by Search Console.` } });
    return { tool: source, range, comparison: resolved, summary, datasets: [...(monthlyDataset ? [monthlyDataset] : []), ...(byBrand ? [] : [weeklyDataset, dataset])], deckData: { kind: 'search_performance', ...(byBrand ? { fromKeywords: true } : {}), totals, dateAggregate, previousTotals, trend: trendRows, weekly: weeks, monthly: months, comparison: resolved }, recordsSentToClaude: (daily ? trendRows.length : 0) + (long ? 0 : weeks.length) + months.length + 1 + (previousTotals ? 1 : 0), truncated: byBrand && Boolean(total.truncated || previousTotal?.truncated) };
  }

  /** Brand rules cannot be expressed as a Search Console filter, so branded totals are added up from classified keyword rows. */
  private async brandTotals(range: Range, filters: GscFilter[], input: ScopeInput): Promise<{ rows: KeyedRow[]; requests: number; truncated: boolean }> {
    const result = await fetchRows(this.log, { ...range, dimensions: ['query'], filters });
    const matcher = brandMatcherFor(this.clientId); const matches = rowMatcher('queries', input, this.clientId); const wanted = input.brand === 'branded';
    return { rows: [{ key: '', ...aggregateRows(result.rows.filter(row => matcher.classify(row.key).branded === wanted && matches(row.key))) }], requests: result.requests, truncated: result.truncated };
  }

  /** One retrieval per calendar month, two at a time. */
  private async brandMonths(range: Range, totals: (period: Range) => Promise<{ rows: KeyedRow[] }>): Promise<MonthRow[]> {
    const periods: { month: string; first: string; last: string; daysInMonth: number }[] = [];
    for (let date = new Date(`${range.start.slice(0, 7)}-01T00:00:00Z`); iso(date) <= range.end; date.setUTCMonth(date.getUTCMonth() + 1)) {
      const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
      periods.push({ month: iso(date).slice(0, 7), first: iso(date) < range.start ? range.start : iso(date), last: iso(end) > range.end ? range.end : iso(end), daysInMonth: end.getUTCDate() });
    }
    const rows: MonthRow[] = [];
    for (let index = 0; index < periods.length; index += 2) {
      rows.push(...await Promise.all(periods.slice(index, index + 2).map(async ({ month, first, last, daysInMonth }) => {
        const days = dayCount({ start: first, end: last }); const [row] = (await totals({ start: first, end: last })).rows;
        return { month, weekStart: `${month}-01`, first, last, days, daysInMonth, complete: days === daysInMonth, clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position };
      })));
    }
    return rows;
  }

  /** Topics or sections side by side. Each has its own filter, so a page or search that matches two is counted in both. */
  private async topicComparison(range: Range, resolved: ResolvedComparison | null, input: ScopeInput & { topics: string[]; top_keywords: number }): Promise<ToolResult> {
    const source = 'gsc_topic_comparison' as const;
    const items = [...new Map(input.topics.map(item => resolveCategory(item, this.clientId)).map(item => [item.id, item])).values()];
    if (items.length < 2) throw new ToolInputError('Give at least two different topics.');
    const wanted: MatchOn = input.match_topics_on === 'keywords' && items.every(item => item.kind === 'topic') ? 'queries' : 'pages';
    const one = (names: string[]): ScopeInput => ({ ...input, topics: names, match_topics_on: wanted === 'queries' ? 'keywords' : 'pages' });
    const byBrand = input.brand !== 'all';
    const total = async (scoped: ScopeInput, period: Range): Promise<Metrics> => {
      const filters = scopeFilters(scoped, wanted, this.clientId);
      const [row] = (byBrand ? await this.brandTotals(period, filters, scoped) : await fetchRows(this.log, { ...period, dimensions: [], filters })).rows;
      return row ? { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position } : aggregateRows([]);
    };
    const span = !byBrand && range.start.slice(0, 7) !== range.end.slice(0, 7);
    const parts: { name: string; label: string; metrics: Metrics; previous: Metrics | null; months: MonthRow[]; keywords: KeyedRow[] }[] = [];
    for (const item of items) {
      const scoped = one([item.name]); const filters = scopeFilters(scoped, wanted, this.clientId);
      const [metrics, previous, trend, keywords] = await Promise.all([
        total(scoped, range), resolved ? total(scoped, resolved.range) : Promise.resolve(null),
        span ? fetchRows(this.log, { ...range, dimensions: ['date'], filters }) : Promise.resolve(null),
        input.top_keywords ? fetchRows(this.log, { ...range, dimensions: ['query'], filters }) : Promise.resolve(null),
      ]);
      const matcher = brandMatcherFor(this.clientId); const matches = rowMatcher('queries', scoped, this.clientId);
      const listed = (keywords?.rows ?? []).filter(row => matches(row.key) && (!byBrand || matcher.classify(row.key).branded === (input.brand === 'branded'))).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, input.top_keywords);
      parts.push({ name: item.name, label: subjectNoun('performance', { topics: item.kind === 'topic' ? [item.name] : [], sections: item.kind === 'section' ? [item.name] : [], matchOn: wanted }, this.clientId), metrics, previous, months: trend ? monthlyRows(trend.rows.map(row => ({ ...row, date: row.key })), range) : [], keywords: listed });
    }
    // Shared pages or searches of a pair, counted by Google with both filters at once.
    const shared = items.length === 2 && !byBrand && wanted === 'pages'
      ? (await fetchRows(this.log, { ...range, dimensions: [], filters: [...scopeFilters(one([items[0].name]), wanted, this.clientId), ...categoryFilters([items[1].name], wanted, false, this.clientId)] })).rows[0] ?? null : null;
    parts.forEach((part, index) => {
      const entity: Entity = { dimension: 'topic', value: part.name, label: part.label }; const cite = `t${index + 1}`;
      this.registerMetrics(cite, part.metrics, range, entity, source);
      if (part.previous && resolved) { this.registerMetrics(`${cite}:comparison`, part.previous, resolved.range, entity, source); this.registerChanges(cite, part.metrics, part.previous, range, entity, source, resolved); }
      part.keywords.forEach((row, rank) => this.registerMetrics(`${cite}-q${rank + 1}`, row, range, { dimension: 'query', value: row.key, label: `query "${row.key}"` }, source));
      for (const month of part.months) this.registerMetrics(`${cite}:month:${month.month}`, month, { start: month.first, end: month.last }, { dimension: 'month', value: month.month, label: `${part.label}, ${periodLabel(month, 'month')}` }, source);
    });
    if (shared) { const entity: Entity = { dimension: 'topic_overlap', value: 'both', label: `pages that match both ${items[0].name} and ${items[1].name}` }; this.registerMetrics('overlap', shared, range, entity, source); }
    this.evidence.markListed('topic', parts.map((_, index) => `t${index + 1}`));
    const summary: Record<string, unknown> = {
      tool: source, period: { ...range, label: describePeriod(range) }, citation_guide: CITATION_GUIDE,
      data_scope: `Each topic is totalled ${byBrand ? 'from its observed keyword rows, because brand is classified by code' : 'by Google with its own filter'}. ${wanted === 'pages' ? 'Pages' : 'Searches'} that match two topics are counted in both, so never add topics together.`,
      rules: explainCategories(items.map(item => item.name), wanted, input.include_related, this.clientId),
      topics: { columns: ['cite', 'topic', 'clicks', 'impressions', 'ctr_pct', 'avg_position'], rows: parts.map((part, index) => [`t${index + 1}`, part.label, ...summaryCells(part.metrics)]) },
      rankings_within_list: listRankings(parts.map((part, index) => ({ cite: `t${index + 1}`, row: part.metrics }))),
      ...(shared ? { overlap: { cite: 'overlap', note: 'Pages that match both topics; included in both totals.', values: summaryCells(shared) } } : {}),
      ...(resolved ? { comparison: { note: 'Previous values: {{clicks:t1:comparison}}; changes: {{clicks_change_pct:t1}}.', rows: parts.map((part, index) => [`t${index + 1}:comparison`, part.label, ...summaryCells(part.previous!)]) } } : {}),
      ...(span ? { monthly: { columns: ['cite', 'month', 'clicks', 'impressions', 'ctr_pct', 'avg_position'], rows: parts.flatMap((part, index) => part.months.map(month => [`t${index + 1}:month:${month.month}`, `${part.name}, ${periodLabel(month, 'month')}${month.complete ? '' : ' (partial)'}`, ...summaryCells(month)])) } } : {}),
      ...(input.top_keywords ? { top_keywords: { columns: ['cite', 'topic', 'query', 'clicks', 'impressions', 'ctr_pct', 'avg_position'], rows: parts.flatMap((part, index) => part.keywords.map((row, rank) => [`t${index + 1}-q${rank + 1}`, part.name, row.key, ...summaryCells(row)])) } } : {}),
    };
    const compareColumns: DatasetColumn[] = resolved ? [{ key: 'prev_clicks', label: 'Prev clicks', type: 'integer' }, { key: 'click_change', label: 'Click change', type: 'integer' }, { key: 'prev_position', label: 'Prev position', type: 'position' }] : [];
    const note = `${byBrand ? 'Added up from observed keywords; anonymized searches are not included.' : 'Totals from Search Console for each topic.'}${shared && shared.impressions ? ` Pages that match both topics (${Math.round(shared.clicks).toLocaleString('en-US')} clicks) are counted in both.` : ' A page or search that matches two topics is counted in both.'}`;
    const result = saveDataset({ owner: this.owner, kind: 'topic_comparison', role: 'result', title: `${joinNames(items.map(item => item.name))} compared`, range, columns: [{ key: 'topic', label: 'Topic', type: 'text', width: 'label' }, ...METRIC_COLUMNS, ...compareColumns], rows: parts.map(part => ({ topic: part.label, ...metricCells(part.metrics), ...(part.previous ? { prev_clicks: part.previous.clicks, click_change: part.metrics.clicks - part.previous.clicks, prev_position: part.previous.impressions ? part.previous.position : null } : {}) })), coverage: { rows: parts.length, gscRequests: this.log.requests, truncated: false, note } });
    const datasets = [result];
    if (span) datasets.push(saveDataset({ owner: this.owner, kind: 'topic_months', title: 'Monthly performance by topic', range, columns: [{ key: 'topic', label: 'Topic', type: 'text', width: 'label' }, { key: 'month', label: 'Month', type: 'text', width: 'label' }, ...METRIC_COLUMNS], rows: parts.flatMap(part => part.months.map(month => ({ topic: part.label, month: `${periodLabel(month, 'month')}${month.complete ? '' : ' (partial)'}`, ...metricCells(month) }))), coverage: { rows: parts.reduce((sum, part) => sum + part.months.length, 0), gscRequests: 0, truncated: false, note: 'Calendar months, added up from daily Search Console data.' } }));
    if (input.top_keywords) datasets.push(saveDataset({ owner: this.owner, kind: 'topic_keywords', title: `Top ${input.top_keywords} keywords by topic`, range, columns: [{ key: 'topic', label: 'Topic', type: 'text', width: 'label' }, { key: 'query', label: 'Keyword', type: 'text', width: 'wide' }, ...METRIC_COLUMNS], rows: parts.flatMap(part => part.keywords.map(row => ({ topic: part.name, query: row.key, ...metricCells(row) }))), coverage: { rows: parts.reduce((sum, part) => sum + part.keywords.length, 0), gscRequests: 0, truncated: false, note: 'Most clicks first within each topic.' } }));
    return { tool: source, range, comparison: resolved, summary, datasets, deckData: { kind: 'topic_comparison', on: wanted, brand: input.brand ?? 'all', rows: parts.map(({ name, label, metrics, previous }) => ({ name, label, metrics, previous })), overlap: shared, hasTrend: span, resultDatasetId: result.id }, recordsSentToClaude: parts.length + parts.reduce((sum, part) => sum + part.months.length + part.keywords.length, 0), truncated: false };
  }

  /** Keyword and page pairs. Pairs overlap (one search can show several pages), so they are never added up. */
  private async keywordPages(range: Range, input: RowToolInput): Promise<ToolResult> {
    const source = 'gsc_keyword_page_performance' as const;
    const wanted: FetchParams = { ...range, dimensions: ['query', 'page'], filters: scopeFilters(input, 'queries', this.clientId) }; const current = await fetchRows(this.log, wanted);
    const matcher = brandMatcherFor(this.clientId); const query = rowMatcher('queries', input, this.clientId); const url = rowMatcher('pages', input, this.clientId);
    const filters = rowFiltersOf(input, input.brand ?? 'all', this.clientId);
    const split = (row: KeyedRow) => { const at = row.key.indexOf('\u241f'); return at < 0 ? [row.key, ''] : [row.key.slice(0, at), row.key.slice(at + 1)]; };
    const all = current.rows;
    const matching = all.filter(row => { const [text, page] = split(row); return query(text) && url(page) && passesFilters({ text, clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position, branded: filters.brand ? matcher.classify(text).branded : undefined }, filters); });
    const cells = (row: KeyedRow) => { const [text, page] = split(row); return { query: text, page, ...metricCells(row) }; };
    const direction = input.sort_direction ?? (input.sort_by === 'position' ? 'asc' : 'desc');
    // One search can come with several pages, so ties are settled by the search alone, as in the table.
    const topRows = firstRows(matching, input.limit, orderBy<KeyedRow>(input.sort_by, input.sort_direction, { ...readRow(input.sort_by, new Map(), false), text: row => split(row)[0] })); const top = topRows.map(cells); const listed = top.slice(0, CLAUDE_LIST_MAX);
    const byKey = new Map(topRows.map(row => [row.key, row]));
    const rowOf = (row: { query: string; page: string }) => byKey.get(`${row.query}\u241f${row.page}`)!;
    listed.forEach((row, index) => this.registerMetrics(`kp${index + 1}`, rowOf(row), range, { dimension: 'query_page', value: `${row.query} ${row.page}`, label: `query "${row.query}" on ${pathOf(row.page)}` }, source));
    this.evidence.markListed('query_page', listed.map((_, index) => `kp${index + 1}`));
    const truncated = current.truncated;
    const summary: Record<string, unknown> = {
      tool: source, period: { ...range, label: describePeriod(range) }, citation_guide: CITATION_GUIDE, data_scope: 'Keyword and page pairs. One search can show several pages, so never add pairs together or present them as totals.',
      top_pairs: { sorted_by: input.sort_by, showing: `${listed.length} of ${matching.length}`, columns: ['cite', 'query', 'page', 'clicks', 'impressions', 'ctr_pct', 'avg_position'], rows: listed.map((row, index) => [`kp${index + 1}`, row.query, pathOf(row.page), ...summaryCells(rowOf(row))]) },
      rankings_within_list: listRankings(listed.map((row, index) => ({ cite: `kp${index + 1}`, row: rowOf(row) }))), coverage: { truncated, note: coverageNote(truncated, all.length, 'keyword and page pairs') },
    };
    const columns: DatasetColumn[] = [{ key: 'query', label: 'Keyword', type: 'text', width: 'wide' }, { key: 'page', label: 'Page', type: 'text', width: 'wide' }, ...METRIC_COLUMNS];
    const result = saveDataset({ owner: this.owner, kind: 'keyword_pages_result', role: 'result', title: `${top.length < matching.length ? `Top ${top.length} ` : ''}${subjectNoun('keywords', scopeSubject(input, 'queries', this.clientId), this.clientId)} with their pages`.replace(/^./, c => c.toUpperCase()), range, columns: [{ key: 'rank', label: '#', type: 'integer', width: 'rank' }, ...columns], rows: top.map((row, index) => ({ rank: index + 1, ...row })) as Record<string, DatasetCell>[], coverage: { rows: top.length, gscRequests: current.requests, truncated, note: `${top.length.toLocaleString('en-US')} of ${matching.length.toLocaleString('en-US')} keyword and page pairs, ${direction === 'asc' ? 'lowest' : 'highest'} ${METRIC_LABEL[input.sort_by] ?? input.sort_by} first. One search can show several pages, so pairs do not add up to a total.` } });
    const full = saveCompleteList({ owner: this.owner, kind: 'keyword_pages', role: 'full', title: 'All retrieved keyword and page pairs', range, columns: [...columns, { key: 'pair', label: 'Pair', type: 'text', exportOnly: true }], coverage: { rows: all.length, gscRequests: current.requests, truncated, note: coverageNote(truncated, all.length, 'keyword and page pairs') } },
      { list: 'pairs', current: wanted, previous: null, sortBy: input.sort_by, clientId: this.clientId }, all, new Map(), { key: `pairs|${current.id}`, rowKey: 'pair' });
    return { tool: source, range, comparison: null, summary, datasets: [result, full], deckData: { kind: 'keyword_pages', observed: all.length, matching: matching.length, top: top.map(row => ({ ...resultRow(row.query, row), page: pathOf(row.page) })), sortBy: input.sort_by, direction, resultDatasetId: result.id, fullDatasetId: full.id }, recordsSentToClaude: listed.length, truncated };
  }

  private async keywordRankings(range: Range, resolved: ResolvedComparison | null, input: RowToolInput & { brand: BrandFilter; include_distribution: boolean }): Promise<ToolResult> {
    const source = 'gsc_keyword_rankings' as const;
    const gscFilters = scopeFilters(input, 'queries', this.clientId); const noun = input.pages?.length ? listedPages(input.pages.length, true) : subjectNoun('keywords', scopeSubject(input, 'queries', this.clientId), this.clientId);
    const wanted: FetchParams = { ...range, dimensions: ['query'], filters: gscFilters }; const earlier: FetchParams | null = resolved ? { ...resolved.range, dimensions: ['query'], filters: gscFilters } : null;
    const filters = rowFiltersOf(input, input.brand, this.clientId); const inScope = rowMatcher('queries', input, this.clientId);
    // "Top 10 by clicks" of everything: the leaders are read, the rest is counted.
    const leaders = !earlier && input.sort_by === 'clicks' && input.sort_direction !== 'asc' && inScope.all && keepsEveryRow(filters) ? await fetchLeaders(this.log, wanted, input.limit) : null;
    const [current, previous] = leaders ? [leaders, null] : await Promise.all([fetchRows(this.log, wanted), earlier ? fetchRows(this.log, earlier) : Promise.resolve(null)]);
    const previousMap = new Map((previous?.rows ?? []).map(row => [row.key, row])); const observedRows = leaders?.counts.rows ?? current.rows.length;
    const truncated = current.truncated || Boolean(previous?.truncated);

    // 1. classify the retrieved queries with the client's brand rules (code, not the model); all of them when brand is asked about
    const matcher = brandMatcherFor(this.clientId); const byBrand = input.brand !== 'all';
    const brands = new Map<string, BrandClassification>();
    const brandOf = (query: string) => { let known = brands.get(query); if (!known) brands.set(query, known = matcher.classify(query)); return known; };
    // A keyword that no longer appears has lost all its clicks, so it belongs in a list of click changes.
    const gone = input.sort_by === 'click_change' && previous ? lostRows(current.rows, previous.rows) : []; const absent = new Set(gone);
    const everything = gone.length ? [...current.rows, ...gone] : current.rows;
    const counts = { configured: 0, inferred: 0 };
    if (byBrand) for (const row of everything) { const { basis } = brandOf(row.key); if (basis !== 'none') counts[basis] += 1; }
    // 2. filter the complete dataset, 3. sort by the requested metric, 4. select the top N
    // Changes: only keywords that moved the way asked for, and for rankings only those with enough impressions to mean something.
    const seen = (minimum: number) => (row: KeyedRow) => row.impressions >= minimum && (previousMap.get(row.key)?.impressions ?? 0) >= minimum;
    const moverMinimum = input.topics?.length || input.sections?.length ? (current.rows.filter(seen(MOVER_MIN_IMPRESSIONS)).length >= 20 ? MOVER_MIN_IMPRESSIONS : 10) : MOVER_MIN_IMPRESSIONS;
    const changed = (row: KeyedRow) => { if (input.sort_by === 'click_change') { const change = row.clicks - (previousMap.get(row.key)?.clicks ?? 0); return input.sort_direction === 'asc' ? change < 0 : change > 0; } return input.sort_by !== 'position_change' || (seen(moverMinimum)(row) && previousMap.get(row.key)!.position !== row.position); };
    const passing = everything.filter(row => inScope(row.key) && changed(row) && passesFilters({ text: row.key, clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position, branded: byBrand ? brandOf(row.key).branded : undefined }, filters));
    const criteria = input.high_impressions_low_ctr ? lowCtrCriteria(passing, statedLowCtr(input)) : null;
    const matching = criteria ? passing.filter(row => (isHighImpressionLowCtr(row, criteria) && !SEARCH_OPERATOR.test(row.key))) : passing;
    const toRow = (row: KeyedRow) => { const brand = brandOf(row.key); return { query: row.key, ...metricCells(row), brand: brandLabel(brand.basis), brand_term: brand.term, ...(previous ? compareCells(row, previousMap.get(row.key)) : {}) }; };
    const order = orderBy(input.sort_by, input.sort_direction, readRow(input.sort_by, previousMap, true));
    const direction = input.sort_direction ?? (input.sort_by === 'position' ? 'asc' : 'desc');
    const topRows = firstRows(matching, input.limit, order); const top = topRows.map(toRow);
    // The retrieved row of a keyword that is shown; a keyword that no longer appears has none.
    const shownRows = new Map(topRows.map(row => [row.key, row]));
    const retrieved = (query: string) => { const row = shownRows.get(query) ?? matching.find(item => item.key === query); return row && !absent.has(row) ? row : undefined; };
    const rowFor = (query: string) => retrieved(query) ?? { key: query, clicks: 0, impressions: 0, ctr: 0, position: 0 };
    const rankOf = (query: string) => { const at = topRows.findIndex(row => row.key === query); if (at >= 0) return at + 1; const row = matching.find(item => item.key === query); return row ? placeOf(matching, row, order) : 0; };
    const claudeTop = top.slice(0, CLAUDE_LIST_MAX);

    const observed: Entity = { dimension: 'query_set', value: noun, label: noun === 'keywords' && !gscFilters.length ? 'observed queries' : `observed ${noun}` };
    const matchingEntity: Entity = { dimension: 'query_set', value: 'matching', label: `keywords matching the request (${describeFilters(filters).join('; ') || 'no filters'})` };
    const matched = leaders ? observedRows : matching.length;
    const dist = distribution(leaders?.counts ?? countPositions(matching.map(row => row.position)));
    this.register('keywords_observed:total', 'keywords_observed', observedRows, 'count', range, observed, source);
    this.register('keywords_matching:total', 'keywords_matching', matched, 'count', range, matchingEntity, source);
    if (criteria) this.registerCriteria(criteria, range, matchingEntity, source);
    this.register('keywords_position_1:total', 'keywords_position_1', dist.exact_position_1, 'count', range, matchingEntity, source);
    for (const [bucket, count] of Object.entries(dist.exclusive_buckets)) this.register(`keywords_in_positions:${bucket}`, 'keywords_in_positions', count, 'count', range, { ...matchingEntity, value: bucket, label: `matching keywords at positions ${bucket}` }, source);
    if (input.brand !== 'all') {
      this.register('keywords_branded_configured:total', 'keywords_branded_configured', counts.configured, 'count', range, { ...observed, label: 'retrieved queries matching configured brand terms' }, source);
      this.register('keywords_branded_inferred:total', 'keywords_branded_inferred', counts.inferred, 'count', range, { ...observed, label: 'retrieved queries matching the inferred brand pattern' }, source);
    }
    const cites = new Map<string, string>();
    const citeFor = (query: string) => {
      const existing = cites.get(query); if (existing) return existing;
      const id = `q${cites.size + 1}`; cites.set(query, id);
      const row = retrieved(query); const entity: Entity = { dimension: 'query', value: query, label: `query "${query}"` };
      const rank = rankOf(query);
      if (rank > 0) this.register(`${rankMetric(input.sort_by)}:${id}`, rankMetric(input.sort_by), rank, 'rank', range, { ...entity, label: `${entity.label}, rank by ${input.sort_by} among ${matched} matching keywords` }, source);
      if (row) { this.registerMetrics(id, row, range, entity, source); const prior = previousMap.get(query); if (prior && resolved) { this.registerMetrics(`${id}:comparison`, prior, resolved.range, entity, source); this.registerChanges(id, row, prior, range, entity, source, resolved); } }
      return id;
    };
    const columns = ['cite', 'query', 'clicks', 'impressions', 'ctr_pct', 'avg_position', ...(previous ? ['prev_position', 'position_change_plus_is_improved', 'click_change'] : [])];
    const listed = claudeTop.map(row => [citeFor(row.query), row.query, ...summaryCells(rowFor(row.query)), ...(previous ? [row.prev_position == null ? null : r2(row.prev_position), row.position_change == null ? null : r2(row.position_change), row.click_change ?? null] : [])]);
    this.evidence.markListed('query', claudeTop.map(row => cites.get(row.query)!));
    const filterText = describeFilters(filters);
    const rules = matcher.rules;
    // The most-searched matches of each kind, so the report details show what was classified by which rule.
    const brandExamples = (basis: 'configured' | 'inferred') => firstRows(everything.filter(row => brandOf(row.key).basis === basis), 5, (a, b) => b.impressions - a.impressions).map(row => row.key);
    const summary: Record<string, unknown> = {
      tool: source, period: { ...range, label: describePeriod(range) }, citation_guide: CITATION_GUIDE, data_scope: 'Observed query rows from GSC. Anonymized queries are excluded, so query rows do not add up to property totals; do not present sums of these rows as site totals.',
      request: { filters: filterText.length ? filterText : 'none', sorted_by: input.sort_by, direction: direction === 'asc' ? 'lowest first' : 'highest first', records_requested: input.limit, note: 'Filtering and sorting were applied by code to every retrieved keyword before the top records were selected. The user sees exactly these records in the result table.' },
      ...(criteria ? { selection_criteria: criteriaSummary(criteria, 'keywords') } : {}),
      observed_keywords: { cite: 'keywords_observed:total', value: observedRows },
      matching_keywords: { cite: 'keywords_matching:total', value: matched },
      ...(input.brand !== 'all' ? { brand_classification: { rule: 'Applied by code from the client brand rules (configured brand and product names, aliases and misspellings; plus an inferred pattern, reported separately). The configured list is not exhaustive. Never reclassify keywords yourself.', configured_matches: { cite: 'keywords_branded_configured:total', value: counts.configured }, inferred_matches: { cite: 'keywords_branded_inferred:total', value: counts.inferred } } } : {}),
      ...(input.include_distribution ? { ranking_distribution: { ...dist, scope: 'matching keywords', cites: 'keywords_in_positions:<bucket> and keywords_position_1:total' } } : {}),
      rank_cite: `{{${rankMetric(input.sort_by)}:<cite>}} renders the rank by ${input.sort_by}, e.g. "19th"; for other metrics use rankings_within_list. Never type an ordinal yourself.`,
      top_keywords: { sorted_by: input.sort_by, direction, showing: `${listed.length} of ${matched}`, columns, rows: listed },
      rankings_within_list: listRankings(claudeTop.map(row => ({ cite: cites.get(row.query)!, row: rowFor(row.query) }))),
      coverage: { truncated, note: coverageNote(truncated, observedRows, 'query rows') },
    };
    let moversSent = 0; let movement: KeywordDeckData['movement'] = null;
    if (previous && resolved) {
      const both = matching.filter(row => !absent.has(row) && previousMap.has(row.key));
      const eligible = both.filter(row => seen(moverMinimum)(row));
      const moves = eligible.map(row => ({ row, gain: previousMap.get(row.key)!.position - row.position }));
      const compact = (move: { row: KeyedRow }) => [citeFor(move.row.key), move.row.key, r2(move.row.position), r2(previousMap.get(move.row.key)!.position)];
      const up = moves.filter(move => move.gain > 0).sort((a, b) => b.gain - a.gain); const down = moves.filter(move => move.gain < 0).sort((a, b) => a.gain - b.gain);
      if (input.sort_by === 'position_change') { const shown = (list: typeof moves) => list.slice(0, input.limit).map(move => resultRow(move.row.key, toRow(move.row))); movement = { up: shown(up), down: shown(down), improved: up.length, declined: down.length, minImpressions: moverMinimum }; }
      const improved = up.slice(0, 10).map(compact);
      const declined = down.slice(0, 10).map(compact);
      moversSent = improved.length + declined.length;
      summary.comparison = {
        observed_keywords_previous: previous.rows.length,
        movement: { matched_keywords: both.length, improved: both.filter(row => previousMap.get(row.key)!.position > row.position).length, declined: both.filter(row => previousMap.get(row.key)!.position < row.position).length, unchanged: both.filter(row => previousMap.get(row.key)!.position === row.position).length },
        mover_columns: ['cite', 'query', 'position', 'prev_position'], biggest_position_gains: improved, biggest_position_declines: declined, movers_rule: `matching queries with at least ${moverMinimum} impressions in both periods`,
      };
    }
    const gscRequests = current.requests + (previous?.requests ?? 0);
    const metricWord = METRIC_LABEL[input.sort_by] ?? input.sort_by;
    const brandWord = input.brand === 'non_branded' ? 'non-branded ' : input.brand === 'branded' ? 'branded ' : '';
    const resultTitle = criteria ? `${top.length < matched ? `Top ${top.length} ` : ''}${brandWord}${noun} with high impressions and low CTR`.replace(/^./, c => c.toUpperCase()) : `${top.length < matched ? `Top ${top.length} ` : ''}${brandWord}${noun} by ${direction === 'asc' && input.sort_by !== 'position' ? 'lowest ' : ''}${metricWord}`.replace(/^./, c => c.toUpperCase());
    const leftOut = Boolean(criteria && passing.some(row => isHighImpressionLowCtr(row, criteria) && SEARCH_OPERATOR.test(row.key)));
    const resultNote = `${criteria ? `${describeLowCtrCriteria(criteria, 'keywords')} ${leftOut ? 'Automated searches using operators such as “-word” are left out. ' : ''}` : ''}${top.length.toLocaleString('en-US')} of ${matched.toLocaleString('en-US')} ${noun === 'keywords' ? 'matching keywords' : noun}${matched !== observedRows ? ` (from ${observedRows.toLocaleString('en-US')} available)` : ''}, ${direction === 'asc' ? 'lowest' : 'highest'} ${metricWord} first.${input.sort_by === 'position_change' ? ` Only keywords with at least ${moverMinimum} impressions in both periods.` : ''}`;
    const resultDataset = saveDataset({ owner: this.owner, kind: 'keywords_result', role: 'result', title: resultTitle, range, columns: [{ key: 'rank', label: '#', type: 'integer', width: 'rank' }, { key: 'query', label: 'Keyword', type: 'text', width: 'wide' }, ...METRIC_COLUMNS, ...(previous ? COMPARE_COLUMNS : [])], rows: top.map((row, index) => ({ rank: index + 1, ...row })) as Record<string, DatasetCell>[], coverage: { rows: top.length, gscRequests, truncated, note: resultNote } });
    const fullDataset = saveCompleteList({ owner: this.owner, kind: 'keywords', role: 'full', title: 'All retrieved keywords', range, columns: [{ key: 'query', label: 'Keyword', type: 'text', width: 'wide' }, ...METRIC_COLUMNS, { key: 'brand', label: 'Brand classification', type: 'text', width: 'label' }, { key: 'brand_term', label: 'Matched brand term', type: 'text', exportOnly: true }, ...(previous ? COMPARE_COLUMNS : [])], coverage: { rows: observedRows + gone.length, gscRequests, truncated, note: coverageNote(truncated, observedRows + gone.length, 'query rows') } },
      { list: 'keywords', current: wanted, previous: earlier, sortBy: input.sort_by, ...(input.sort_direction ? { direction: input.sort_direction } : {}), clientId: this.clientId }, everything, previousMap,
      { key: `keywords|${current.id}|${previous?.id ?? ''}|${createHash('sha256').update(JSON.stringify(rules)).digest('base64url')}`, rowKey: 'query' }, observedRows + gone.length);
    return {
      tool: source, range, comparison: resolved, summary, datasets: [resultDataset, fullDataset],
      deckData: {
        kind: 'keyword_rankings', observed: observedRows, matching: matched, buckets: Object.entries(dist.exclusive_buckets).map(([bucket, count]) => ({ bucket, count })), exactPositionOne: dist.exact_position_1, distributionIncluded: input.include_distribution,
        top: top.map(row => resultRow(row.query, row)), sortBy: input.sort_by, direction, filters: filterText, criteria: criteria ? describeLowCtrCriteria(criteria, 'keywords') : null,
        brand: input.brand !== 'all' ? { filter: input.brand, ...counts, configuredExamples: brandExamples('configured'), inferredExamples: brandExamples('inferred'), inferredRule: rules.inferredPatterns.map(item => item.label).join('; '), version: rules.version } : null,
        resultDatasetId: resultDataset.id, fullDatasetId: fullDataset.id, movement,
      },
      recordsSentToClaude: listed.length + moversSent, truncated,
    };
  }

  private async pagePerformance(range: Range, resolved: ResolvedComparison | null, input: RowToolInput): Promise<ToolResult> {
    const source = 'gsc_page_performance' as const;
    if (input.brand && input.brand !== 'all') throw new ToolInputError('Brand is a property of keywords, not pages. Use gsc_keyword_page_performance for branded or non-branded searches by page.');
    const gscFilters = scopeFilters(input, 'pages', this.clientId); const noun = subjectNoun('pages', scopeSubject(input, 'pages', this.clientId), this.clientId); const inScope = rowMatcher('pages', input, this.clientId);
    const [current, previous] = await Promise.all([fetchRows(this.log, { ...range, dimensions: ['page'], filters: gscFilters }), resolved ? fetchRows(this.log, { ...resolved.range, dimensions: ['page'], filters: gscFilters }) : Promise.resolve(null)]);
    const previousMap = new Map((previous?.rows ?? []).map(row => [row.key, row]));
    const currentMap = new Map(current.rows.map(row => [row.key, row]));
    const truncated = current.truncated || Boolean(previous?.truncated);
    const empty = (key: string): KeyedRow => ({ key, clicks: 0, impressions: 0, ctr: 0, position: 0 });
    const filters = rowFiltersOf(input, 'all', this.clientId, 'pages');
    const keys = new Set([...current.rows.map(row => row.key), ...(previous?.rows ?? []).map(row => row.key)]);
    const allRows = [...keys].filter(key => currentMap.has(key) || previous).map(key => {
      const row = currentMap.get(key) ?? empty(key);
      const prior = previousMap.get(key);
      return { page: key, ...metricCells(row), ...(previous ? { prev_clicks: prior?.clicks ?? 0, click_change: row.clicks - (prior?.clicks ?? 0), click_change_pct: prior?.clicks ? ((row.clicks - prior.clicks) / prior.clicks) * 100 : null } : {}) };
    });
    const changed = (change: number) => input.sort_by !== 'click_change' || (input.sort_direction === 'asc' ? change < 0 : change > 0);
    const passing = allRows.filter(row => { if (!inScope(row.page) || !changed(Number(row.click_change ?? 0))) return false; const metrics = currentMap.get(row.page) ?? empty(row.page); return passesFilters({ text: row.page, clicks: metrics.clicks, impressions: metrics.impressions, ctr: metrics.ctr, position: metrics.position }, filters); });
    const criteria = input.high_impressions_low_ctr ? lowCtrCriteria(passing.map(row => currentMap.get(row.page) ?? empty(row.page)), statedLowCtr(input)) : null;
    const rows = criteria ? passing.filter(row => isHighImpressionLowCtr(currentMap.get(row.page) ?? empty(row.page), criteria)) : passing;
    const sorted = sortRows(rows, input.sort_by, input.sort_direction);
    const direction = input.sort_direction ?? (input.sort_by === 'position' ? 'asc' : 'desc');
    const top = sorted.slice(0, input.limit);
    const claudeTop = top.slice(0, CLAUDE_LIST_MAX);
    const cites = new Map<string, string>();
    const citeFor = (page: string) => {
      const existing = cites.get(page); if (existing) return existing;
      const id = `p${cites.size + 1}`; cites.set(page, id);
      const row = currentMap.get(page) ?? empty(page); const entity: Entity = { dimension: 'page', value: page, label: `page ${pathOf(page)}` };
      const rank = sorted.findIndex(item => item.page === page) + 1;
      if (rank > 0) this.register(`${rankMetric(input.sort_by)}:${id}`, rankMetric(input.sort_by), rank, 'rank', range, { ...entity, label: `${entity.label}, rank by ${input.sort_by} among ${sorted.length} pages` }, source);
      this.registerMetrics(id, row, range, entity, source);
      const prior = previousMap.get(page);
      if (resolved && previous) {
        this.registerMetrics(`${id}:comparison`, prior ?? empty(page), resolved.range, entity, source);
        // Pages in only one period still have an absolute click change (the other period counts as 0).
        this.registerChanges(id, row, prior ?? empty(page), range, entity, source, resolved);
      }
      return id;
    };
    const columns = ['cite', 'page', 'clicks', 'impressions', 'ctr_pct', 'avg_position', ...(previous ? ['prev_clicks', 'click_change', 'click_change_pct'] : [])];
    const listed = claudeTop.map(row => [citeFor(row.page), pathOf(row.page), ...summaryCells(currentMap.get(row.page) ?? empty(row.page)), ...(previous ? [row.prev_clicks ?? null, row.click_change ?? null, rounded1(row.click_change_pct)] : [])]);
    this.evidence.markListed('page', claudeTop.map(row => cites.get(row.page)!));
    this.register('pages_observed:total', 'pages_observed', current.rows.length, 'count', range, { dimension: 'page_set', value: input.path_contains ?? 'all', label: 'observed pages' }, source);
    this.register('pages_matching:total', 'pages_matching', rows.length, 'count', range, { dimension: 'page_set', value: 'matching', label: 'pages matching the request' }, source);
    if (criteria) this.registerCriteria(criteria, range, { dimension: 'page_set', value: 'matching', label: 'pages matching the request' }, source);
    const filterText = describeFilters(filters);
    const summary: Record<string, unknown> = {
      tool: source, period: { ...range, label: describePeriod(range) }, citation_guide: CITATION_GUIDE, data_scope: 'Observed landing-page rows from GSC (page-level aggregation). Page rows do not add up to property totals.',
      request: { filters: filterText.length ? filterText : 'none', sorted_by: input.sort_by, direction: direction === 'asc' ? 'lowest first' : 'highest first', records_requested: input.limit },
      ...(criteria ? { selection_criteria: criteriaSummary(criteria, 'pages') } : {}),
      filter: input.path_contains ? { path_contains: input.path_contains } : null, observed_pages: { cite: 'pages_observed:total', value: current.rows.length }, matching_pages: { cite: 'pages_matching:total', value: rows.length },
      rank_cite: `{{${rankMetric(input.sort_by)}:<cite>}} renders the rank by ${input.sort_by}, e.g. "19th"; for other metrics use rankings_within_list. Never type an ordinal yourself.`,
      top_pages: { sorted_by: input.sort_by, direction, showing: `${listed.length} of ${rows.length}`, columns, rows: listed },
      rankings_within_list: listRankings(claudeTop.map(row => ({ cite: cites.get(row.page)!, row: currentMap.get(row.page) ?? empty(row.page) }))),
      coverage: { truncated, note: coverageNote(truncated, current.rows.length, 'page rows') },
    };
    let moversSent = 0;
    let gainers: PageDeckData['gainers'] = []; let losers: PageDeckData['losers'] = [];
    let gainingPages = 0; let losingPages = 0;
    if (previous && resolved) {
      // Counted over all matching pages, whichever direction the list shows.
      const changes = allRows.filter(row => inScope(row.page)).map(row => ({ page: row.page, first: Number(row.prev_clicks ?? 0), last: row.clicks, change: Number(row.click_change ?? 0), changePct: (row.click_change_pct ?? null) as number | null }));
      const gaining = changes.filter(row => row.change > 0).sort((a, b) => b.change - a.change);
      const losing = changes.filter(row => row.change < 0).sort((a, b) => a.change - b.change);
      gainingPages = gaining.length; losingPages = losing.length;
      const moverLimit = Math.min(Math.max(Math.min(input.limit, 50), 10), 50);
      const shown = Math.min(Math.max(input.limit, 1), 1000);
      gainers = gaining.slice(0, shown).map(row => ({ ...row, page: pathOf(row.page) })); losers = losing.slice(0, shown).map(row => ({ ...row, page: pathOf(row.page) }));
      const compact = (row: typeof changes[number]) => [citeFor(row.page), pathOf(row.page), row.first, row.last, row.change, rounded1(row.changePct)];
      moversSent = Math.min(gaining.length, moverLimit) + Math.min(losing.length, moverLimit);
      summary.comparison = { pages_gaining_clicks: gaining.length, pages_losing_clicks: losing.length, columns: ['cite', 'page', 'prev_clicks', 'clicks', 'click_change', 'click_change_pct'], top_gainers: gaining.slice(0, moverLimit).map(compact), top_losers: losing.slice(0, moverLimit).map(compact), ranking_rule: 'Gainers and losers are ranked by absolute click change (current minus previous); pages present in only one period count with 0 clicks in the other.', cite_note: 'Previous-period values: {{clicks:<cite>:comparison}}; absolute click change: {{clicks_change:<cite>}}; percentage change: {{clicks_change_pct:<cite>}} (none when the previous value is 0).' };
    }
    const gscRequests = current.requests + (previous?.requests ?? 0);
    const compareColumns: DatasetColumn[] = previous ? [{ key: 'prev_clicks', label: 'Prev clicks', type: 'integer' }, { key: 'click_change', label: 'Click change', type: 'integer' }, { key: 'click_change_pct', label: 'Click change %', type: 'percent' }] : [];
    const metricWord = METRIC_LABEL[input.sort_by] ?? input.sort_by;
    const resultTitle = criteria ? `${top.length < rows.length ? `Top ${top.length} ` : ''}${noun} with high impressions and low CTR`.replace(/^./, c => c.toUpperCase()) : input.sort_by === 'click_change' ? `${top.length < rows.length ? `Top ${top.length} ` : ''}${noun} ${direction === 'asc' ? 'losing' : 'gaining'} clicks`.replace(/^./, c => c.toUpperCase()) : `${top.length < rows.length ? `Top ${top.length} ` : ''}${noun} by ${direction === 'asc' && input.sort_by !== 'position' ? 'lowest ' : ''}${metricWord}`.replace(/^./, c => c.toUpperCase());
    const resultDataset = saveDataset({ owner: this.owner, kind: 'pages_result', role: 'result', title: resultTitle, range, columns: [{ key: 'rank', label: '#', type: 'integer', width: 'rank' }, { key: 'page', label: 'Page', type: 'text', width: 'wide' }, ...METRIC_COLUMNS, ...compareColumns], rows: top.map((row, index) => ({ rank: index + 1, ...row })) as Record<string, DatasetCell>[], coverage: { rows: top.length, gscRequests, truncated, note: `${criteria ? `${describeLowCtrCriteria(criteria, 'pages')} ` : ''}${top.length.toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')} ${noun === 'pages' ? 'matching pages' : noun}, ${direction === 'asc' ? 'lowest' : 'highest'} ${metricWord} first.` } });
    const fullDataset = saveDataset({ shared: { key: `pages|${current.id}|${previous?.id ?? ''}`, rowKey: 'page' }, owner: this.owner, kind: 'pages', role: 'full', title: input.path_contains ? `All pages containing “${input.path_contains}”` : 'All retrieved pages', range, columns: [{ key: 'page', label: 'Page', type: 'text', width: 'wide' }, ...METRIC_COLUMNS, ...compareColumns], rows: sortRows(allRows, input.sort_by, input.sort_direction) as Record<string, DatasetCell>[], coverage: { rows: allRows.length, gscRequests, truncated, note: coverageNote(truncated, current.rows.length, 'page rows') } });
    const deckData: PageDeckData = { kind: 'page_performance', matching: rows.length, observed: current.rows.length, top: top.map(row => resultRow(pathOf(row.page), row)), sortBy: input.sort_by, direction, filters: filterText, criteria: criteria ? describeLowCtrCriteria(criteria, 'pages') : null, comparison: Boolean(previous && resolved), gainingPages, losingPages, gainers, losers, resultDatasetId: resultDataset.id, fullDatasetId: fullDataset.id };
    return { tool: source, range, comparison: resolved, summary, datasets: [resultDataset, fullDataset], deckData, recordsSentToClaude: listed.length + moversSent, truncated };
  }

  /** Stored Semrush snapshot (zero API units): third-party estimates, never combined with GSC values. */
  private async semrushSnapshot(input: { report: SemrushReport; limit: number; snapshot: 'period' | 'latest'; compare?: string; query_contains?: string[]; topics?: string[]; position_min?: number; position_max?: number; sort_by?: 'position' }): Promise<ToolResult> {
    const source = 'semrush_snapshot' as const;
    // Only the snapshot of the requested month (or the latest one when asked for); another period is never substituted.
    const gap = await semrushPeriodGap(this.defaultRange, input.snapshot);
    if (gap) throw new ToolInputError(gap);
    const context = input.snapshot === 'latest' ? await loadSemrushAiContext('current') : await loadSemrushAiContext('historical', this.defaultRange.end.slice(0, 7));
    if (!context) throw new ToolInputError('No Semrush data is available for this client.');
    const snapshot = context.snapshot;
    const evidencePeriod: Range = snapshot.reportingPeriod ? { start: `${snapshot.reportingPeriod}-01`, end: new Date(Date.UTC(Number(snapshot.reportingPeriod.slice(0, 4)), Number(snapshot.reportingPeriod.slice(5, 7)), 0)).toISOString().slice(0, 10) } : { start: snapshot.retrievedAt.slice(0, 10), end: snapshot.retrievedAt.slice(0, 10) };
    // Keywords the question is limited to, read from the available rows.
    const about = input.topics?.length ? categoryMatcher('queries', { topics: input.topics, matchOn: 'queries' } as IntentFilters, this.clientId) : null; const literal = (input.query_contains ?? []).map(item => item.toLowerCase());
    const keep = about || literal.length ? (keyword: string) => (!about || about(keyword)) && (!literal.length || literal.some(item => keyword.toLowerCase().includes(item))) : undefined;
    if (input.report !== 'overview' && input.report !== 'keywords') {
      const ctx = { owner: this.owner, scopeId: (base: string) => this.scopeId(base), register: (cite, metric, value, unit, period, entity, comparison, complete) => this.register(cite, metric, value, unit, period, entity, source, comparison, complete) } as ProviderToolContext;
      const { scope: _scope, ...listed } = semrushList(ctx, input.report, input.limit, { datasets: context.datasets, retrievedAt: snapshot.retrievedAt, range: evidencePeriod, latest: !snapshot.reportingPeriod, keep, label: snapshot.reportingPeriod ? monthLabel(snapshot.reportingPeriod) : `latest data (${formatRange({ start: snapshot.retrievedAt.slice(0, 10), end: snapshot.retrievedAt.slice(0, 10) })})` });
      return { tool: source, ...listed };
    }
    const number = (value: unknown) => { const parsed = typeof value === 'number' ? value : Number(String(value ?? '').replace(/,/g, '')); return Number.isFinite(parsed) ? parsed : null; };
    const entity: Entity = { dimension: 'semrush', value: 'domain', label: `Semrush estimate for ${loadClientConfig(this.clientId).domain || 'the domain'}` };
    const earlier = input.compare ? (await loadSemrushAiContext('historical', input.compare))?.aggregate : undefined; const old = (...keys: string[]) => (earlier ? { previous: number(keys.map(key => earlier[key]).find(item => item !== undefined)) } : {});
    const aggregate: { label: string; key: string; value: number | null; previous?: number | null; band?: true }[] = [
      { label: 'Organic keywords (Semrush estimate)', key: 'semrush_organic_keywords', value: number(context.aggregate.organic_keywords), ...old('organic_keywords') },
      { label: 'Estimated organic traffic (Semrush)', key: 'semrush_estimated_traffic', value: number(context.aggregate.organic_traffic), ...old('organic_traffic') },
      { label: 'Estimated traffic cost, USD (Semrush)', key: 'semrush_traffic_cost', value: number(context.aggregate.organic_cost ?? context.aggregate.organic_traffic_cost), ...old('organic_cost', 'organic_traffic_cost') },
      { label: 'Semrush rank', key: 'semrush_rank', value: number(context.aggregate.rank), ...old('rank') },
    ].filter(item => item.value !== null);
    // Exclusive groups for the whole website, the same as in the Semrush keyword report. Never counted from the listed keywords.
    const groups = semrushGroups(context.aggregate); const oldGroups = semrushGroups(earlier); const bands = groups.flatMap(({ label, value }) => (value === null ? [] : [{ band: label, keywords: value }]));
    if (input.report === 'overview') for (const [index, group] of groups.entries()) if (group.value !== null) aggregate.push({ label: `${group.label} (Semrush estimate)`, key: `semrush_p${group.id.replace('semrush-positions-', '').replace('-', '_')}`, value: group.value, band: true, ...(earlier ? { previous: oldGroups[index].value } : {}) });
    for (const item of aggregate) this.register(`${item.key}:snapshot`, item.key, item.value, 'count', evidencePeriod, entity, source);
    const place = (row: Record<string, unknown>) => number(row.position); const fits = context.keywords.filter(row => (!keep || keep(String(row.keyword))) && withinPositions(place(row), input.position_min, input.position_max));
    if (input.report === 'keywords' && context.keywords.length && !fits.length) throw new ToolInputError(`None of the ${context.keywords.length} available Semrush keywords match this request.`);
    if (input.sort_by === 'position') fits.sort((a, b) => (place(a) ?? Infinity) - (place(b) ?? Infinity));
    const latest = !snapshot.reportingPeriod; const checked = (row: Record<string, unknown>) => { const day = semrushDay(row); return latest && Number.isFinite(day) ? dayText(day) : null; };
    const listed = (row: Record<string, unknown>) => ({ keyword: String(row.keyword), position: number(row.position), searchVolume: number(row.search_volume), traffic: number(row.traffic), url: String(row.url ?? ''), checked: checked(row) }); const every = fits.map(listed); const keywords = every.slice(0, input.limit); const reported = semrushDay(context.aggregate);
    keywords.forEach((row, index) => {
      const keywordEntity: Entity = { dimension: 'semrush_keyword', value: row.keyword, label: `Semrush keyword "${row.keyword}"` };
      if (row.position !== null) this.register(`semrush_position:k${index + 1}`, 'semrush_position', row.position, 'count', evidencePeriod, keywordEntity, source);
      if (row.searchVolume !== null) this.register(`semrush_search_volume:k${index + 1}`, 'semrush_search_volume', row.searchVolume, 'count', evidencePeriod, keywordEntity, source);
    });
    const summary: Record<string, unknown> = {
      tool: source, source: 'Semrush (third-party estimates)',
      estimates_for: { reporting_period: snapshot.reportingPeriod ?? 'latest data', updated: snapshot.retrievedAt.slice(0, 10) },
      citation_guide: 'Cite Semrush values as {{semrush_organic_keywords:snapshot}}, {{semrush_estimated_traffic:snapshot}}, {{semrush_traffic_cost:snapshot}}, {{semrush_rank:snapshot}}, {{semrush_position:k1}}, {{semrush_search_volume:k1}}. Call them estimates. Never add or subtract them from Search Console clicks or impressions; present the two sources side by side.',
      metrics: aggregate.map(item => ({ name: item.label, cite: `${item.key}:snapshot`, value: item.value })),
      ...(input.report === 'overview' ? { ranking_distribution: { note: 'Semrush position bands; they cover part of the keywords, so do not comment on their total.', bands } } : {}),
      keyword_sample: { note: `${keywords.length} available keywords, not all keywords of the website. Do not describe them as the top keywords.`, columns: ['cite', 'keyword', 'position', 'search_volume', 'estimated_traffic'], rows: keywords.map((row, index) => [`k${index + 1}`, row.keyword, row.position, row.searchVolume, row.traffic]) },
    };
    const store = (rows: typeof every, role: 'result' | 'supporting' | 'full', title: string) => saveDataset({ owner: this.owner, kind: 'semrush_keywords', role, title, range: evidencePeriod, columns: [{ key: 'keyword', label: 'Keyword', type: 'text', width: 'wide' }, { key: 'position', label: 'Semrush position', type: 'number' }, { key: 'search_volume', label: 'Search volume', type: 'integer' }, { key: 'traffic', label: 'Est. traffic', type: 'number' }, ...(rows.some(row => row.checked) ? [{ key: 'checked', label: 'Last checked', type: 'text' as const }] : []), { key: 'url', label: 'Ranking URL', type: 'text', exportOnly: true }], rows: rows.map(row => ({ keyword: row.keyword, position: row.position, search_volume: row.searchVolume, traffic: row.traffic, ...(rows.some(item => item.checked) ? { checked: row.checked } : {}), url: row.url })), coverage: { rows: rows.length, gscRequests: 0, truncated: true, note: `Showing ${rows.length < every.length ? `${rows.length} of ${every.length}` : rows.length} available keywords${snapshot.reportingPeriod ? ` for ${monthLabel(snapshot.reportingPeriod)}` : ''}. Semrush estimates.${latest ? ` ${semrushDates(fits, snapshot.retrievedAt, true)}` : ''}` } });
    const dataset = store(keywords, input.report === 'keywords' ? 'result' : 'supporting', 'Semrush keywords (estimates)'); const complete = input.report === 'keywords' && every.length > keywords.length ? [store(every, 'full', 'All available Semrush keywords (estimates)')] : [];
    return {
      tool: source, range: evidencePeriod, comparison: null, summary, datasets: [dataset, ...complete],
      deckData: { kind: 'semrush_snapshot', ...(Number.isFinite(reported) ? { reportedAt: new Date(reported).toISOString() } : {}), ...(earlier ? { comparedWith: monthLabel(input.compare!) } : {}), period: snapshot.reportingPeriod, snapshotType: snapshot.snapshotType, retrievedAt: snapshot.retrievedAt, coverage: snapshot.coverage, notes: snapshot.notes ?? [], aggregate: aggregate.map(item => ({ label: item.label, value: item.value, ...(item.band ? { band: true as const } : {}), ...(earlier ? { previous: item.previous ?? null } : {}), cite: `${item.key}:snapshot` })), keywords },
      recordsSentToClaude: keywords.length + aggregate.length, truncated: snapshot.coverage !== 'complete',
    };
  }

  private async breakdown(range: Range, resolved: ResolvedComparison | null, input: ScopeInput & { dimension: 'device' | 'country' | 'searchAppearance'; limit: number; countries?: string[] }): Promise<ToolResult> {
    const source = 'gsc_breakdown' as const;
    if (input.brand && input.brand !== 'all') throw new ToolInputError(`Branded and non-branded searches cannot be split by ${input.dimension}: Search Console has no brand filter. Leave the brand filter out, or ask for keywords in one ${input.dimension === 'searchAppearance' ? 'device or country' : input.dimension}.`);
    const filters = scopeFilters(input, 'pages', this.clientId); const part = scopeOf(input, source, this.clientId);
    const [current, previous] = await Promise.all([fetchRows(this.log, { ...range, dimensions: [input.dimension], filters }), resolved ? fetchRows(this.log, { ...resolved.range, dimensions: [input.dimension], filters }) : Promise.resolve(null)]);
    const previousMap = new Map((previous?.rows ?? []).map(row => [row.key, row]));
    const sum = aggregateRows(current.rows);
    const truncated = current.truncated || Boolean(previous?.truncated);
    const display = (key: string) => (input.dimension === 'country' ? countryLabel(key) : titleCase(key));
    const rows = current.rows.map(row => {
      const prior = previousMap.get(row.key);
      return { value: display(row.key), code: row.key, ...metricCells(row), click_share_pct: sum.clicks ? (row.clicks / sum.clicks) * 100 : 0, impression_share_pct: sum.impressions ? (row.impressions / sum.impressions) * 100 : 0, ...(previous ? { prev_clicks: prior?.clicks ?? 0, click_change_pct: prior?.clicks ? ((row.clicks - prior.clicks) / prior.clicks) * 100 : null } : {}) };
    }).filter(row => !input.countries || input.dimension !== 'country' || input.countries.includes(row.code.toLowerCase())).sort((a, b) => b.clicks - a.clicks);
    const kept = new Set(rows.map(row => row.code));
    for (const row of current.rows.filter(item => kept.has(item.key))) {
      const scope = `${input.dimension}:${row.key}`; const entity: Entity = { dimension: input.dimension, value: row.key, label: `${input.dimension} ${display(row.key)}` };
      this.registerMetrics(scope, row, range, entity, source);
      this.register(`clicks_rank:${scope}`, 'clicks_rank', rows.findIndex(item => item.code === row.key) + 1, 'rank', range, { ...entity, label: `${entity.label}, rank by clicks among ${rows.length} ${input.dimension} rows` }, source);
      this.register(`click_share:${scope}`, 'click_share', sum.clicks ? (row.clicks / sum.clicks) * 100 : null, 'share_percent', range, entity, source);
      this.register(`impression_share:${scope}`, 'impression_share', sum.impressions ? (row.impressions / sum.impressions) * 100 : null, 'share_percent', range, entity, source);
      const prior = previousMap.get(row.key);
      if (prior && resolved) { this.registerMetrics(`${scope}:comparison`, prior, resolved.range, entity, source); this.registerChanges(scope, row, prior, range, entity, source, resolved); }
    }
    this.evidence.markListed(input.dimension, rows.slice(0, input.limit).map(row => `${input.dimension}:${row.code}`));
    const columns = ['cite', 'value', 'clicks', 'impressions', 'ctr_pct', 'avg_position', 'click_share_pct', 'impression_share_pct', ...(previous ? ['prev_clicks', 'click_change_pct'] : [])];
    const top = rows.slice(0, input.limit).map(row => [`${input.dimension}:${row.code}`, row.value, ...summaryCells(current.rows.find(item => item.key === row.code)!), r2(row.click_share_pct), r2(row.impression_share_pct), ...(previous ? [row.prev_clicks ?? null, rounded1(row.click_change_pct)] : [])]);
    const summary: Record<string, unknown> = {
      tool: source, period: { ...range, label: describePeriod(range) }, citation_guide: `${CITATION_GUIDE} Shares: {{click_share:<cite>}}, {{impression_share:<cite>}}. Rank by clicks: {{clicks_rank:<cite>}} (renders e.g. "19th"); for other metrics use rankings_within_list. Never type an ordinal yourself.`, dimension: input.dimension,
      data_scope: `GSC rows grouped by ${input.dimension}. ${input.countries?.length ? 'Shares are of ALL countries, not of the countries listed here.' : `Shares are relative to the sum of the returned ${input.dimension} rows.`}`,
      rows_returned: rows.length, breakdown: { showing: `${top.length} of ${rows.length}`, columns, rows: top },
      rankings_within_list: listRankings(rows.slice(0, input.limit).map(row => ({ cite: `${input.dimension}:${row.code}`, row: current.rows.find(item => item.key === row.code)! }))),
      coverage: { truncated, note: coverageNote(truncated, rows.length, `${input.dimension} rows`) },
    };
    const label = input.dimension === 'searchAppearance' ? 'Search appearance' : input.dimension[0].toUpperCase() + input.dimension.slice(1);
    const breakdownColumns: DatasetColumn[] = [{ key: 'value', label, type: 'text', width: 'label' }, ...METRIC_COLUMNS, { key: 'code', label: 'Search Console code', type: 'text', exportOnly: true }, { key: 'click_share_pct', label: 'Click share', type: 'percent' }, { key: 'impression_share_pct', label: 'Impr. share', type: 'percent' }, ...(previous ? [{ key: 'prev_clicks', label: 'Prev clicks', type: 'integer' as const }, { key: 'click_change_pct', label: 'Click change %', type: 'percent' as const }] : [])];
    const gscRequests = current.requests + (previous?.requests ?? 0);
    const plural = input.dimension === 'country' ? 'countries' : input.dimension === 'device' ? 'devices' : 'search appearance types';
    const limited = rows.length > input.limit;
    // Result = exactly the requested rows (top N by clicks); the full breakdown stays available separately.
    const resultDataset = saveDataset({ owner: this.owner, kind: `breakdown_${input.dimension}_result`, role: 'result', title: `${limited ? `Top ${input.limit} ${plural} by clicks` : `Clicks by ${label.toLowerCase()}`}${part ? ` (${part.label})` : ''}`, range, columns: [{ key: 'rank', label: '#', type: 'integer', width: 'rank' }, ...breakdownColumns], rows: rows.slice(0, input.limit).map((row, index) => ({ rank: index + 1, ...row })) as Record<string, DatasetCell>[], coverage: { rows: Math.min(rows.length, input.limit), gscRequests, truncated, note: limited ? `${input.limit} of ${rows.length} ${plural}, most clicks first. Shares are of all ${rows.length} ${plural}.` : coverageNote(truncated, rows.length, `${input.dimension} rows`) } });
    const datasets = [resultDataset, ...(limited ? [saveDataset({ owner: this.owner, kind: `breakdown_${input.dimension}`, role: 'full', title: `All ${plural}`, range, columns: breakdownColumns, rows: rows as Record<string, DatasetCell>[], coverage: { rows: rows.length, gscRequests, truncated, note: coverageNote(truncated, rows.length, `${input.dimension} rows`) } })] : [])];
    return { tool: source, range, comparison: resolved, summary, datasets, deckData: { kind: 'breakdown', dimension: input.dimension, limit: input.limit, rows: rows.map(row => ({ label: row.value, code: row.code, clicks: row.clicks, impressions: row.impressions, clickShare: row.click_share_pct, impressionShare: row.impression_share_pct })) }, recordsSentToClaude: top.length, truncated };
  }
}

const monthLabel = (value: string) => { const [year, month] = value.split('-').map(Number); return new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); };

/** The Semrush reports a question needs. */
export const semrushReportsOf = (intent: QueryIntent): SemrushReport[] => [intent.providers?.semrush ?? (intent.entity === 'keywords' && !intent.sources.selected.includes('gsc') ? 'keywords' : 'overview'), ...(intent.providers?.semrushAlso ? [intent.providers.semrushAlso] : [])];

export type SemrushChoice = { snapshot: 'period' | 'latest'; range?: Range; label?: string; note?: string } | { gap: string; /** Only the latest data has this list. */ latest: boolean };
/**
 * Which stored Semrush data answers a question. A month named in the question is never replaced by another one;
 * without a named period the latest data counts, or the month under discussion. `latestFirst`: nothing at all
 * points to a period.
 */
export async function chooseSemrush(range: Range, reports: readonly SemrushReport[], options: { snapshot: 'period' | 'latest'; named: boolean; latestFirst: boolean }): Promise<SemrushChoice> {
  const { months, current } = await semrushStock(); const has = (item: SemrushSnapshot | null | undefined) => Boolean(item) && reports.every(report => (report === 'overview' ? item!.data.length > 0 : report === 'keywords' ? item!.data.some(row => typeof row.keyword === 'string') : (item!.datasets ?? []).some(dataset => dataset.report === semrushDatasetOf(report) && dataset.rows.length > 0)));
  const lists = reports.filter((report): report is SemrushList => report !== 'overview' && report !== 'keywords'); const what = lists.length ? `Semrush ${lists.map(report => SEMRUSH_LIST_NAME[report]).join(' and ')}` : 'Semrush estimates'; const verb = lists.length === 1 && /data$/.test(what) ? 'is' : 'are';
  const latest = has(current); if (options.snapshot === 'latest' || (options.latestFirst && latest)) return latest ? { snapshot: 'latest' } : { gap: `${what} ${verb} not part of the available data.`, latest: false };
  const single = range.start.slice(0, 7) === range.end.slice(0, 7); const month = range.end.slice(0, 7); const own = single ? months.find(item => item.reportingPeriod === month) : undefined; if (has(own)) return { snapshot: 'period' };
  const period = single ? monthLabel(month) : formatRange(range);
  // The month is not over: the latest data was retrieved during it.
  if (latest && single && current!.retrievedAt.slice(0, 7) === month) return { snapshot: 'latest', note: `${what} for the whole of ${period} ${verb} not available yet, so ${verb === 'is' ? 'this is' : 'these are'} the latest, retrieved on ${dayText(Date.parse(current!.retrievedAt))}.` };
  if (!options.named) {
    if (latest) return { snapshot: 'latest', note: `${what} ${verb} not available for ${businessPeriod(range)}, so ${verb === 'is' ? 'this is the latest data' : 'these are the latest estimates'}.` };
    const other = months.filter(has); const kept = other.filter(item => item.reportingPeriod! >= range.start.slice(0, 7) && item.reportingPeriod! <= month).at(-1) ?? other.at(-1);
    if (kept) { const [year, number] = kept.reportingPeriod!.split('-').map(Number); const label = monthLabel(kept.reportingPeriod!); return { snapshot: 'period', range: { start: `${kept.reportingPeriod}-01`, end: iso(new Date(Date.UTC(year, number, 0))) }, label, note: `${what} ${verb} not available for ${businessPeriod(range)}, so ${verb === 'is' ? 'this is' : 'these are'} for ${label}, the latest month available.` }; }
  }
  const stored = months.filter(has).map(item => monthLabel(item.reportingPeriod!)); const available = [...stored, ...(latest ? ['the latest data'] : [])];
  return { gap: `${lists.length ? `${what} ${verb} not available for ${period}.` : single ? `No Semrush estimates are available for ${period}.` : `Semrush estimates cover single months, so none are available for ${period}.`}${available.length ? ` Available: ${available.join(', ')}.` : ''}`, latest };
}

/**
 * Why stored Semrush data cannot answer for this period, or null when it can. A monthly
 * snapshot answers only for its own month, so a different month is never shown in its place.
 */
export async function semrushPeriodGap(range: Range, snapshot: 'period' | 'latest'): Promise<string | null> {
  if (snapshot === 'latest') return null;
  const periods = await availableSnapshotPeriods();
  const stored = `Available: ${[...periods.map(monthLabel), 'the latest data'].join(', ')}.`;
  if (range.start.slice(0, 7) !== range.end.slice(0, 7)) return `Semrush estimates cover single months, so none are available for ${formatRange(range)}. ${stored}`;
  const wanted = range.end.slice(0, 7);
  return periods.includes(wanted) ? null : `No Semrush estimates are available for ${monthLabel(wanted)}. ${stored}`;
}

/**
 * The month whose Semrush estimates answer a question that names no period: the latest stored month of the
 * period under discussion, else the latest stored month. Null when no month is stored.
 */
export async function storedSemrushMonth(range: Range): Promise<{ range: Range; label: string } | null> {
  const periods = await availableSnapshotPeriods();
  const month = periods.filter(period => period >= range.start.slice(0, 7) && period <= range.end.slice(0, 7)).at(-1) ?? periods.at(-1);
  if (!month) return null;
  const [year, number] = month.split('-').map(Number);
  return { range: { start: `${month}-01`, end: iso(new Date(Date.UTC(year, number, 0))) }, label: monthLabel(month) };
}

const titleCase = (value: string) => value.toLowerCase().replace(/_/g, ' ').replace(/(^|\s)([a-z])/g, (_m, sep: string, c: string) => `${sep}${c.toUpperCase()}`);

export { DataSourceError, ToolInputError };

const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Monday-start weeks from daily rows; a week is complete only with all 7 days present. */
export function weeklyRows(rows: (Metrics & { date: string })[]): WeekRow[] {
  const weeks = new Map<string, (Metrics & { date: string })[]>();
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) { const day = new Date(`${row.date}T00:00:00Z`); day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7)); const key = iso(day); weeks.set(key, [...(weeks.get(key) ?? []), row]); }
  return [...weeks].map(([weekStart, items]) => ({ weekStart, first: items[0].date, last: items[items.length - 1].date, days: items.length, complete: items.length === 7, ...aggregateRows(items) }));
}

/** Calendar months from daily rows; a month is complete only when every day of the month is present. */
export function monthlyRows(rows: (Metrics & { date: string })[], range: Range): MonthRow[] {
  const months = new Map<string, (Metrics & { date: string })[]>();
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) { if (row.date < range.start || row.date > range.end) continue; const key = row.date.slice(0, 7); months.set(key, [...(months.get(key) ?? []), row]); }
  return [...months].map(([month, items]) => {
    const [year, number] = month.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, number, 0)).getUTCDate();
    return { month, weekStart: `${month}-01`, first: items[0].date, last: items[items.length - 1].date, days: items.length, daysInMonth, complete: items.length === daysInMonth, ...aggregateRows(items) };
  });
}

/** Every number in a summary sent to Claude, for narrative grounding checks. */
export function collectNumbers(value: unknown, into: number[] = []): number[] {
  if (typeof value === 'number' && Number.isFinite(value)) into.push(value);
  else if (Array.isArray(value)) value.forEach(item => collectNumbers(item, into));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => collectNumbers(item, into));
  return into;
}

// ---------------------------------------------------------------- row filters

type BrandFilter = 'all' | 'branded' | 'non_branded';
export type ScopeInput = { topics?: string[]; sections?: string[]; exclude_categories?: string[]; match_topics_on?: 'keywords' | 'pages'; include_related?: boolean; query_contains?: string | string[]; query_excludes?: string | string[]; path_contains?: string; path_excludes?: string; pages?: string[]; brand?: BrandFilter; device?: 'mobile' | 'desktop' | 'tablet'; country?: string };
type RowToolInput = ScopeInput & { sort_by: string; sort_direction?: 'asc' | 'desc'; limit: number; position_min?: number; position_max?: number; min_clicks?: number; max_clicks?: number; min_impressions?: number; max_impressions?: number; min_ctr?: number; max_ctr?: number; high_impressions_low_ctr?: boolean };
const METRIC_LABEL: Record<string, string> = { clicks: 'clicks', impressions: 'impressions', ctr: 'CTR', position: 'average position', click_change: 'click change', position_change: 'position change' };

const listOf = (value: string | string[] | undefined) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
const withLargeRequestSlotIf = <T>(large: boolean, run: () => Promise<T>) => (large ? withLargeRequestSlot(run) : run());

/** Topics named as sections (and the reverse) go where they belong. */
function namesOf(input: ScopeInput, clientId: string) {
  const all = [...(input.topics ?? []), ...(input.sections ?? [])].map(item => resolveCategory(item, clientId));
  return { topics: all.filter(item => item.kind === 'topic').map(item => item.name), sections: all.filter(item => item.kind === 'section').map(item => item.name) };
}
const matchOnOf = (input: ScopeInput, natural: MatchOn): MatchOn => (input.match_topics_on ? (input.match_topics_on === 'keywords' ? 'queries' : 'pages') : natural);
const scopeSubject = (input: ScopeInput, natural: MatchOn, clientId: string) => ({ ...namesOf(input, clientId), matchOn: matchOnOf(input, natural) });
const naturalFor = (tool: ToolName): MatchOn => (tool === 'gsc_keyword_rankings' || tool === 'gsc_keyword_page_performance' ? 'queries' : 'pages');

/** One rule per kind of match, so that several topics mean "any of them". */
function categoryFilters(names: string[], wanted: MatchOn, related: boolean, clientId: string, operator: 'includingRegex' | 'excludingRegex' = 'includingRegex'): GscFilter[] {
  const items = names.map(item => resolveCategory(item, clientId)); const filters: GscFilter[] = [];
  for (const on of ['queries', 'pages'] as const) {
    const group = items.filter(item => matchedOn(item, wanted) === on); if (!group.length) continue;
    const rule = categoryRule(group, on, related); const dimension = on === 'queries' ? 'query' as const : 'page' as const;
    filters.push({ dimension, operator, expression: rule.include });
    if (rule.exclude && operator === 'includingRegex') filters.push({ dimension, operator: 'excludingRegex', expression: rule.exclude });
  }
  return filters;
}

/** Exactly these pages. */
function pagesPattern(pages: string[]): string {
  const pattern = `^(?:${pages.map(page => `${page.startsWith('/') ? 'https?://[^/]+' : ''}${page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).join('|')})$`;
  if (pattern.length > 4096) throw new ToolInputError('pages: too many or too long addresses for one request; name fewer pages.');
  return pattern;
}

/** Everything Search Console can filter itself, so that totals are Google's own for exactly this selection. */
function scopeFilters(input: ScopeInput, natural: MatchOn, clientId: string): GscFilter[] {
  const { topics, sections } = namesOf(input, clientId); const wanted = matchOnOf(input, natural);
  return [
    ...categoryFilters(topics, wanted, input.include_related ?? false, clientId), ...categoryFilters(sections, 'pages', false, clientId),
    ...(input.exclude_categories ?? []).flatMap(item => categoryFilters([item], natural, false, clientId, 'excludingRegex')),
    ...listOf(input.query_contains).map(expression => ({ dimension: 'query' as const, operator: 'contains' as const, expression })),
    ...listOf(input.query_excludes).map(expression => ({ dimension: 'query' as const, operator: 'notContains' as const, expression })),
    ...(input.path_contains ? [{ dimension: 'page' as const, operator: 'contains' as const, expression: input.path_contains }] : []),
    ...(input.pages?.length ? [{ dimension: 'page' as const, operator: 'includingRegex' as const, expression: pagesPattern(input.pages) }] : []),
    ...(input.path_excludes ? [{ dimension: 'page' as const, operator: 'notContains' as const, expression: input.path_excludes }] : []),
    ...(input.device ? [{ dimension: 'device' as const, operator: 'equals' as const, expression: input.device.toUpperCase() }] : []),
    ...(input.country ? [{ dimension: 'country' as const, operator: 'equals' as const, expression: input.country.toLowerCase() }] : []),
  ];
}

/** The same rules for returned rows (see categoryMatcher). */
function rowMatcher(kind: MatchOn, input: ScopeInput, clientId: string) {
  const { topics, sections, matchOn } = scopeSubject(input, kind, clientId);
  return categoryMatcher(kind, { topics, sections, matchOn, related: input.include_related, excludeCategories: input.exclude_categories } as IntentFilters, clientId);
}

/** Label and rules of a filtered result, or null when it covers the whole property. */
export function scopeOf(input: ScopeInput, tool: ToolName, clientId = DEFAULT_CLIENT_ID): OutcomeScope | null {
  const natural = naturalFor(tool); const subject = scopeSubject(input, natural, clientId); const names = [...subject.topics, ...subject.sections]; const wanted = subject.matchOn;
  const contains = listOf(input.query_contains); const excludes = listOf(input.query_excludes); const left = (input.exclude_categories ?? []).map(item => resolveCategory(item, clientId).name);
  const byBrand = input.brand === 'branded' || input.brand === 'non_branded';
  const parts = [
    ...(tool === 'gsc_topic_comparison' ? [joinNames(names)] : names.length ? [subjectNoun(tool === 'gsc_keyword_rankings' || tool === 'gsc_keyword_page_performance' ? 'keywords' : tool === 'gsc_page_performance' ? 'pages' : 'performance', subject, clientId)] : []),
    ...(input.pages?.length ? [listedPages(input.pages.length, naturalFor(tool) === 'queries')] : []),
    ...(byBrand ? [`${input.brand === 'branded' ? 'branded' : 'non-branded'} keywords`] : []),
    ...(contains.length ? [`keywords containing ${joinNames(contains.map(item => `“${item}”`))}`] : []), ...(excludes.length ? [`keywords without ${joinNames(excludes.map(item => `“${item}”`))}`] : []),
    ...(input.path_contains ? [`pages with “${input.path_contains}” in the URL`] : []), ...(input.path_excludes ? [`pages without “${input.path_excludes}” in the URL`] : []), ...(left.length ? [`excluding ${joinNames(left)}`] : []),
    ...(input.device ? [`${input.device} searches`] : []), ...(input.country ? [`searches from ${countryName(input.country)}`] : []),
  ];
  if (!parts.length) return null;
  const onPages = names.some(item => matchedOn(resolveCategory(item, clientId), wanted) === 'pages') || Boolean(input.path_contains || input.path_excludes || input.pages?.length); const onQueries = byBrand || contains.length || excludes.length || names.some(item => matchedOn(resolveCategory(item, clientId), wanted) === 'queries');
  const totals = tool === 'gsc_search_performance' || tool === 'gsc_topic_comparison' || tool === 'gsc_breakdown';
  const note = byBrand && totals ? 'Added up from classified keywords, because Search Console has no brand filter. Searches Google anonymizes are not included, and daily and weekly trends are not available.'
    : [onPages && totals ? 'Counted per page: when one search shows two of these pages, each impression counts.' : '', onQueries && totals ? 'Searches that Google anonymizes cannot be matched to a keyword, so they are not included.' : ''].filter(Boolean).join(' ');
  return { label: parts.join(', '), matchOn: names.length ? wanted : null, names, rules: [...explainCategories(names, wanted, input.include_related, clientId), ...(input.pages?.length ? [`Pages: ${input.pages.join(', ')}`] : [])], note };
}

function rowFiltersOf(input: RowToolInput, brand: BrandFilter, clientId = DEFAULT_CLIENT_ID, natural: MatchOn = 'queries'): IntentFilters {
  return {
    ...scopeSubject(input, natural, clientId), related: input.include_related ?? false, excludeCategories: (input.exclude_categories ?? []).map(item => resolveCategory(item, clientId).name),
    brand: brand === 'all' ? null : brand, queryContains: natural === 'queries' ? listOf(input.query_contains) : [], queryExcludes: natural === 'queries' ? listOf(input.query_excludes) : [], pageContains: input.path_contains ?? null, ...(input.pages?.length ? { pages: input.pages } : {}),
    positionMin: input.position_min ?? null, positionMax: input.position_max ?? null,
    device: input.device ?? null, country: input.country ? { code: input.country.toLowerCase(), name: countryName(input.country) } : null,
    minClicks: input.min_clicks ?? null, maxClicks: input.max_clicks ?? null, minImpressions: input.min_impressions ?? null, maxImpressions: input.max_impressions ?? null, minCtr: input.min_ctr ?? null, maxCtr: input.max_ctr ?? null, highImpressionsLowCtr: input.high_impressions_low_ctr ?? false,
  };
}

/** Thresholds named in the question; CTR as a ratio. */
const statedLowCtr = (input: RowToolInput) => ({ minImpressions: input.min_impressions ?? null, maxCtr: input.max_ctr === undefined ? null : input.max_ctr / 100 });
const criteriaSummary = (criteria: LowCtrCriteria, noun: string) => ({ definition: describeLowCtrCriteria(criteria, noun), cites: 'impressions_threshold:criteria and ctr_threshold:criteria, e.g. {{impressions_threshold:criteria}}', note: 'Applied by code to every retrieved row, then ranked by impressions. The definition is shown under the table; mention it briefly.' });


function resultRow(label: string, row: Record<string, unknown>): ResultRow {
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  return {
    label, clicks: Number(row.clicks ?? 0), impressions: Number(row.impressions ?? 0), ctr: Number(row.ctr_pct ?? 0), position: num(row.avg_position),
    ...('click_change' in row ? { prevClicks: num(row.prev_clicks), clickChange: num(row.click_change) } : {}),
    ...('position_change' in row ? { prevPosition: num(row.prev_position), positionChange: num(row.position_change) } : {}),
    ...(typeof row.brand === 'string' ? { brand: row.brand } : {}),
  };
}

/**
 * Constrains Claude's tool input to the code-interpreted question: period, result count,
 * sort metric and direction, brand classification and filters are taken from the
 * interpretation whenever the question states them. Returns the adjusted input and a
 * plain-language list of the adjustments made.
 */
export function constrainToolInput(name: string, raw: unknown, intent: QueryIntent): { input: Record<string, unknown>; adjusted: string[] } {
  const input = { ...((raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>) };
  const adjusted: string[] = [];
  const set = (key: string, value: unknown, why: string) => { if (value === undefined || value === null) return; if (JSON.stringify(input[key]) !== JSON.stringify(value)) { if (input[key] !== undefined) adjusted.push(why); input[key] = value; } };
  if (PROVIDER_TOOLS.includes(name)) return { input: providerCallInput(name as ProviderToolName, input, intent, false), adjusted };
  if (name === 'semrush_snapshot') { set('snapshot', intent.sources.semrushSnapshot, 'Semrush snapshot set from the question'); return { input, adjusted }; }
  set('start', intent.period.range.start, 'reporting period set to the period in the question');
  set('end', intent.period.range.end, 'reporting period set to the period in the question');
  if (intent.comparison.kind === 'custom' && intent.comparison.custom) { set('comparison', 'custom', 'comparison set to the period named in the question'); set('comparison_start', intent.comparison.custom.start, 'comparison period set from the question'); set('comparison_end', intent.comparison.custom.end, 'comparison period set from the question'); }
  else if (intent.comparison.requested && intent.comparison.kind) set('comparison', intent.comparison.kind, 'comparison period set from the question');
  const f = intent.filters;
  // The subject of the question. A topic Claude names itself (to compare with another one) is kept.
  if (input.topics === undefined && input.sections === undefined) {
    const names = name === 'gsc_topic_comparison' ? intent.compareTopics : f.topics?.length ? f.topics : intent.compareTopics;
    if (names.length) { set('topics', names, 'topic set from the question'); if (f.matchOn && input.match_topics_on === undefined && (f.sections?.length || name !== 'gsc_page_performance')) set('match_topics_on', f.matchOn === 'queries' ? 'keywords' : 'pages', 'topic matching set from the question'); }
    if (f.sections?.length) set('sections', f.sections, 'section set from the question');
    if (f.related) set('include_related', true, 'related terms included');
  }
  if (f.excludeCategories?.length) set('exclude_categories', f.excludeCategories, 'category excluded as asked');
  if (f.device && !(name === 'gsc_breakdown' && input.dimension === 'device')) set('device', f.device, `${f.device} searches only`);
  if (f.country && !(name === 'gsc_breakdown' && input.dimension === 'country')) set('country', f.country.code, `searches from ${f.country.name} only`);
  const text = (values: string[]) => (values.length > 1 ? values : values[0]);
  if (f.queryContains.length) set('query_contains', text(f.queryContains), `keywords containing ${f.queryContains.map(item => `“${item}”`).join(', ')}`);
  if (f.queryExcludes.length) set('query_excludes', text(f.queryExcludes), `keywords excluding ${f.queryExcludes.map(item => `“${item}”`).join(', ')}`);
  if (f.pageContains) set('path_contains', f.pageContains, `pages containing “${f.pageContains}”`);
  if (f.pages?.length) set('pages', f.pages, 'pages set from the previous answer');
  if (f.brand && name !== 'gsc_page_performance') set('brand', f.brand, `${f.brand === 'non_branded' ? 'non-branded' : 'branded'} classification applied by code`);
  if (name !== 'gsc_keyword_rankings' && name !== 'gsc_page_performance' && name !== 'gsc_keyword_page_performance') {
    if (name === 'gsc_breakdown' && intent.limit) set('limit', Math.min(intent.limit, 100), `result count set to ${intent.limit}`);
    return { input, adjusted };
  }
  const entityMatches = name === 'gsc_keyword_page_performance' || (name === 'gsc_keyword_rankings' && intent.entity === 'keywords') || (name === 'gsc_page_performance' && intent.entity === 'pages');
  if (!entityMatches) return { input, adjusted };
  if (intent.limit) set('limit', Math.min(intent.limit, 1000), `result count set to ${intent.limit}`);
  if (intent.sort.explicit) {
    const sortBy = name === 'gsc_keyword_page_performance' && /change/.test(intent.sort.metric) ? 'clicks' : intent.sort.metric === 'position_change' && name === 'gsc_page_performance' ? 'position' : intent.sort.metric;
    set('sort_by', sortBy, `sorted by ${METRIC_LABEL[sortBy] ?? sortBy} as asked`);
    set('sort_direction', intent.sort.direction, 'sort direction set as asked');
  }
  if (name === 'gsc_keyword_rankings') {
    if (intent.wantsDistribution) set('include_distribution', true, 'ranking distribution included as asked');
    else if (input.include_distribution !== undefined && !intent.wantsDistribution && intent.answerKind === 'ranking') set('include_distribution', false, 'ranking distribution left out (not asked for)');
  }
  if (f.maxClicks !== null) set('max_clicks', f.maxClicks, 'click threshold set from the question');
  if (f.maxImpressions !== null) set('max_impressions', f.maxImpressions, 'impression threshold set from the question');
  if (f.positionMin !== null) set('position_min', f.positionMin, 'position range set from the question');
  if (f.positionMax !== null) set('position_max', f.positionMax, 'position range set from the question');
  if (f.minClicks !== null) set('min_clicks', f.minClicks, 'click threshold set from the question');
  if (f.minImpressions !== null) set('min_impressions', f.minImpressions, 'impression threshold set from the question');
  if (f.minCtr !== null) set('min_ctr', f.minCtr, 'CTR threshold set from the question');
  if (f.maxCtr !== null) set('max_ctr', f.maxCtr, 'CTR threshold set from the question');
  if (f.highImpressionsLowCtr) set('high_impressions_low_ctr', true, 'high-impression, low-CTR selection applied by code');
  return { input, adjusted };
}

/**
 * For questions code could not fully read: Claude's plan stands, and only what it left out is
 * filled in from the parts code did understand (period, number of records, brand).
 */
export function completeToolInput(name: string, raw: unknown, intent: QueryIntent): Record<string, unknown> {
  const given = { ...((raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>) };
  if (name === 'semrush_snapshot') return given;
  if (PROVIDER_TOOLS.includes(name)) return providerCallInput(name as ProviderToolName, given, intent, true);
  const { input } = constrainToolInput(name, {}, intent);
  // A subject chosen by Claude replaces the whole subject read by code.
  const subject = ['topics', 'sections', 'match_topics_on', 'include_related', 'query_contains', 'path_contains', 'pages'];
  if (subject.some(key => given[key] !== undefined)) for (const key of subject) delete input[key];
  if (given.start !== undefined || given.end !== undefined) { delete input.start; delete input.end; }
  if (given.comparison !== undefined) { delete input.comparison; delete input.comparison_start; delete input.comparison_end; }
  if (name === 'gsc_keyword_page_performance') { for (const key of ['comparison', 'comparison_start', 'comparison_end']) { delete input[key]; delete given[key]; } }
  if (given.sort_by !== undefined) { delete input.sort_by; delete input.sort_direction; }
  // Opportunities: the largest missed audience first.
  if (given.high_impressions_low_ctr && given.sort_by === undefined && input.sort_by === undefined) input.sort_by = 'impressions';
  return { ...input, ...given };
}

/** The tool call that retrieves the primary data for an interpreted question (run by code before Claude answers). */
export function primaryToolCalls(intent: QueryIntent): { name: ToolName; input: Record<string, unknown> }[] {
  const calls: { name: ToolName; input: Record<string, unknown> }[] = [];
  const chosen = intent.comparison.kind ? intent.comparison : defaultComparison(intent.period.range);
  const comparison = intent.comparison.requested ? (chosen.kind === 'custom' ? { comparison: 'custom', comparison_start: chosen.custom?.start, comparison_end: chosen.custom?.end } : { comparison: chosen.kind }) : {};
  if (intent.sources.selected.includes('gsc') && !intent.providers?.gscIncluded) {
    const base = { start: intent.period.range.start, end: intent.period.range.end };
    if (intent.compareTopics.length) calls.push({ name: 'gsc_topic_comparison', input: { ...base, ...comparison, topics: intent.compareTopics, ...(intent.filters.matchOn ? { match_topics_on: intent.filters.matchOn === 'queries' ? 'keywords' : 'pages' } : {}), ...(intent.entity === 'keywords' ? { top_keywords: Math.min(intent.limit ?? 5, 20) } : {}) } });
    else if (intent.keywordPages) calls.push({ name: 'gsc_keyword_page_performance', input: { ...base, sort_by: 'clicks', limit: intent.limit ?? 10 } });
    else if (intent.entity === 'keywords') calls.push({ name: 'gsc_keyword_rankings', input: { ...base, ...comparison, sort_by: intent.sort.explicit ? intent.sort.metric : 'clicks', limit: intent.limit ?? (intent.answerKind === 'report' ? 20 : 10) } });
    else if (intent.entity === 'pages') calls.push({ name: 'gsc_page_performance', input: { ...base, ...comparison, sort_by: intent.sort.explicit ? (intent.sort.metric === 'position_change' ? 'position' : intent.sort.metric) : 'clicks', limit: intent.limit ?? 10 } });
    else if (intent.entity === 'device' || intent.entity === 'country' || intent.entity === 'searchAppearance') calls.push({ name: 'gsc_breakdown', input: { ...base, ...comparison, dimension: intent.entity, limit: Math.min(intent.limit ?? (intent.entity === 'country' ? 20 : 15), 100), ...(intent.entity === 'country' && intent.filters.countries?.length ? { countries: intent.filters.countries.map(item => item.code.toLowerCase()) } : {}) } });
    else calls.push({ name: 'gsc_search_performance', input: { ...base, ...comparison } });
    if (intent.withTotals && intent.comparison.requested) calls.push({ name: 'gsc_search_performance', input: { ...base, ...comparison } });
    if (intent.withPages) calls.push({ name: 'gsc_page_performance', input: { ...base, ...comparison, sort_by: 'clicks', limit: 10 } });
    if (intent.answerKind === 'report' && intent.entity !== 'overview' && intent.entity !== 'trend') calls.push({ name: 'gsc_search_performance', input: { ...base } });
  }
  if (intent.sources.selected.includes('semrush')) for (const report of semrushReportsOf(intent)) {
    const { filters } = intent; const ofKeywords = !['overview', 'competitors', 'pages', 'subdomains', 'countries'].includes(report);
    calls.push({ name: 'semrush_snapshot', input: { report, limit: Math.min(intent.limit ?? 20, 100), ...(report === 'overview' && intent.sources.semrushCompare ? { compare: intent.sources.semrushCompare } : {}), ...(ofKeywords && filters.queryContains.length ? { query_contains: filters.queryContains } : {}), ...(ofKeywords && filters.topics?.length ? { topics: filters.topics } : {}), ...(report === 'keywords' && filters.positionMin !== null ? { position_min: filters.positionMin } : {}), ...(report === 'keywords' && filters.positionMax !== null ? { position_max: filters.positionMax } : {}), ...(report === 'keywords' && intent.sort.explicit && intent.sort.metric === 'position' ? { sort_by: 'position' } : {}) } });
  }
  for (const call of intent.providers?.calls ?? []) calls.push({ name: call.name, input: { ...call.input, ...comparison } });
  // The same constraints as Claude's own calls: brand, filters, sort direction, count and period from the question.
  return calls.map(call => ({ name: call.name, input: constrainToolInput(call.name, call.input, intent).input }));
}

/** Whether any of these names is not a configured category (it was matched literally). */
export const literalNames = (names: readonly string[], clientId = DEFAULT_CLIENT_ID) => names.filter(item => !findCategory(item, clientId));
