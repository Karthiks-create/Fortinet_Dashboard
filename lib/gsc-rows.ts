import { randomUUID } from 'node:crypto';
import { fillList, saveDataset, saveList, type DatasetMeta, type DatasetSource, type StoredDataset } from './ai-dataset-store';
import { brandMatcherFor } from './client-config';
import { getGoogleAccessToken } from './connectors/google-auth';
import type { BrandRules } from './brand-matcher';
import { completeList, firstRows, listCells, listOrder, toRow, type GscRawRow, type KeyedRow, type ListShape } from './gsc-list';
import { addCounts, scanPositions } from './gsc-scan';
import { countPositions, type PositionCounts } from './ranking-metrics';
import type { BoundedStore } from './memory-budget';
import type { Range } from './reporting-periods';
import { gscCacheStore, withLargeRequestSlot } from './request-gate';

export { brandLabel, compareCells, firstRows, lostRows, metricCells, orderBy, placeOf, readRow, sortRows, type GscRawRow, type KeyedRow, type Metrics } from './gsc-list';

/**
 * Search Console rows for Ask AI: their retrieval, their order, and the complete lists behind an answer.
 * Reaches no other provider, so table downloads (app/api/claude/dataset) load only this.
 */

export type GscTransport = (body: Record<string, unknown>) => Promise<{ rows?: GscRawRow[] }>;
// ---------------------------------------------------------------- transport

