import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { createGunzip, createGzip, gzip } from 'node:zlib';
import { NextResponse } from 'next/server';
import { getGoogleAccessToken } from '@/lib/connectors/google-auth';
import { logDataQuality } from '@/lib/data-quality';
import { expectedErrorResponse } from '@/lib/api-errors';
import { boundedStore, envNumber, MB } from '@/lib/memory-budget';
import { streamBytes, streamNode } from '@/lib/stream-response';
import { withLargeRequestSlot } from '@/lib/request-gate';
import { requireAuth } from '@/lib/require-auth';
import { intervalRanges, rankingSummary, summaryOfCounts, type TimelineGrain } from '@/lib/gsc-timeline';
import { loadClientConfig } from '@/lib/client-config';
import { gscScope, GscScopeError, sectionFilters, topicRules, TRAFFIC_SECTIONS, type GscScope } from '@/lib/gsc-scope';
import { addCounts, scanPositions } from '@/lib/gsc-scan';
import type { PositionCounts } from '@/lib/ranking-metrics';
import { assembleGscReport, collectPages, GSC_LISTS, mergeGroups, type Dimension, type GscListName, type GscPlan, type GscRow, type PagedRows } from '@/lib/gsc-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Kept = { body: Buffer; at: string };
// Kept compressed (about a sixth of their size). Only finalized days are requested, which do not change, so they are kept for half an hour; Refresh asks Google again. Identical requests for a whole report share one retrieval.
const reports = () => boundedStore<Kept>('dashboard', { maxBytes: () => envNumber('DASHBOARD_CACHE_MAX_MB', 64, 1, 1024) * MB, maxEntries: 400, ttlMs: () => 30 * 60_000 });
const inProgress = new Map<string, Promise<Kept>>();

/**
 * Answers are sent as plain JSON and compressed by the hosting. A content-encoding header set here is not
 * reliable: Cloudflare Workers compress such a body once more, and the browser then receives gzip data
 * instead of JSON.
 */
const headers = (origin: 'live' | 'cache', at: string) => ({ 'content-type': 'application/json', 'cache-control': 'private, no-store', 'x-data-origin': origin, 'x-retrieved-at': at });
const keptResponse = (kept: Kept, origin: 'live' | 'cache') => new NextResponse(streamNode(Readable.from([kept.body]).pipe(createGunzip())), { headers: headers(origin, kept.at) });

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
  return { start, end };
}

const rowLimit = () => Math.min(Math.max(Number(process.env.GSC_ROW_LIMIT ?? 25000), 1), 25000);
const maxPages = () => Math.min(Math.max(Number(process.env.GSC_MAX_PAGES ?? 4), 1), 8);
const timelinePages = () => Math.min(Math.max(Number(process.env.GSC_TIMELINE_MAX_PAGES ?? 2), 1), 4);

