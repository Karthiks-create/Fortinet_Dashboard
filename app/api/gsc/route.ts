import { Readable } from 'node:stream';
import { createGunzip, createGzip } from 'node:zlib';
import { NextResponse } from 'next/server';
import { getGoogleAccessToken } from '@/lib/connectors/google-auth';
import { logDataQuality } from '@/lib/data-quality';
import { expectedErrorResponse } from '@/lib/api-errors';
import { boundedStore, envNumber, MB } from '@/lib/memory-budget';
import { streamNode } from '@/lib/stream-response';
import { withLargeRequestSlot } from '@/lib/request-gate';
import { requireAuth } from '@/lib/require-auth';
import { intervalRanges, rankingSummary, type TimelineGrain } from '@/lib/gsc-timeline';
import { categoryRows, gscScope, GscScopeError, mergeRows, type GscScopeInfo } from '@/lib/gsc-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type GscRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
type Dimension = 'query' | 'page' | 'date' | 'device' | 'country' | 'query,page';
type PagedRows = { rows: GscRow[]; truncated: boolean; pages: number };
// Reports are kept compressed (about a sixth of their size). Only finalized days are requested, which do not change, so they are kept for half an hour; Refresh asks Google again. Identical requests in progress share one retrieval.
const reports = () => boundedStore<Buffer>('dashboard', { maxBytes: () => envNumber('DASHBOARD_CACHE_MAX_MB', 64, 1, 1024) * MB, maxEntries: 200, ttlMs: () => 30 * 60_000 });
const inProgress = new Map<string, Promise<Buffer>>();

/** Use the already compressed cache body when the client accepts gzip; otherwise stream its JSON form. */
async function reportResponse(body: Buffer, origin: 'live' | 'cache', request: Request) {
  const acceptsGzip = /(?:^|,)\s*gzip(?:\s*;[^,]*)?(?:,|$)/i.test(request.headers.get('accept-encoding') ?? '');
  if (acceptsGzip) return new NextResponse(body as unknown as BodyInit, { headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', 'vary': 'Accept-Encoding', 'x-data-origin': origin } });
  return new NextResponse(streamNode(Readable.from([body]).pipe(createGunzip())), { headers: { 'content-type': 'application/json', 'vary': 'Accept-Encoding', 'x-data-origin': origin } });
}

/** Compress top-level report arrays incrementally so a large result does not also allocate a full JSON string. */
async function gzipJson(value: Record<string, unknown>): Promise<Buffer> {
  function* chunks() {
    yield '{'; let first = true;
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      if (!Array.isArray(item) && JSON.stringify(item) === undefined) continue;
      yield `${first ? '' : ','}${JSON.stringify(key)}:`; first = false;
      if (Array.isArray(item)) {
        yield '[';
        for (let index = 0; index < item.length; index += 1) yield `${index ? ',' : ''}${JSON.stringify(item[index])}`;
        yield ']';
      } else yield JSON.stringify(item)!;
    }
    yield '}';
  }
  const output: Buffer[] = [];
  for await (const chunk of Readable.from(chunks()).pipe(createGzip())) output.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(output);
}

function dateRange(searchParams: URLSearchParams) {
  const lag = Number(process.env.GSC_REPORTING_LAG_DAYS ?? 3);
  const cutoff = new Date(); cutoff.setUTCDate(cutoff.getUTCDate() - lag);
  const end = searchParams.get('end') || cutoff.toISOString().slice(0, 10);
  const days = Math.min(Math.max(Number(searchParams.get('days') ?? 7), 1), 480);
  const start = searchParams.get('start') || (() => { const d = new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - days + 1); return d.toISOString().slice(0, 10); })();
  if (start > end || end > cutoff.toISOString().slice(0, 10)) throw new Error('Invalid date range or finalized GSC cutoff.');
  return { start, end, cutoff };
}

async function query(site: string, body: Record<string, unknown>) {
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
    if (res.ok) return ((await res.json()) as { rows?: GscRow[] }).rows ?? [];
    if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 2) throw new Error(`GSC ${res.status}`);
    await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
  }
  return [];
}

