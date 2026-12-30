import type { BrandRules } from './brand-matcher';
import { countPositions } from './ranking-metrics';
import { ruleMatcher, type CategoryRule } from './category-rule';
import type { GscCategoryRow, GscScopeInfo } from './gsc-scope';
import type { rankingSummary, TimelineGrain } from './gsc-timeline';

/**
 * How Search Console rows become a report. No server code belongs here: the server uses it for a whole
 * report, and the dashboard for one it loads in parts (lib/gsc-loader.ts), so both give the same figures.
 */
export type GscRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
export const GSC_LISTS = ['totals', 'date', 'query', 'page', 'query,page', 'device', 'country'] as const;
export type GscListName = (typeof GSC_LISTS)[number];
export type Dimension = Exclude<GscListName, 'totals'>;
export type PagedRows = { rows: GscRow[]; truncated: boolean; pages: number };
export type RankingInterval = { start: string; end: string } & ReturnType<typeof rankingSummary> & { coverage: { rows: number; pages: number; truncated: boolean } };
export type TopicRule = { id: string; name: string } & Pick<CategoryRule, 'include' | 'exclude'>;
/** What the dashboard has to know before it asks for the parts of a report. */
export type GscPlan = { scope?: GscScopeInfo; /** Categories of the scope, when they are part of the report. */ topicRules?: TopicRule[]; /** Groups of filters whose rows are put together. */ groups: number; rowLimit: number; maxPages: number; /** For the traffic report of the whole website. */ traffic?: { sections: { id: string; name: string }[]; brand: BrandRules } };
/** Clicks of one part of the website, by Google's own page filter. */
export type SectionClicks = { id: string; name: string; clicks: number; trend: { date: string; clicks: number }[] };
/** Clicks of the searches Google names. Rare searches are never named, so the two do not add up to all clicks. */
export type BrandClicks = { branded: number; nonBranded: number };

const PARTS_AT_ONCE = 3;
/** Most lists fit in the first part. The rest of a longer one is asked in small groups, and put together in order. */
export async function collectPages(part: (page: number) => Promise<GscRow[]>, limit: number, pageLimit: number): Promise<PagedRows> {
  const rows: GscRow[] = []; const seen = new Set<string>();
  for (let page = 0; page < pageLimit;) {
    const batches = await Promise.all(Array.from({ length: page === 0 ? 1 : Math.min(PARTS_AT_ONCE, pageLimit - page) }, (_, index) => part(page + index)));
    for (const batch of batches) {
      page += 1; for (const row of batch) { const key = (row.keys ?? []).join('\u241f'); if (!seen.has(key)) { seen.add(key); rows.push(row); } }
      if (batch.length < limit) return { rows, truncated: false, pages: page };
    }
  }
  return { rows, truncated: true, pages: pageLimit };
}

/** Rows of several groups as one list: clicks and impressions added, positions weighted by impressions. */
export function mergeRows(rows: readonly GscRow[]): GscRow[] {
  const merged = new Map<string, { keys?: string[]; clicks: number; impressions: number; weight: number; position: number }>();
  for (const row of rows) { const key = (row.keys ?? []).join('\u241f'); const impressions = row.impressions ?? 0; const item = merged.get(key) ?? { keys: row.keys, clicks: 0, impressions: 0, weight: 0, position: row.position ?? 0 }; item.clicks += row.clicks ?? 0; item.impressions += impressions; item.weight += (row.position ?? 0) * impressions; merged.set(key, item); }
  return [...merged.values()].map(item => ({ ...(item.keys ? { keys: item.keys } : {}), clicks: item.clicks, impressions: item.impressions, ctr: item.impressions ? item.clicks / item.impressions : 0, position: item.impressions ? item.weight / item.impressions : item.position })).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
}
export const mergeGroups = (parts: PagedRows[]): PagedRows => (parts.length === 1 ? parts[0] : { rows: mergeRows(parts.flatMap(part => part.rows)), truncated: parts.some(part => part.truncated), pages: parts.reduce((sum, part) => sum + part.pages, 0) });

/**
 * One line per topic. Clicks and impressions come from the page rows, which include the searches Google
 * does not name; keywords are the distinct searches it does name for those pages.
 */