/** Google's own answer, not read here. `passedOn`: the time limit ends when the answer begins, because a slow connection of the browser may need longer to receive it. */
async function request(site: string, body: Record<string, unknown>, passedOn = false): Promise<Response> {
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  for (let attempt = 0; ; attempt += 1) {
    const limit = new AbortController(); const timer = setTimeout(() => limit.abort(new Error('GSC did not answer in time.')), 25_000);
    const res = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query?prettyPrint=false`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: passedOn ? limit.signal : AbortSignal.timeout(25_000) }).finally(() => clearTimeout(timer));
    if (res.ok) return res;
    if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 2) throw new Error(`GSC ${res.status}`);
    await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
  }
}

type Period = { start: string; end: string };
const LONG_LISTS: readonly GscListName[] = ['query', 'page', 'query,page'];
const onWorkers = () => typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
/** One request for a list, or for the rows of it that begin at `page`. */
function listBody(period: Period, list: GscListName, group: readonly object[] | undefined, page: number) {
  return { startDate: period.start, endDate: period.end, type: 'web', dataState: 'final', ...(group ? { dimensionFilterGroups: [{ groupType: 'and', filters: group }] } : {}), ...(list === 'totals' ? {} : { dimensions: list.split(',') }), rowLimit: rowLimit(), startRow: page * rowLimit() };
}
/** The rows of a scope: one request per group of filters, put together. */
async function queryScoped(site: string, period: Period, groups: readonly object[][] | null, list: GscListName, pageLimit = maxPages()): Promise<PagedRows> {
  return mergeGroups(await Promise.all((groups ?? [undefined]).map(group => collectPages(async page => ((await (await request(site, listBody(period, list, group, page))).json()) as { rows?: GscRow[] }).rows ?? [], rowLimit(), pageLimit))));
}
/** The keywords of a list by position, counted without reading the rows. Null when the answer is not as expected. */
async function countInterval(site: string, period: Period, group: readonly object[] | undefined) {
  const parts: PositionCounts[] = []; const limit = timelinePages();
  for (let page = 0; page < limit; page += 1) {
    const part = scanPositions(new Uint8Array(await (await request(site, listBody(period, 'query', group, page))).arrayBuffer())); if (!part) return null;
    parts.push(part); if (part.rows < rowLimit()) return { counts: addCounts(parts), pages: page + 1, truncated: false };
  }
  return { counts: addCounts(parts), pages: limit, truncated: true };
}
async function rankingInterval(site: string, period: Period, groups: readonly object[][] | null) {
  // Several groups of filters can return the same keyword, so their rows have to be put together.
  const counted = (groups?.length ?? 1) === 1 ? await countInterval(site, period, groups?.[0]) : null;
  if (counted) return { ...period, ...summaryOfCounts(counted.counts), coverage: { rows: counted.counts.rows, pages: counted.pages, truncated: counted.truncated } };
  const result = await queryScoped(site, period, groups, 'query', timelinePages());
  return { ...period, ...rankingSummary(result.rows), coverage: { rows: result.rows.length, pages: result.pages, truncated: result.truncated } };
}
const planOf = (scope: GscScope | null): GscPlan => ({ scope: scope?.info, topicRules: scope?.topics.length && !scope.info.category ? topicRules(scope.topics) : undefined, groups: scope?.groups.length ?? 1, rowLimit: rowLimit(), maxPages: maxPages(), ...(scope ? {} : { traffic: { sections: TRAFFIC_SECTIONS.map(item => ({ ...item })), brand: loadClientConfig().brand } }) });

/**
 * One part of a report. A list is passed on as Google sent it, without reading its rows, so that the
 * largest reports stay far below the processing limit of the hosting (lib/gsc-loader.ts).
 */
async function partResponse(site: string, period: Period, scope: GscScope | null, params: URLSearchParams) {
  const part = params.get('part')!; const wanted = { group: Number(params.get('group') ?? 0), page: Number(params.get('page') ?? 0) };
  if (part === 'plan') return NextResponse.json(planOf(scope), { headers: { 'cache-control': 'private, no-store' } });
  // Clicks of one section by day, for its figure in the Organic Traffic report.
  const section = params.get('section'); const groups = section ? [sectionFilters(section)] : scope?.groups ?? null;
  if (section && (scope || part !== 'date')) return NextResponse.json({ source: 'gsc', error: 'This report selection is not valid.' }, { status: 400 });
  const list = (GSC_LISTS as readonly string[]).includes(part) ? part as GscListName : null; const whole = (value: number, limit: number) => Number.isInteger(value) && value >= 0 && value < limit;
  if ((!list && part !== 'ranking') || !whole(wanted.group, groups?.length ?? 1) || !whole(wanted.page, maxPages())) return NextResponse.json({ source: 'gsc', error: 'This report selection is not valid.' }, { status: 400 });
  const key = JSON.stringify([site, period, groups, part, wanted, rowLimit(), timelinePages()]);
  const kept = params.get('refresh') === '1' ? undefined : reports().get(key);
  if (kept) return keptResponse(kept, 'cache');
  const at = new Date().toISOString();
  // Cloudflare Workers have little processing time and memory: the long lists go straight on to the browser, which keeps them.
  if (onWorkers() && list && LONG_LISTS.includes(list)) return new NextResponse((await request(site, listBody(period, list, groups?.[wanted.group], wanted.page), true)).body, { headers: headers('live', at) });
  const bytes = list ? new Uint8Array(await (await request(site, listBody(period, list, groups?.[wanted.group], wanted.page))).arrayBuffer()) : new TextEncoder().encode(JSON.stringify(await rankingInterval(site, period, groups)));
  const body = await promisify<Uint8Array, object, Buffer>(gzip)(bytes, { level: 1 });
  reports().set(key, { body, at }, body.byteLength);
  return new NextResponse(streamBytes(bytes), { headers: headers('live', at) });
}

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const site = process.env.GSC_SITE_URL;
    if (!site) throw new Error('GSC_SITE_URL is not configured.');
    const searchParams = new URL(req.url).searchParams;
    const range = dateRange(searchParams);
    const scope = searchParams.get('scope') ? gscScope(searchParams.get('scope')!, searchParams.get('category')) : null;
    if (searchParams.has('part')) return await partResponse(site, range, scope, searchParams);
    // A whole report in one answer needs more processing than a Worker has; the dashboard loads its parts.
    if (onWorkers()) return NextResponse.json({ source: 'gsc', error: 'This report is available in parts only.' }, { status: 400 });
    const requestedGrain = searchParams.get('grain') as TimelineGrain | null;
    const timelineEnabled = searchParams.get('keywordTimeline') === '1' && requestedGrain !== null && ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly'].includes(requestedGrain);
    // A comparison period needs no list of keyword and page pairs, devices or countries.
    const comparison = searchParams.get('comparison') === '1';
    // The filters are part of the key, so a changed rule or list is never answered with an older report.
    const key = `${site}|${range.start}|${range.end}|${timelineEnabled ? requestedGrain : ''}|${scope ? JSON.stringify([scope.info.id, scope.groups]) : ''}|${comparison ? 'comparison' : ''}`;
    const cached = searchParams.get('refresh') === '1' ? undefined : reports().get(key);
    if (cached) return keptResponse(cached, 'cache');
    const running = inProgress.get(key);
    if (running) return keptResponse(await running, 'live');
    const retrieval = withLargeRequestSlot(async () => {
    const groups = scope?.groups ?? null; const ask = (list: GscListName) => queryScoped(site, range, groups, list);
    // Retrieved together with the lists; an interval equal to the whole period reuses its keywords.
    const keywordTimelineFor = async (whole: Promise<PagedRows>) => {
      if (!timelineEnabled) return undefined;
      const plan = intervalRanges(range.start, range.end, requestedGrain!);
      const intervals = await Promise.all(plan.ranges.map(async interval => {
        if (interval.start !== range.start || interval.end !== range.end) return rankingInterval(site, interval, groups);
        const result = await whole; return { ...interval, ...rankingSummary(result.rows), coverage: { rows: result.rows.length, pages: result.pages, truncated: result.truncated } };
      }));
      return { grain: requestedGrain!, intervals, truncated: plan.truncated };
    };
    const none: PagedRows = { rows: [], truncated: false, pages: 0 }; const allQueries = ask('query'); const optional = (dimension: Dimension) => (comparison ? none : ask(dimension));
    const [totals, date, query, page, pairs, device, country, keywordTimeline] = await Promise.all([
      ask('totals'), ask('date'), allQueries, ask('page'), optional('query,page'), optional('device'), optional('country'), keywordTimelineFor(allQueries),
    ]);
    const at = new Date().toISOString();
    const value = { ...assembleGscReport({ parts: { totals, date, query, page, 'query,page': pairs, device, country }, period: range, plan: planOf(scope), keywordTimeline, fetchedAt: at }), property: site };
    logDataQuality(`gsc/${scope?.info.id ?? 'website'} ${range.start} to ${range.end}`, [...Object.entries(value.coverage).flatMap(([name, item]) => (typeof item === 'object' && item.truncated ? [`${name} list stopped at the request limit (${item.rows} rows)`] : [])), ...(keywordTimeline?.intervals.some(item => item.coverage.truncated) ? ['keyword timeline: intervals stopped at the request limit'] : []), ...(keywordTimeline?.truncated ? ['keyword timeline: too many intervals'] : [])]);
    const kept = { body: await gzipJson(value), at };
    reports().set(key, kept, kept.body.byteLength);
    return kept;
    });
    inProgress.set(key, retrieval);
    try { return keptResponse(await retrieval, 'live'); } finally { inProgress.delete(key); }
  } catch (err) {
    if (err instanceof GscScopeError) return NextResponse.json({ source: 'gsc', error: err.message }, { status: 400 });
    const expected = expectedErrorResponse(err);
    if (expected) return expected;
    console.error('[api/gsc]', err instanceof Error ? err.message.slice(0, 120) : 'Unknown error');
    const status = err instanceof Error && err.message.includes('403') ? 403 : 502;
    return NextResponse.json({ source: 'gsc', availability: 'unavailable', error: status === 403 ? 'Google Search Console access is not available for this property.' : 'Google Search Console data is temporarily unavailable.' }, { status });
  }
}