const PARTS_AT_ONCE = 3;
async function queryPaged(site: string, common: Record<string, unknown>, dimensions?: Dimension, requestedPageLimit?: number): Promise<PagedRows> {
  const limit = Math.min(Math.max(Number(process.env.GSC_ROW_LIMIT ?? 25000), 1), 25000);
  const pageLimit = Math.min(Math.max(Number(requestedPageLimit ?? process.env.GSC_MAX_PAGES ?? 4), 1), 8);
  const rows: GscRow[] = []; const seen = new Set<string>();
  const part = (page: number) => query(site, { ...common, ...(dimensions ? { dimensions: dimensions.split(',') } : {}), rowLimit: limit, startRow: page * limit });
  // Most lists fit in the first part. The rest of a longer one is asked in small groups, and put together in order.
  for (let page = 0; page < pageLimit;) {
    const batches = await Promise.all(Array.from({ length: page === 0 ? 1 : Math.min(PARTS_AT_ONCE, pageLimit - page) }, (_, index) => part(page + index)));
    for (const batch of batches) {
      page += 1; for (const row of batch) { const key = (row.keys ?? []).join('\u241f'); if (!seen.has(key)) { seen.add(key); rows.push(row); } }
      if (batch.length < limit) return { rows, truncated: false, pages: page };
    }
  }
  return { rows, truncated: true, pages: pageLimit };
}

/** The rows of a scope: one request per group of filters, put together. */
async function queryScoped(site: string, common: Record<string, unknown>, groups: readonly object[][] | null, dimensions?: Dimension, pageLimit?: number): Promise<PagedRows> {
  if (!groups) return queryPaged(site, common, dimensions, pageLimit);
  const parts = await Promise.all(groups.map(filters => queryPaged(site, { ...common, dimensionFilterGroups: [{ groupType: 'and', filters }] }, dimensions, pageLimit)));
  return parts.length === 1 ? parts[0] : { rows: mergeRows(parts.flatMap(part => part.rows)), truncated: parts.some(part => part.truncated), pages: parts.reduce((sum, part) => sum + part.pages, 0) };
}

function normalize(row: GscRow, dimension: Dimension) {
  const keys = row.keys ?? [];
  return { date: dimension === 'date' ? keys[0] : undefined, query: dimension === 'query' || dimension === 'query,page' ? keys[0] : undefined, page: dimension === 'page' ? keys[0] : dimension === 'query,page' ? keys[1] : undefined, device: dimension === 'device' ? keys[0] : undefined, country: dimension === 'country' ? keys[0] : undefined, clicks: row.clicks ?? 0, impressions: row.impressions ?? 0, ctr: row.ctr ?? 0, position: row.position ?? 0 };
}

