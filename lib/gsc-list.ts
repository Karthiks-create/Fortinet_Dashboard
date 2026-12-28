import type { DatasetRow } from './ai-dataset-store';
import type { BrandClassification } from './brand-matcher';

/**
 * Search Console rows as Ask AI lists them: their cells and their order. Used on the server and, for the
 * complete lists behind an answer, in the browser (lib/dataset-rows.ts), so both give the same table.
 */

export type GscRawRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
export type Metrics = { clicks: number; impressions: number; ctr: number; position: number };
export type KeyedRow = Metrics & { key: string };

export function toRow(raw: GscRawRow): KeyedRow {
  const keys = raw.keys ?? [];
  return { key: keys.length === 1 ? keys[0] : keys.join('\u241f'), clicks: raw.clicks ?? 0, impressions: raw.impressions ?? 0, ctr: raw.ctr ?? 0, position: raw.position ?? 0 };
}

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

/** How a complete list is put together from the rows Search Console sent. */
export type ListShape = { list: 'keywords' | 'pairs'; sortBy: string; direction?: 'asc' | 'desc'; /** With the figures of an earlier period. */ compared: boolean };
type Classify = (query: string) => BrandClassification;
/** Every retrieved row in the order of the list. Rows that tie keep Google's order: this file is for looking things up, not for ranking. */
export const listOrder = (shape: ListShape, previous: ReadonlyMap<string, KeyedRow>) => orderBy(shape.sortBy, shape.direction, readRow(shape.sortBy, previous, false));
export const listCells = (shape: ListShape, previous: ReadonlyMap<string, KeyedRow>, classify: Classify) => {
  if (shape.list === 'pairs') return (row: KeyedRow): DatasetRow => { const [query, page = ''] = row.key.split('\u241f'); return { query, page, ...metricCells(row), pair: row.key }; };
  return (row: KeyedRow): DatasetRow => { const brand = classify(row.key); return { query: row.key, ...metricCells(row), brand: brandLabel(brand.basis), brand_term: brand.term, ...(shape.compared ? compareCells(row, previous.get(row.key)) : {}) }; };
};
export function completeList(shape: ListShape, current: readonly KeyedRow[], before: readonly KeyedRow[] | null, classify: Classify): DatasetRow[] {
  const previous = new Map((before ?? []).map(row => [row.key, row])); const rows = [...current];
  if (shape.sortBy === 'click_change' && before) rows.push(...lostRows(current, before));
  // Keyword and page pairs are listed as Google sent them.
  if (shape.list !== 'pairs') rows.sort(listOrder(shape, previous));
  return rows.map(listCells(shape, previous, classify));
}
/** Keywords of the earlier period that no longer appear: they have lost all their clicks. */
export const lostRows = (current: readonly KeyedRow[], previous: readonly KeyedRow[]): KeyedRow[] => { const present = new Set(current.map(row => row.key)); return previous.filter(row => !present.has(row.key)).map(row => ({ key: row.key, clicks: 0, impressions: 0, ctr: 0, position: 0 })); };
