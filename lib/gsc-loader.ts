import { fetchJsonCached, ReportRequestError } from './client-response-cache';
import { assembleGscReport, collectPages, mergeGroups, type GscListName, type GscParts, type BrandClicks, type GscPlan, type GscRow, type KeywordTimeline, type PagedRows, type RankingInterval, type SectionClicks } from './gsc-report';
import { BrandMatcher } from './brand-matcher';
import { intervalRanges, rankingSummary, type TimelineGrain } from './gsc-timeline';

/**
 * Loads a Search Console report in parts, for the dashboard.
 *
 * A month of this property is more than 30 MB of rows. Hosting with a short processing limit per request
 * cannot prepare that in one answer, so each request passes on one list, or 25,000 rows of it, and the
 * report is put together here.
 */
export type GscReportRequest = { /** Clicks by section and by branded and non-branded searches, for the Organic Traffic report. */ traffic?: boolean; start: string; end: string; scope?: string; category?: string; fresh?: boolean; /** Counts of ranking keywords for each interval. */ timeline?: TimelineGrain; /** The lists the report uses; the others stay empty. */ lists: readonly GscListName[] };
type Supplied = { origin?: 'live' | 'cache'; fetchedAt?: string };

/** Only finalized days are requested, which do not change. Refresh asks Google again. */
const KEPT_MS = 30 * 60_000;
const RETRY_MS = 800;
const AT_ONCE = 5;
let active = 0; const waiting: (() => void)[] = [];
async function slot<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (active >= AT_ONCE) await new Promise<void>(resolve => waiting.push(resolve)); else active += 1;
  try { signal.throwIfAborted(); return await work(); } finally { const next = waiting.shift(); if (next) next(); else active -= 1; }
}

export async function loadGscReport(request: GscReportRequest, signal: AbortSignal) {
  const supplied: Supplied[] = [];
  const ask = async <T extends object>(part: string, period: { start: string; end: string }, more: Record<string, string> = {}) => {
    const params = new URLSearchParams({ start: period.start, end: period.end, part, ...more });
    if (request.scope) params.set('scope', request.scope); if (request.category) params.set('category', request.category);
    const known = `/api/gsc?${params}`; if (request.fresh && part !== 'plan') params.set('refresh', '1');
    const once = () => slot(signal, () => fetchJsonCached<T & Supplied>(`/api/gsc?${params}`, signal, 'Search Console request failed', { maxAgeMs: KEPT_MS, keepAs: known }));
    // One interrupted list would lose the whole report, so it is asked for once more. Refusals are final.
    const body = await once().catch(async (error: unknown) => {
      if (signal.aborted || (error instanceof ReportRequestError && error.status < 500)) throw error;
      await new Promise(resolve => setTimeout(resolve, RETRY_MS)); signal.throwIfAborted(); return once();
    });
    if (part !== 'plan') supplied.push(body);
    return body;
  };
  const period = { start: request.start, end: request.end };
  const plan = await ask<GscPlan>('plan', period);
  const list = async (part: GscListName): Promise<PagedRows> => mergeGroups(await Promise.all(Array.from({ length: plan.groups }, (_, group) =>
    collectPages(async page => (await ask<{ rows?: GscRow[] }>(part, period, { group: String(group), page: String(page) })).rows ?? [], plan.rowLimit, plan.maxPages))));
  const none: PagedRows = { rows: [], truncated: false, pages: 0 }; const optional = async (part: GscListName) => (request.lists.includes(part) ? list(part) : none);
  const queries = optional('query');
  const timeline = async (): Promise<KeywordTimeline | undefined> => {
    if (!request.timeline) return undefined;
    const { ranges, truncated } = intervalRanges(request.start, request.end, request.timeline);
    const intervals = await Promise.all(ranges.map(async (interval): Promise<RankingInterval> => {
      if (interval.start !== request.start || interval.end !== request.end) return ask<RankingInterval>('ranking', interval);
      const all = await queries; return { ...interval, ...rankingSummary(all.rows), coverage: { rows: all.rows.length, pages: all.pages, truncated: all.truncated } };
    }));
    return { grain: request.timeline, intervals, truncated };
  };
  const sections = async (): Promise<SectionClicks[] | undefined> => (request.traffic && plan.traffic ? Promise.all(plan.traffic.sections.map(async item => {
    const rows = (await ask<{ rows?: GscRow[] }>('date', period, { group: '0', page: '0', section: item.id })).rows ?? [];
    return { ...item, clicks: rows.reduce((sum, row) => sum + (row.clicks ?? 0), 0), trend: rows.map(row => ({ date: row.keys?.[0] ?? '', clicks: row.clicks ?? 0 })) };
  })) : undefined);
  // Searches arrive with the most clicked first, so the list can end where the clicks end. Cut off before that, it is no basis for a figure.
  const brand = async (): Promise<BrandClicks | undefined> => {
    if (!request.traffic || !plan.traffic) return undefined;
    const matcher = new BrandMatcher(plan.traffic.brand); const sum = { branded: 0, nonBranded: 0 }; const seen = new Set<string>();
    for (let index = 0; index < plan.maxPages; index += 1) {
      const rows = (await ask<{ rows?: GscRow[] }>('query', period, { group: '0', page: String(index) })).rows ?? [];
      for (const row of rows) { const query = row.keys?.[0] ?? ''; if (!row.clicks || seen.has(query)) continue; seen.add(query); sum[matcher.classify(query).branded ? 'branded' : 'nonBranded'] += row.clicks; }
      if (rows.length < plan.rowLimit || !rows.at(-1)!.clicks) return sum;
    }
    return undefined;
  };
  const extras = Promise.all([sections(), brand()]); extras.catch(() => undefined);
  const [totals, date, query, page, pairs, device, country, keywordTimeline] = await Promise.all([optional('totals'), optional('date'), queries, optional('page'), optional('query,page'), optional('device'), optional('country'), timeline()]);
  const parts: GscParts = { totals, date, query, page, 'query,page': pairs, device, country };
  const [sectionClicks, brandClicks] = await extras;
  // The oldest part decides how recent the report is.
  const fetchedAt = supplied.map(item => item.fetchedAt).filter((item): item is string => Boolean(item)).sort()[0] ?? new Date().toISOString();
  return { ...assembleGscReport({ parts, period, plan, keywordTimeline, fetchedAt }), sections: sectionClicks, brand: brandClicks, origin: supplied.every(item => item.origin === 'live') ? 'live' as const : 'cache' as const };
}
