import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { createGunzip, gzip } from 'node:zlib';
import { NextResponse } from 'next/server';
import { getGoogleAccessToken } from '@/lib/connectors/google-auth';
import { expectedErrorResponse } from '@/lib/api-errors';
import { boundedStore, envNumber, MB } from '@/lib/memory-budget';
import { streamNode } from '@/lib/stream-response';
import { withLargeRequestSlot } from '@/lib/request-gate';
import { requireAuth } from '@/lib/require-auth';
import { intervalRanges, rankingSummary, type TimelineGrain } from '@/lib/gsc-timeline';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type GscRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
type Dimension = 'query' | 'page' | 'date' | 'device' | 'country' | 'query,page';
type PagedRows = { rows: GscRow[]; truncated: boolean; pages: number };
// Reports are kept compressed (about a sixth of their size) for a minute; identical requests in progress share one retrieval.
const reports = () => boundedStore<Buffer>('dashboard', { maxBytes: () => envNumber('DASHBOARD_CACHE_MAX_MB', 64, 1, 1024) * MB, maxEntries: 200, ttlMs: () => 60_000 });
const inProgress = new Map<string, Promise<Buffer>>();

/** Streamed, because a complete report exceeds the response limit of serverless hosting. Uncompressed: Next.js and Vercel compress responses themselves. */
async function reportResponse(body: Buffer) {
  return new NextResponse(streamNode(Readable.from([body]).pipe(createGunzip())), { headers: { 'content-type': 'application/json' } });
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

async function queryPaged(site: string, common: Record<string, unknown>, dimensions?: Dimension, requestedPageLimit?: number): Promise<PagedRows> {
  const limit = Math.min(Math.max(Number(process.env.GSC_ROW_LIMIT ?? 25000), 1), 25000);
  const pageLimit = Math.min(Math.max(Number(requestedPageLimit ?? process.env.GSC_MAX_PAGES ?? 4), 1), 8);
  const rows: GscRow[] = []; const seen = new Set<string>();
  for (let page = 0; page < pageLimit; page += 1) {
    const batch = await query(site, { ...common, ...(dimensions ? { dimensions: dimensions.split(',') } : {}), rowLimit: limit, startRow: page * limit });
    for (const row of batch) { const key = (row.keys ?? []).join('\u241f'); if (!seen.has(key)) { seen.add(key); rows.push(row); } }
    if (batch.length < limit) return { rows, truncated: false, pages: page + 1 };
  }
  return { rows, truncated: true, pages: pageLimit };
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
    const key = `${site}|${range.start}|${range.end}|${timelineEnabled ? requestedGrain : ''}`;
    const cached = reports().get(key);
    if (cached) return await reportResponse(cached);
    const running = inProgress.get(key);
    if (running) return await reportResponse(await running);
    const retrieval = withLargeRequestSlot(async () => {
    const common = { startDate: range.start, endDate: range.end, type: 'web', dataState: 'final' };
    const [totals, trend, queries, pages, queryPages, devices, countries] = await Promise.all([
      queryPaged(site, common), queryPaged(site, common, 'date'), queryPaged(site, common, 'query'), queryPaged(site, common, 'page'), queryPaged(site, common, 'query,page'), queryPaged(site, common, 'device'), queryPaged(site, common, 'country'),
    ]);
    const keywordTimeline = timelineEnabled ? await (async () => {
      const plan = intervalRanges(range.start, range.end, requestedGrain!);
      const timelinePageLimit = Math.min(Math.max(Number(process.env.GSC_TIMELINE_MAX_PAGES ?? 2), 1), 4);
      const intervals = await Promise.all(plan.ranges.map(async interval => {
        const result = interval.start === range.start && interval.end === range.end
          ? queries
          : await queryPaged(site, { startDate: interval.start, endDate: interval.end, type: 'web', dataState: 'final' }, 'query', timelinePageLimit);
        return { ...interval, ...rankingSummary(result.rows), coverage: { rows: result.rows.length, pages: result.pages, truncated: result.truncated } };
      }));
      return { grain: requestedGrain, intervals, truncated: plan.truncated };
    })() : undefined;
    const coverage = { totals: { rows: totals.rows.length, pages: totals.pages, truncated: totals.truncated }, trend: { rows: trend.rows.length, pages: trend.pages, truncated: trend.truncated }, queries: { rows: queries.rows.length, pages: queries.pages, truncated: queries.truncated }, pages: { rows: pages.rows.length, pages: pages.pages, truncated: pages.truncated }, queryPages: { rows: queryPages.rows.length, pages: queryPages.pages, truncated: queryPages.truncated }, devices: { rows: devices.rows.length, pages: devices.pages, truncated: devices.truncated }, countries: { rows: countries.rows.length, pages: countries.pages, truncated: countries.truncated } };
    const value = { source: 'gsc', availability: 'available', property: site, period: range, availableThrough: range.cutoff, fetchedAt: new Date().toISOString(), totals: aggregate(totals.rows), trend: trend.rows.map(r => ({ date: r.keys?.[0], ...aggregate([r]) })), queries: queries.rows.map(r => normalize(r, 'query')), pages: pages.rows.map(r => normalize(r, 'page')), queryPages: queryPages.rows.map(r => normalize(r, 'query,page')), devices: devices.rows.map(r => normalize(r, 'device')), countries: countries.rows.map(r => normalize(r, 'country')), keywordTimeline, coverage: { ...coverage, truncated: Object.values(coverage).some(item => item.truncated) || Boolean(keywordTimeline?.truncated), maxRowsPerQuery: 25000, maxPages: Math.min(Math.max(Number(process.env.GSC_MAX_PAGES ?? 4), 1), 8), requestPages: Object.values(coverage).reduce((sum, item) => sum + item.pages, 0) } };
    const body = await promisify(gzip)(JSON.stringify(value));
    reports().set(key, body, body.byteLength);
    return body;
    });
    inProgress.set(key, retrieval);
    try { return await reportResponse(await retrieval); } finally { inProgress.delete(key); }
  } catch (err) {
    const expected = expectedErrorResponse(err);
    if (expected) return expected;
    const status = err instanceof Error && err.message.includes('403') ? 403 : 502;
    return NextResponse.json({ source: 'gsc', availability: 'unavailable', error: status === 403 ? 'Google Search Console access is not available for this property.' : 'Google Search Console data is temporarily unavailable.' }, { status });
  }
}
