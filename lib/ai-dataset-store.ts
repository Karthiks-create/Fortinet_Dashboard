import crypto from 'node:crypto';
import { boundedStore, envNumber, estimateBytes, MB, stringBytes } from './memory-budget';

/**
 * Server-side store for complete GSC datasets retrieved during an AI
 * interaction. Claude only receives compact summaries; the frontend pages
 * through and downloads the full rows via /api/claude/dataset.
 *
 * - Bound to the login session that created it.
 * - Large tables are kept once, column by column (numbers in typed arrays), and
 *   answers about the same retrieved rows share one copy with their own order.
 * - Limited by size (DATASET_STORE_MAX_MB) and lifetime (DATASET_TTL_MINUTES).
 * - In memory: a restart clears it, and the user is asked to repeat the question.
 * - The complete list behind a short ranking can hold tens of thousands of rows that are rarely opened. It is
 *   kept as a description of how to retrieve it (`source`), and its rows are put together when they are needed.
 */
/** `exportOnly` columns are in CSV downloads but not the on-screen table (they duplicate a display column). */
export type DatasetColumn = { key: string; label: string; type: 'text' | 'integer' | 'percent' | 'position' | 'number'; width?: 'wide' | 'label' | 'narrow' | 'rank'; exportOnly?: boolean; sortKey?: string };
export type DatasetCell = string | number | null;
export type DatasetRow = Record<string, DatasetCell>;
export type DatasetCoverage = { rows: number; gscRequests: number; truncated: boolean; note: string };
/**
 * role: `result` = exactly the records the question asked for (shown first, exported by default);
 * `full` = everything retrieved, kept for follow-ups and offered only as an optional download;
 * `supporting` = other tables that support the answer (e.g. weekly totals).
 */
export type DatasetRole = 'result' | 'full' | 'supporting';
export type DatasetMeta = { owner: string; kind: string; role?: DatasetRole; title: string; range: { start: string; end: string }; columns: DatasetColumn[]; coverage: DatasetCoverage };
/** `rows` builds the row objects on each access; use rowAt/pageDataset/csvChunks for large tables. */
export type StoredDataset = DatasetMeta & { /** Set while the rows are not in memory; loadDatasetRows brings them. */ readonly source?: DatasetSource; readonly id: string; readonly createdAt: number; readonly totalRows: number; readonly rows: DatasetRow[]; rowAt(index: number): DatasetRow; cell(index: number, key: string): DatasetCell };
/** `shared`: identifies the retrieved rows; datasets with the same key and rows (in any order) share one copy. */
export type DatasetInput = DatasetMeta & { rows: DatasetRow[]; shared?: { key: string; rowKey: string } };
/** How the rows of a complete list are retrieved again (lib/gsc-ai-tools.ts); finalized Search Console data does not change. */
export type DatasetSource = Record<string, unknown> & { list: string };
export type DatasetDescriptor = Omit<DatasetMeta, 'owner'> & { id: string; totalRows: number; preview: DatasetRow[] };

export const EXPIRED_MESSAGE = 'This report has expired. Ask the question again to refresh it.';
export class DatasetTooLargeError extends Error { constructor() { super('This report is too large to prepare. Please choose a shorter period or add a filter.'); this.name = 'DatasetTooLargeError'; } }

// ---------------------------------------------------------------- compact tables

type Column = { get(index: number): DatasetCell; bytes: number };

function buildColumn(rows: readonly DatasetRow[], key: string): Column {
  if (rows.every(row => typeof row[key] === 'number' || row[key] == null)) {
    // NaN marks an empty cell; GSC figures are never NaN.
    const numbers = new Float64Array(rows.length);
    rows.forEach((row, index) => { numbers[index] = (row[key] as number | null | undefined) ?? NaN; });
    return { get: index => Number.isNaN(numbers[index]) ? null : numbers[index], bytes: numbers.byteLength };
  }
  const distinct = new Map<DatasetCell, number>();
  for (const row of rows) { const value = row[key] ?? null; if (!distinct.has(value)) distinct.set(value, distinct.size); if (distinct.size > 255) break; }
  if (distinct.size <= 255) {
    const values = [...distinct.keys()]; const codes = new Uint8Array(rows.length);
    rows.forEach((row, index) => { codes[index] = distinct.get(row[key] ?? null)!; });
    return { get: index => values[codes[index]], bytes: codes.byteLength + estimateBytes(values) };
  }
  const values = rows.map(row => row[key] ?? null);
  return { get: index => values[index], bytes: values.reduce<number>((sum, value) => sum + 8 + (typeof value === 'string' ? stringBytes(value) : 16), 0) };
}