/** `passedOn`: the time limit ends when the answer begins, because a slow connection of the browser may need longer to receive it. */
const request = async (body: Record<string, unknown>, passedOn = false) => {
  const site = process.env.GSC_SITE_URL; if (!site) throw new Error('GSC_SITE_URL is not configured.');
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  const limit = new AbortController(); const timer = setTimeout(() => limit.abort(new Error('GSC did not answer in time.')), 25_000);
  const response = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query?prettyPrint=false`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: passedOn ? limit.signal : AbortSignal.timeout(25_000) }).finally(() => clearTimeout(timer));
  if (!response.ok) throw new Error(`GSC ${response.status}`);
  return response;
};
const defaultTransport: GscTransport = async body => (await (await request(body)).json()) as { rows?: GscRawRow[] };
let transport: GscTransport = defaultTransport;
export const gscTransportForTests = () => transport;
export function setGscTransportForTests(value: GscTransport | null) { transport = value ?? defaultTransport; }

export class GscRequestLog { requests = 0; cacheHits = 0; rowsRetrieved = 0; /** When Search Console supplied each list that was used. */ times: string[] = []; }

/** `id` identifies one retrieval, so datasets built from the same rows can share them. */
type FetchResult = { rows: KeyedRow[]; requests: number; truncated: boolean; id: string; at: string };
// Finished retrievals are kept by size and time; requests in progress are shared.
const cache = () => gscCacheStore() as BoundedStore<FetchResult>;
const globalPending = globalThis as typeof globalThis & { __gscPending?: Map<string, Promise<FetchResult>> };
const pending = (globalPending.__gscPending ??= new Map()); // shared across route bundles
export function clearGscCacheForTests() { cache().clear(); pending.clear(); }

export function cutoffDate() { const date = new Date(); date.setUTCDate(date.getUTCDate() - Number(process.env.GSC_REPORTING_LAG_DAYS ?? 3)); return date.toISOString().slice(0, 10); }
/** Search Console keeps about 16 months of data. */
export const RETENTION_DAYS = 486;
/** The first day Search Console certainly still has. `margin` allows for the days it often keeps longer. */
export function retainedSince(margin = 0) { const date = new Date(`${cutoffDate()}T00:00:00Z`); date.setUTCDate(date.getUTCDate() - RETENTION_DAYS - margin); return date.toISOString().slice(0, 10); }
export const NO_COMPARISON = 'No comparison is shown:';
const rowLimit = () => Math.min(Math.max(Number(process.env.GSC_ROW_LIMIT ?? 25000) || 25000, 1), 25000);
const maxPages = () => Math.min(Math.max(Number(process.env.GSC_MAX_PAGES ?? 20) || 20, 1), 40);

export type GscFilter = { dimension: 'query' | 'page' | 'device' | 'country'; operator: 'contains' | 'notContains' | 'equals' | 'includingRegex' | 'excludingRegex'; expression: string };
export type FetchParams = Range & { dimensions: string[]; filters?: GscFilter[] };

const listKey = (params: FetchParams) => JSON.stringify([process.env.GSC_SITE_URL ?? '', params, rowLimit(), maxPages()]);
const bodyOf = (params: FetchParams): Record<string, unknown> => ({
  startDate: params.start, endDate: params.end, type: 'web', dataState: 'final', dimensions: params.dimensions,
  ...(params.filters?.length ? { dimensionFilterGroups: [{ groupType: 'and', filters: params.filters.map(filter => ({ dimension: filter.dimension, operator: filter.operator, expression: filter.expression })) }] } : {}),
});

type Leaders = { rows: KeyedRow[]; counts: PositionCounts; requests: number; truncated: boolean; id: string };
/**
 * The rows with the most clicks, and how many there are in all by position. Search Console lists the most
 * clicked first, so the leaders are all in its first answer and the following ones are only counted.
 * Null when the list is short, already in memory, or the leaders are not certain: then every row is read.
 */
export async function fetchLeaders(log: GscRequestLog, params: FetchParams, count: number): Promise<Leaders | null> {
  if (transport !== defaultTransport || cache().get(listKey(params)) || pending.has(listKey(params))) return null;
  const limit = rowLimit(); const pages = maxPages(); const id = randomUUID(); const at = new Date().toISOString();
  const answer = async (page: number) => new Uint8Array(await (await request({ ...bodyOf(params), rowLimit: limit, startRow: page * limit })).arrayBuffer());
  const rows = ((JSON.parse(Buffer.from(await answer(0)).toString('utf8')) as { rows?: GscRawRow[] }).rows ?? []).map(toRow);
  if (rows.length < limit) {
    // Everything there is: kept like any other list.
    log.requests += 1; log.rowsRetrieved += rows.length; keep(listKey(params), { rows, requests: 1, truncated: false, id, at });
    return null;
  }
  const parts = [countPositions(rows.map(row => row.position))]; let truncated = true;
  for (let page = 1; page < pages; page += 1) {
    const part = scanPositions(await answer(page)); if (!part) return null;
    parts.push(part); if (part.rows < limit) { truncated = false; break; }
  }
  const sorted = rows.every((row, index) => !index || row.clicks <= rows[index - 1].clicks);
  if (!sorted || !(rows[count - 1]?.clicks > rows[rows.length - 1].clicks)) return null;
  const counts = addCounts(parts); log.requests += parts.length; log.rowsRetrieved += counts.rows; log.times.push(at);
  return { rows, counts, requests: parts.length, truncated, id };
}
const keep = (key: string, result: FetchResult) => cache().set(key, result, 256 + result.rows.reduce((sum, row) => sum + 136 + row.key.length, 0));

export async function fetchRows(log: GscRequestLog, params: FetchParams): Promise<FetchResult> {
  const key = listKey(params);
  const hit = cache().get(key) ?? pending.get(key);
  if (hit) { log.cacheHits += 1; const kept = await hit; log.times.push(kept.at); return kept; }
  const id = randomUUID(); const at = new Date().toISOString(); log.times.push(at);
  const promise = (async (): Promise<FetchResult> => {
    const body = bodyOf(params);
    // A request without dimensions returns one property-level total row.
    if (!params.dimensions.length) {
      log.requests += 1;
      const rows = ((await transport(body)).rows ?? []).map(row => toRow(row));
      log.rowsRetrieved += rows.length;
      return { rows, requests: 1, truncated: false, id, at };
    }
    const limit = rowLimit(); const pages = maxPages(); const rows: KeyedRow[] = []; const seen = new Set<string>();
    for (let page = 0; page < pages; page += 1) {
      log.requests += 1;
      const batch = (await transport({ ...body, rowLimit: limit, startRow: page * limit })).rows ?? [];
      for (const raw of batch) { const row = toRow(raw); if (!seen.has(row.key)) { seen.add(row.key); rows.push(row); } }
      log.rowsRetrieved += batch.length;
      if (batch.length < limit) return { rows, requests: page + 1, truncated: false, id, at };
    }
    return { rows, requests: pages, truncated: true, id, at };
  })();
  pending.set(key, promise);
  const settled = () => { if (pending.get(key) === promise) pending.delete(key); };
  promise.then(result => { keep(key, result); settled(); }, settled);
  return promise;
}

// ---------------------------------------------------------------- complete lists

/** From this many rows on, the complete list behind an answer is put together only when somebody opens or downloads it. */
const LIST_ON_DEMAND = 2000;
type ListSource = DatasetSource & { list: ListShape['list']; current: FetchParams; previous: FetchParams | null; sortBy: string; direction?: 'asc' | 'desc'; clientId: string };
const shapeOf = ({ list, sortBy, direction, previous }: ListSource): ListShape => ({ list, sortBy, direction, compared: Boolean(previous) });
const classifierFor = (source: ListSource) => { const matcher = brandMatcherFor(source.clientId); return (query: string) => matcher.classify(query); };
export function saveCompleteList(meta: DatasetMeta, source: ListSource, rows: readonly KeyedRow[], previous: ReadonlyMap<string, KeyedRow>, shared: { key: string; rowKey: string }, totalRows = rows.length): StoredDataset {
  const shape = shapeOf(source); const cells = listCells(shape, previous, classifierFor(source)); const order = listOrder(shape, previous);
  // Keyword and page pairs are listed as Google sent them.
  const first = (limit: number) => (source.list === 'pairs' ? rows.slice(0, limit) : limit < rows.length ? firstRows(rows, limit, order) : [...rows].sort(order));
  return totalRows < LIST_ON_DEMAND ? saveDataset({ ...meta, shared, rows: first(rows.length).map(cells) }) : saveList({ ...meta, source, totalRows, preview: first(25).map(cells) });
}
/** Brings the rows of a complete list, retrieved again unless they are still in memory. */
export async function loadDatasetRows(dataset: StoredDataset): Promise<StoredDataset> {
  if (!dataset.source) return dataset;
  const source = dataset.source as ListSource; const log = new GscRequestLog();
  return withLargeRequestSlot(async () => {
    const [current, before] = await Promise.all([fetchRows(log, source.current), source.previous ? fetchRows(log, source.previous) : null]);
    return fillList(dataset, completeList(shapeOf(source), current.rows, before?.rows ?? null, classifierFor(source)));
  });
}

/**
 * The parts of a complete list for the browser, which puts them together with `completeList`. Tens of
 * thousands of rows need more processing than Cloudflare Workers Free allows for a request; passing on
 * Google's answers needs almost none.
 */
export type ListPlan = { shape: ListShape; brand: BrandRules; rowLimit: number; maxPages: number };
export function listPlan(dataset: StoredDataset): ListPlan | null {
  if (!dataset.source) return null; const source = dataset.source as ListSource;
  return { shape: shapeOf(source), brand: { ...brandMatcherFor(source.clientId).rules, note: '' }, rowLimit: rowLimit(), maxPages: maxPages() };
}
/** Google's own answer for one page of the list; null when there is no such page. */
export async function listPage(dataset: StoredDataset, period: string, page: number): Promise<BodyInit | null> {
  const source = dataset.source as ListSource | undefined; const params = period === 'current' ? source?.current : period === 'previous' ? source?.previous : null;
  if (!params || !Number.isInteger(page) || page < 0 || page >= maxPages()) return null;
  const body = { ...bodyOf(params), rowLimit: rowLimit(), startRow: page * rowLimit() };
  return transport === defaultTransport ? (await request(body, true)).body : JSON.stringify(await transport(body));
}