export function topicRows(topics: readonly TopicRule[], pages: readonly GscRow[], queryPages: readonly GscRow[]): GscCategoryRow[] {
  const rules = topics.map(item => ({ item, matches: ruleMatcher(item) })); const known = new Map<string, number[]>();
  const topicsOf = (url: string) => { let found = known.get(url); if (!found) { found = rules.flatMap((rule, index) => (rule.matches(url) ? [index] : [])); if (!found.length) found = [rules.length]; known.set(url, found); } return found; };
  const totals = [...topics.map(item => ({ id: item.id, name: item.name })), { id: 'other', name: 'Other topics' }].map(item => ({ ...item, clicks: 0, impressions: 0, queries: new Map<string, { impressions: number; weight: number; position: number }>() }));
  for (const row of pages) for (const index of topicsOf(row.keys?.[0] ?? '')) { totals[index].clicks += row.clicks ?? 0; totals[index].impressions += row.impressions ?? 0; }
  for (const row of queryPages) for (const index of topicsOf(row.keys?.[1] ?? '')) { const query = row.keys?.[0] ?? ''; const seen = totals[index].queries.get(query) ?? { impressions: 0, weight: 0, position: row.position ?? 0 }; seen.impressions += row.impressions ?? 0; seen.weight += (row.position ?? 0) * (row.impressions ?? 0); totals[index].queries.set(query, seen); }
  return totals.filter(item => item.impressions || item.queries.size).map(({ queries, ...item }) => ({ ...item, keywords: queries.size, positions: countPositions([...queries.values()].map(value => (value.impressions ? value.weight / value.impressions : value.position))).groups })).sort((a, b) => Number(a.id === 'other') - Number(b.id === 'other') || b.clicks - a.clicks);
}

function normalize(row: GscRow, dimension: Dimension) {
  const keys = row.keys ?? [];
  return { date: dimension === 'date' ? keys[0] : undefined, query: dimension === 'query' || dimension === 'query,page' ? keys[0] : undefined, page: dimension === 'page' ? keys[0] : dimension === 'query,page' ? keys[1] : undefined, device: dimension === 'device' ? keys[0] : undefined, country: dimension === 'country' ? keys[0] : undefined, clicks: row.clicks ?? 0, impressions: row.impressions ?? 0, ctr: row.ctr ?? 0, position: row.position ?? 0 };
}
function aggregate(rows: GscRow[]) {
  const clicks = rows.reduce((n, r) => n + (r.clicks ?? 0), 0); const impressions = rows.reduce((n, r) => n + (r.impressions ?? 0), 0);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? rows.reduce((n, r) => n + (r.position ?? 0) * (r.impressions ?? 0), 0) / impressions : 0 };
}

export type GscParts = Record<GscListName, PagedRows>;
export type KeywordTimeline = { grain: TimelineGrain; intervals: RankingInterval[]; truncated: boolean };
export function assembleGscReport({ parts, period, plan, keywordTimeline, fetchedAt }: { parts: GscParts; period: { start: string; end: string }; plan: GscPlan; keywordTimeline?: KeywordTimeline; fetchedAt: string }) {
  const { totals, date: trend, query: queries, page: pages, 'query,page': queryPages, device: devices, country: countries } = parts;
  const covered = (part: PagedRows) => ({ rows: part.rows.length, pages: part.pages, truncated: part.truncated });
  const coverage = { totals: covered(totals), trend: covered(trend), queries: covered(queries), pages: covered(pages), queryPages: covered(queryPages), devices: covered(devices), countries: covered(countries) };
  const scope: GscScopeInfo | undefined = plan.scope ? { ...plan.scope, ...(plan.topicRules ? { categories: topicRows(plan.topicRules, pages.rows, queryPages.rows) } : {}) } : undefined;
  const list = (part: PagedRows, dimension: Dimension) => part.rows.map(row => normalize(row, dimension));
  return {
    source: 'gsc' as const, scope, availability: 'available' as const, period, fetchedAt, totals: aggregate(totals.rows),
    trend: [...trend.rows].sort((a, b) => String(a.keys?.[0]).localeCompare(String(b.keys?.[0]))).map(row => ({ date: row.keys?.[0], ...aggregate([row]) })),
    queries: list(queries, 'query'), pages: list(pages, 'page'), queryPages: list(queryPages, 'query,page'), devices: list(devices, 'device'), countries: list(countries, 'country'), keywordTimeline,
    coverage: { ...coverage, truncated: Object.values(coverage).some(item => item.truncated) || Boolean(keywordTimeline?.truncated), maxRowsPerQuery: plan.rowLimit, maxPages: plan.maxPages, requestPages: Object.values(coverage).reduce((sum, item) => sum + item.pages, 0) },
  };
}