class CompactTable {
  readonly keys: string[]; readonly length: number; readonly bytes: number;
  private readonly columns = new Map<string, Column>();
  constructor(rows: readonly DatasetRow[], readonly id: string = crypto.randomUUID()) {
    const keys = new Set<string>();
    for (const row of rows) for (const key in row) keys.add(key);
    this.keys = [...keys]; this.length = rows.length;
    for (const key of this.keys) this.columns.set(key, buildColumn(rows, key));
    this.bytes = [...this.columns.values()].reduce((sum, column) => sum + column.bytes, 256);
  }
  cell(index: number, key: string): DatasetCell { return this.columns.get(key)?.get(index) ?? null; }
}

class DatasetRecord implements StoredDataset {
  readonly id: string; readonly createdAt: number;
  readonly owner: string; readonly kind: string; readonly role?: DatasetRole; readonly title: string;
  readonly range: { start: string; end: string }; readonly columns: DatasetColumn[]; readonly coverage: DatasetCoverage;
  readonly #table: CompactTable; readonly #order: Uint32Array | null;
  constructor(meta: DatasetMeta, table: CompactTable, order: Uint32Array | null, id: string = crypto.randomUUID(), createdAt = Date.now()) {
    this.id = id; this.createdAt = createdAt;
    this.owner = meta.owner; this.kind = meta.kind; this.role = meta.role; this.title = meta.title; this.range = meta.range; this.columns = meta.columns; this.coverage = meta.coverage;
    this.#table = table; this.#order = order;
  }
  get table() { return this.#table; }
  get order() { return this.#order; }
  get totalRows() { return this.#table.length; }
  cell(index: number, key: string) { return this.#table.cell(this.#order ? this.#order[index] : index, key); }
  rowAt(index: number) { const row: DatasetRow = {}; for (const key of this.#table.keys) row[key] = this.cell(index, key); return row; }
  get rows() { return Array.from({ length: this.totalRows }, (_, index) => this.rowAt(index)); }
}

/** A complete list without its rows: the description, the number of rows and the first ones as a preview. */
class ListRecord implements StoredDataset {
  readonly owner: string; readonly kind: string; readonly role?: DatasetRole; readonly title: string;
  readonly range: { start: string; end: string }; readonly columns: DatasetColumn[]; readonly coverage: DatasetCoverage;
  constructor(readonly meta: DatasetMeta, readonly source: DatasetSource, readonly totalRows: number, readonly preview: DatasetRow[], readonly id: string = crypto.randomUUID(), readonly createdAt = Date.now()) {
    this.owner = meta.owner; this.kind = meta.kind; this.role = meta.role; this.title = meta.title; this.range = meta.range; this.columns = meta.columns; this.coverage = meta.coverage;
  }
  private absent(): never { throw new Error('The rows of this list have to be loaded first.'); }
  get rows(): DatasetRow[] { return this.absent(); }
  rowAt(index: number) { return this.preview[index] ?? this.absent(); }
  cell(index: number, key: string) { return this.rowAt(index)[key] ?? null; }
}

/** Position of each row in an existing table holding the same rows, or null when they are not the same. */
function orderIn(table: CompactTable, rows: readonly DatasetRow[], rowKey: string): Uint32Array | null {
  if (table.length !== rows.length) return null;
  const positions = new Map<DatasetCell, number>();
  for (let index = 0; index < table.length; index += 1) positions.set(table.cell(index, rowKey), index);
  const order = new Uint32Array(rows.length);
  for (let index = 0; index < rows.length; index += 1) { const at = positions.get(rows[index][rowKey] ?? null); if (at === undefined) return null; order[index] = at; }
  return positions.size === rows.length ? order : null;
}

// ---------------------------------------------------------------- store

export const datasetTtlMs = () => envNumber('DATASET_TTL_MINUTES', 60, 1, 720) * 60_000;
// A Cloudflare Worker has 128 MB in all.
const onWorkers = () => (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent === 'Cloudflare-Workers';
const store = () => boundedStore<StoredDataset>('datasets', { maxBytes: () => envNumber('DATASET_STORE_MAX_MB', onWorkers() ? 24 : process.env.VERCEL ? 256 : 512, 1, 8192) * MB, maxEntries: 1000, ttlMs: datasetTtlMs });
const globalTables = globalThis as typeof globalThis & { __datasetTables?: Map<string, WeakRef<CompactTable>> };
const tables = (globalTables.__datasetTables ??= new Map());

export function saveDataset({ rows, shared, ...meta }: DatasetInput): StoredDataset {
  for (const [key, reference] of tables) if (!reference.deref()) tables.delete(key);
  const known = shared ? tables.get(shared.key)?.deref() : undefined;
  const order = known ? orderIn(known, rows, shared!.rowKey) : null;
  const table = known && order ? known : new CompactTable(rows);
  // Rows that do not match the known table (never expected) simply keep their own copy.
  const isShared = Boolean(shared && (!known || order));
  const dataset = new DatasetRecord(meta, table, order);
  const own = 1024 + estimateBytes(meta) + (order?.byteLength ?? 0);
  const stored = store().set(dataset.id, dataset, isShared ? own : own + table.bytes, isShared ? { shared: { key: shared!.key, bytes: table.bytes } } : {});
  if (!stored) throw new DatasetTooLargeError();
  if (shared && !known) tables.set(shared.key, new WeakRef(table));
  return dataset;
}

/** Keeps a complete list as its description only. `preview`: its first rows, in its own order. */
export function saveList({ source, totalRows, preview, ...meta }: DatasetMeta & { source: DatasetSource; totalRows: number; preview: DatasetRow[] }): StoredDataset {
  const list = new ListRecord(meta, source, totalRows, preview);
  if (!store().set(list.id, list, 1024 + estimateBytes(meta) + estimateBytes(source) + estimateBytes(preview))) throw new DatasetTooLargeError();
  return list;
}
/** Replaces the description by the rows, for the pages and downloads that follow. */
export function fillList(list: StoredDataset, rows: DatasetRow[]): StoredDataset {
  const { meta, id, createdAt } = list as ListRecord; const table = new CompactTable(rows);
  const filled = new DatasetRecord(meta, table, null, id, createdAt);
  // A list too large to keep is still answered this time.
  store().set(id, filled, 1024 + estimateBytes(meta) + table.bytes);
  return filled;
}

// ---------------------------------------------------------------- shared storage

/** A dataset without its rows, which are stored once per table (`tableId`), column by column. */
export type DatasetParts = { meta: DatasetMeta; id: string; createdAt: number; tableId: string; order: string | null; list?: { source: DatasetSource; totalRows: number; preview: DatasetRow[] } };
export type TableData = { length: number; columns: Record<string, DatasetCell[]> };

export function datasetParts(dataset: StoredDataset): DatasetParts {
  if (dataset instanceof ListRecord) { const { meta, id, createdAt, source, totalRows, preview } = dataset; return { meta, id, createdAt, tableId: '', order: null, list: { source, totalRows, preview } }; }
  const { table, order, owner, kind, role, title, range, columns, coverage, id, createdAt } = dataset as DatasetRecord;
  return { meta: { owner, kind, role, title, range, columns, coverage }, id, createdAt, tableId: table.id, order: order ? Buffer.from(order.buffer, order.byteOffset, order.byteLength).toString('base64') : null };
}
export function tableData(dataset: StoredDataset): TableData {
  const { table } = dataset as DatasetRecord;
  return { length: table.length, columns: Object.fromEntries(table.keys.map(key => [key, Array.from({ length: table.length }, (_, index) => table.cell(index, key))])) };
}
const sharedTable = (id: string) => tables.get(`shared|${id}`)?.deref();
export const hasTable = (id: string) => sharedTable(id) !== undefined;
/** Puts a dataset read from shared storage into memory, under its original id. */
export function putDataset({ meta, id, createdAt, tableId, order, list }: DatasetParts, data: TableData | null) {
  if (list) { if (!store().set(id, new ListRecord(meta, list.source, list.totalRows, list.preview, id, createdAt), 1024 + estimateBytes(meta) + estimateBytes(list))) throw new DatasetTooLargeError(); return; }
  const keys = data ? Object.keys(data.columns) : [];
  const table = sharedTable(tableId) ?? (data ? new CompactTable(Array.from({ length: data.length }, (_, index) => Object.fromEntries(keys.map(key => [key, data.columns[key][index]]))), tableId) : null);
  if (!table) return;
  const bytes = order ? Buffer.from(order, 'base64') : null;
  const positions = bytes ? new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) : null;
  const key = `shared|${tableId}`;
  if (!store().set(id, new DatasetRecord(meta, table, positions, id, createdAt), 1024 + estimateBytes(meta) + (positions?.byteLength ?? 0), { shared: { key, bytes: table.bytes } })) throw new DatasetTooLargeError();
  tables.set(key, new WeakRef(table));
}

/** Returns a dataset only to the login session that created it. */
export function getDataset(id: string, owner: string | null, options: { extend?: boolean } = {}) {
  const dataset = store().get(id, options);
  return dataset && owner && dataset.owner === owner ? dataset : null;
}

/** Keeps a dataset from being evicted while it is being downloaded. */
export const leaseDataset = (id: string) => store().lease(id);
export const deleteDatasetsOf = (owner: string) => store().deleteWhere(dataset => dataset.owner === owner);

export function describeDataset(dataset: StoredDataset, previewRows = 25): DatasetDescriptor {
  const { id, kind, role, title, range, columns, coverage, totalRows } = dataset;
  return { id, kind, role, title, range, columns, coverage, totalRows, preview: Array.from({ length: Math.min(previewRows, totalRows) }, (_, index) => dataset.rowAt(index)) };
}

export function pageDataset(dataset: StoredDataset, offset: number, limit: number, sortKey?: string, direction: 'asc' | 'desc' = 'desc') {
  const safeOffset = Math.max(0, Math.floor(offset) || 0);
  const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 25), 500);
  const total = dataset.totalRows;
  let order: number[] | null = null;
  if (sortKey && dataset.columns.some(column => column.key === sortKey)) {
    const factor = direction === 'asc' ? 1 : -1;
    const values = Array.from({ length: total }, (_, index) => dataset.cell(index, sortKey));
    order = values.map((_, index) => index).sort((a, b) => {
      const left = values[a]; const right = values[b];
      if (left === right) return 0; if (left === null) return 1; if (right === null) return -1;
      return (left > right ? 1 : -1) * factor;
    });
  }
  const rows: DatasetRow[] = [];
  for (let index = safeOffset; index < Math.min(safeOffset + safeLimit, total); index += 1) rows.push(dataset.rowAt(order ? order[index] : index));
  return { totalRows: total, offset: safeOffset, limit: safeLimit, rows };
}

function csvCell(value: DatasetCell) {
  if (value === null) return '';
  const text = String(value);
  // Neutralize spreadsheet formula injection from query/page strings.
  const safe = /^[=+\-@\t\r]/.test(text) && typeof value === 'string' ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The CSV in pieces, so a large download never needs the whole file in memory. */
export function* csvChunks(dataset: StoredDataset, rowsPerChunk = 2000): Generator<string> {
  yield dataset.columns.map(column => csvCell(column.label)).join(',');
  for (let start = 0; start < dataset.totalRows; start += rowsPerChunk) {
    let chunk = '';
    for (let index = start; index < Math.min(start + rowsPerChunk, dataset.totalRows); index += 1) chunk += `\r\n${dataset.columns.map(column => csvCell(dataset.cell(index, column.key))).join(',')}`;
    yield chunk;
  }
}

export function datasetToCsv(dataset: StoredDataset) { return [...csvChunks(dataset)].join(''); }

export function clearDatasetsForTests() { store().clear(); tables.clear(); }
