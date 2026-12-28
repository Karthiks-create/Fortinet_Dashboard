import { randomUUID } from 'node:crypto';
import { fillList, saveDataset, saveList, type DatasetMeta, type DatasetRow, type DatasetSource, type StoredDataset } from './ai-dataset-store';
import { brandMatcherFor, type BrandClassification } from './client-config';
import { getGoogleAccessToken } from './connectors/google-auth';
import { addCounts, countPositions, scanPositions, type PositionCounts } from './gsc-scan';
import type { BoundedStore } from './memory-budget';
import type { Range } from './reporting-periods';
import { gscCacheStore, withLargeRequestSlot } from './request-gate';

/**
 * Search Console rows for Ask AI: their retrieval, their order, and the complete lists behind an answer.
 * Reaches no other provider, so table downloads (app/api/claude/dataset) load only this.
 */

export type GscRawRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
export type GscTransport = (body: Record<string, unknown>) => Promise<{ rows?: GscRawRow[] }>;
export type Metrics = { clicks: number; impressions: number; ctr: number; position: number };
export type KeyedRow = Metrics & { key: string };

// ---------------------------------------------------------------- transport

const request = async (body: Record<string, unknown>) => {
  const site = process.env.GSC_SITE_URL; if (!site) throw new Error('GSC_SITE_URL is not configured.');
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  const response = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query?prettyPrint=false`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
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

function toRow(raw: GscRawRow): KeyedRow {
  const keys = raw.keys ?? [];
  return { key: keys.length === 1 ? keys[0] : keys.join('\u241f'), clicks: raw.clicks ?? 0, impressions: raw.impressions ?? 0, ctr: raw.ctr ?? 0, position: raw.position ?? 0 };
}

// ---------------------------------------------------------------- cells and order

export function metricCells(row: Metrics) { return { clicks: row.clicks, impressions: row.impressions, ctr_pct: row.ctr * 100, avg_position: row.impressions ? row.position : null }; }
export function brandLabel(basis: 'configured' | 'inferred' | 'none') {
  return basis === 'configured' ? 'Branded (configured term)' : basis === 'inferred' ? 'Branded (inferred pattern)' : 'Non-branded';
}
type CompareCells = { prev_clicks: number | null; click_change: number | null; prev_position: number | null; position_change: number | null };
export function compareCells(current: KeyedRow | undefined, previous: KeyedRow | undefined): CompareCells {
  return {
    prev_clicks: previous ? previous.clicks : null,
    click_change: (current?.clicks ?? 0) - (previous?.clicks ?? 0),
    prev_position: previous ? previous.position : null,
    // Positive = moved up (a lower position number is better).
    position_change: current && previous && current.position > 0 && previous.position > 0 ? previous.position - current.position : null,
  };
}

/** One collator for every comparison: the same order as localeCompare, far faster on tens of thousands of rows. */
const TEXT_ORDER = new Intl.Collator();

type Order<T> = (a: T, b: T) => number;
type Read<T> = { value: (row: T) => number | null; clicks: (row: T) => number; /** Left out: rows that tie keep the order they came in. */ text?: (row: T) => string };
/** The order of a list: by the requested metric; position defaults to best (lowest) first. Missing values always go last; ties fall back to clicks, then text. */
export function orderBy<T>(sortBy: string, direction: 'asc' | 'desc' | undefined, read: Read<T>): Order<T> {
  const ascending = direction ? direction === 'asc' : sortBy === 'position'; const isPosition = sortBy === 'position';
  return (a, b) => {
    const left = read.value(a); const right = read.value(b);
    const leftMissing = left === null || (isPosition && left <= 0); const rightMissing = right === null || (isPosition && right <= 0);
    if (leftMissing || rightMissing) return leftMissing === rightMissing ? 0 : leftMissing ? 1 : -1;
    if (left !== right) return ascending ? left! - right! : right! - left!;
    return read.clicks(b) - read.clicks(a) || (read.text ? TEXT_ORDER.compare(read.text(a), read.text(b)) : 0);
  };
}
export function sortRows<T extends Record<string, unknown>>(rows: T[], sortBy: string, direction?: 'asc' | 'desc'): T[] {
  const key = sortBy === 'position' ? 'avg_position' : sortBy === 'ctr' ? 'ctr_pct' : sortBy;
  return [...rows].sort(orderBy<T>(sortBy, direction, { value: row => { const raw = row[key]; return typeof raw === 'number' && Number.isFinite(raw) ? raw : null; }, clicks: row => Number(row.clicks ?? 0), text: row => String(row.query ?? row.page ?? '') }));
}
/** The first `limit` rows of the sorted list, without sorting the tens of thousands behind them. */
export function firstRows<T>(rows: readonly T[], limit: number, order: Order<T>): T[] {
  const best: T[] = [];
  for (const row of rows) {
    if (best.length >= limit && (!limit || order(row, best[best.length - 1]) >= 0)) continue;
    let low = 0; let high = best.length;
    while (low < high) { const middle = (low + high) >> 1; if (order(row, best[middle]) < 0) high = middle; else low = middle + 1; }
    best.splice(low, 0, row); if (best.length > limit) best.pop();
  }
  return best;
}
/** Place of a row in the sorted list (1 = first), counted instead of sorted. */
export function placeOf<T>(rows: readonly T[], row: T, order: Order<T>): number {
  let before = 0; let seen = false;
  for (const other of rows) { if (other === row) { seen = true; continue; } const compared = order(other, row); if (compared < 0 || (compared === 0 && !seen)) before += 1; }
  return seen ? before + 1 : 0;
}
/** What the tools sort retrieved rows by, read from the row as Search Console sent it. */
export const readRow = (sortBy: string, previous: ReadonlyMap<string, KeyedRow>, ties: boolean): Read<KeyedRow> => ({
  value: sortBy === 'clicks' ? row => row.clicks : sortBy === 'impressions' ? row => row.impressions : sortBy === 'ctr' ? row => row.ctr : sortBy === 'position' ? row => (row.impressions ? row.position : null)
    : sortBy === 'click_change' ? row => row.clicks - (previous.get(row.key)?.clicks ?? 0) : row => compareCells(row, previous.get(row.key)).position_change,
  clicks: row => row.clicks, ...(ties ? { text: row => row.key } : {}),
});

// ---------------------------------------------------------------- complete lists

/** From this many rows on, the complete list behind an answer is put together only when somebody opens or downloads it. */
const LIST_ON_DEMAND = 2000;
type ListSource = DatasetSource & { list: 'keywords' | 'pairs'; current: FetchParams; previous: FetchParams | null; sortBy: string; direction?: 'asc' | 'desc'; clientId: string };
/** Every retrieved row in the order of the list. Rows that tie keep Google's order: this file is for looking things up, not for ranking. */
const listOrder = (source: ListSource, previous: ReadonlyMap<string, KeyedRow>) => orderBy(source.sortBy, source.direction, readRow(source.sortBy, previous, false));
const listCells = (source: ListSource, previous: ReadonlyMap<string, KeyedRow>) => {
  if (source.list === 'pairs') return (row: KeyedRow): DatasetRow => { const [query, page = ''] = row.key.split('\u241f'); return { query, page, ...metricCells(row), pair: row.key }; };
  const matcher = brandMatcherFor(source.clientId);
  return (row: KeyedRow): DatasetRow => { const brand = matcher.classify(row.key); return { query: row.key, ...metricCells(row), brand: brandLabel(brand.basis), brand_term: brand.term, ...(source.previous ? compareCells(row, previous.get(row.key)) : {}) }; };
};
export function saveCompleteList(meta: DatasetMeta, source: ListSource, rows: readonly KeyedRow[], previous: ReadonlyMap<string, KeyedRow>, shared: { key: string; rowKey: string }, totalRows = rows.length): StoredDataset {
  const cells = listCells(source, previous); const order = listOrder(source, previous);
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
    const previous = new Map((before?.rows ?? []).map(row => [row.key, row])); const rows = [...current.rows];
    if (source.sortBy === 'click_change' && before) rows.push(...lostRows(current.rows, before.rows));
    if (source.list !== 'pairs') rows.sort(listOrder(source, previous));
    return fillList(dataset, rows.map(listCells(source, previous)));
  });
}
/** Keywords of the earlier period that no longer appear: they have lost all their clicks. */
export const lostRows = (current: readonly KeyedRow[], previous: readonly KeyedRow[]): KeyedRow[] => { const present = new Set(current.map(row => row.key)); return previous.filter(row => !present.has(row.key)).map(row => ({ key: row.key, clicks: 0, impressions: 0, ctr: 0, position: 0 })); };