function aggregate(rows: GscRow[]) {
  const clicks = rows.reduce((n, r) => n + (r.clicks ?? 0), 0); const impressions = rows.reduce((n, r) => n + (r.impressions ?? 0), 0);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? rows.reduce((n, r) => n + (r.position ?? 0) * (r.impressions ?? 0), 0) / impressions : 0 };
}

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const site = process.env.GSC_SITE_URL;
    if (!site) throw new Error('GSC_SITE_URL is not configured.');
    const range = dateRange(new URL(req.url).searchParams);
    const searchParams = new URL(req.url).searchParams;
    const requestedGrain = searchParams.get('grain') as TimelineGrain | null;
    const timelineEnabled = searchParams.get('keywordTimeline') === '1' && requestedGrain !== null && ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly'].includes(requestedGrain);
    const scope = searchParams.get('scope') ? gscScope(searchParams.get('scope')!, searchParams.get('category')) : null;
    // A comparison period needs no list of keyword and page pairs, devices or countries.
    const comparison = searchParams.get('comparison') === '1';
    // The filters are part of the key, so a changed rule or list is never answered with an older report.
    const key = `${site}|${range.start}|${range.end}|${timelineEnabled ? requestedGrain : ''}|${scope ? JSON.stringify([scope.info.id, scope.groups]) : ''}|${comparison ? 'comparison' : ''}`;
    const cached = searchParams.get('refresh') === '1' ? undefined : reports().get(key);
    if (cached) return await reportResponse(cached, 'cache', req);
    const running = inProgress.get(key);
    if (running) return await reportResponse(await running, 'live', req);
    const retrieval = withLargeRequestSlot(async () => {
    const common = { startDate: range.start, endDate: range.end, type: 'web', dataState: 'final' };
    const groups = scope?.groups ?? null; const ask = (dimension?: Dimension) => queryScoped(site, common, groups, dimension);
    // Retrieved together with the lists; an interval equal to the whole period reuses its keywords.
    const keywordTimelineFor = async (whole: Promise<PagedRows>) => {
      if (!timelineEnabled) return undefined;
      const plan = intervalRanges(range.start, range.end, requestedGrain!);
      const timelinePageLimit = Math.min(Math.max(Number(process.env.GSC_TIMELINE_MAX_PAGES ?? 2), 1), 4);
      const intervals = await Promise.all(plan.ranges.map(async interval => {
        const result = interval.start === range.start && interval.end === range.end
          ? await whole
          : await queryScoped(site, { startDate: interval.start, endDate: interval.end, type: 'web', dataState: 'final' }, groups, 'query', timelinePageLimit);
        return { ...interval, ...rankingSummary(result.rows), coverage: { rows: result.rows.length, pages: result.pages, truncated: result.truncated } };
      }));
      return { grain: requestedGrain, intervals, truncated: plan.truncated };
    };
    const none: PagedRows = { rows: [], truncated: false, pages: 0 }; const allQueries = ask('query'); const optional = (dimension: Dimension) => (comparison ? none : ask(dimension));
    const timelineRows = keywordTimelineFor(allQueries);
    const [totals, trend, queries, pages, queryPages, devices, countries, keywordTimeline] = await Promise.all([
      ask(), ask('date'), allQueries, ask('page'), optional('query,page'), optional('device'), optional('country'), timelineRows,
    ]);
    const coverage = { totals: { rows: totals.rows.length, pages: totals.pages, truncated: totals.truncated }, trend: { rows: trend.rows.length, pages: trend.pages, truncated: trend.truncated }, queries: { rows: queries.rows.length, pages: queries.pages, truncated: queries.truncated }, pages: { rows: pages.rows.length, pages: pages.pages, truncated: pages.truncated }, queryPages: { rows: queryPages.rows.length, pages: queryPages.pages, truncated: queryPages.truncated }, devices: { rows: devices.rows.length, pages: devices.pages, truncated: devices.truncated }, countries: { rows: countries.rows.length, pages: countries.pages, truncated: countries.truncated } };
    logDataQuality(`gsc/${scope?.info.id ?? 'website'} ${range.start} to ${range.end}`, [...Object.entries(coverage).filter(([, item]) => item.truncated).map(([name, item]) => `${name} list stopped at the request limit (${item.rows} rows)`), ...(keywordTimeline?.intervals.some(item => item.coverage.truncated) ? ['keyword timeline: intervals stopped at the request limit'] : []), ...(keywordTimeline?.truncated ? ['keyword timeline: too many intervals'] : [])]);
    const scoped: GscScopeInfo | undefined = scope ? { ...scope.info, ...(scope.topics.length && !scope.info.category ? { categories: categoryRows(scope.topics, pages.rows, queryPages.rows) } : {}) } : undefined;
    const value = { source: 'gsc', scope: scoped, availability: 'available', property: site, period: range, availableThrough: range.cutoff, fetchedAt: new Date().toISOString(), totals: aggregate(totals.rows), trend: [...trend.rows].sort((a, b) => String(a.keys?.[0]).localeCompare(String(b.keys?.[0]))).map(r => ({ date: r.keys?.[0], ...aggregate([r]) })), queries: queries.rows.map(r => normalize(r, 'query')), pages: pages.rows.map(r => normalize(r, 'page')), queryPages: queryPages.rows.map(r => normalize(r, 'query,page')), devices: devices.rows.map(r => normalize(r, 'device')), countries: countries.rows.map(r => normalize(r, 'country')), keywordTimeline, coverage: { ...coverage, truncated: Object.values(coverage).some(item => item.truncated) || Boolean(keywordTimeline?.truncated), maxRowsPerQuery: 25000, maxPages: Math.min(Math.max(Number(process.env.GSC_MAX_PAGES ?? 4), 1), 8), requestPages: Object.values(coverage).reduce((sum, item) => sum + item.pages, 0) } };
    const body = await gzipJson(value);
    reports().set(key, body, body.byteLength);
    return body;
    });
    inProgress.set(key, retrieval);
    try { return await reportResponse(await retrieval, 'live', req); } finally { inProgress.delete(key); }
  } catch (err) {
    if (err instanceof GscScopeError) return NextResponse.json({ source: 'gsc', error: err.message }, { status: 400 });
    const expected = expectedErrorResponse(err);
    if (expected) return expected;
    const status = err instanceof Error && err.message.includes('403') ? 403 : 502;
    return NextResponse.json({ source: 'gsc', availability: 'unavailable', error: status === 403 ? 'Google Search Console access is not available for this property.' : 'Google Search Console data is temporarily unavailable.' }, { status });
  }
}
