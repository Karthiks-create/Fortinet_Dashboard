import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants } from 'node:zlib';
import { contextRecord, contextTtlMs, putContextRecord, type StoredContext } from './ai-context-store';
import { datasetParts, datasetTtlMs, getDataset, hasTable, putDataset, tableData, type DatasetParts, type StoredDataset, type TableData } from './ai-dataset-store';
import { redis, redisBatch, redisRead, sharedKey, sharedStoreEnabled, SharedStoreError, type RedisCommand } from './shared-store';

/**
 * Keeps an answer (follow-up context, report for exports, complete datasets) in
 * shared storage, so that the next request can be served by another instance.
 *
 * - Keys contain the owner of the login session, and the owner is checked again
 *   after reading, so an id from another session finds nothing.
 * - Compressed (a 65,000-row dataset takes under 2 MB), split below the store's
 *   request limit, and removed by the store itself after the usual lifetime.
 * - Rows used by several answers of one session are stored once. Complete lists are stored as a description only.
 * - Memory stays the first place to look; without shared storage nothing happens here.
 */
const PART = 3_000_000; // characters; requests to the store may not exceed 10 MB
const INDEX_SECONDS = 24 * 60 * 60; // the longest possible session
const ID = /^[0-9a-f-]{36}$/i;
type SharedDataset = DatasetParts & { parts: number };

const contextKey = (owner: string, id: string) => sharedKey('context', owner, id);
const datasetKey = (owner: string, id: string) => sharedKey('dataset', owner, id);
const tableKey = (owner: string, id: string, part: number) => sharedKey('rows', owner, id, String(part));
const indexKey = (owner: string) => sharedKey('owner', owner);
const seconds = (ms: number) => Math.max(Math.ceil(ms / 1000), 1);

async function pack(value: unknown) {
  return (await promisify(brotliCompress)(Buffer.from(JSON.stringify(value)), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })).toString('base64');
}
async function unpack<T>(text: string) { return JSON.parse((await promisify(brotliDecompress)(Buffer.from(text, 'base64'))).toString('utf8')) as T; }

/** Sends commands in as few requests as the size limit allows. */
async function sendAll(commands: RedisCommand[]) {
  let batch: RedisCommand[] = []; let size = 0; const replies: unknown[] = [];
  const flush = async () => { replies.push(...await redisBatch(batch)); batch = []; size = 0; };
  for (const command of commands) {
    const length = command.reduce<number>((sum, item) => sum + String(item).length, 0);
    if (batch.length && size + length > PART * 2) await flush();
    batch.push(command); size += length;
  }
  await flush();
  return replies;
}

const savedTables = globalThis as typeof globalThis & { __sharedTables?: Map<string, { parts: number; at: number }> };
const known = (savedTables.__sharedTables ??= new Map());

/** Stores the answer, the datasets it shows and those its follow-ups need. Rows come first, so a visible answer is never incomplete. */
export async function shareAnswer(owner: string, contextId: string, datasetIds: readonly string[]) {
  if (!sharedStoreEnabled()) return;
  const context = contextRecord(contextId, owner);
  const ids = new Set([...datasetIds, ...(context?.outcomes.flatMap(outcome => outcome.datasetIds) ?? [])]);
  const datasets = [...ids].map(id => getDataset(id, owner)).filter((item): item is StoredDataset => item !== null);
  const ttl = seconds(datasetTtlMs()); const keys: string[] = []; const rows: RedisCommand[] = []; const records: RedisCommand[] = [];
  const tables = new Map<string, number>();
  for (const [name, entry] of known) if (Date.now() - entry.at > datasetTtlMs()) known.delete(name);
  for (const dataset of datasets) {
    const description = datasetParts(dataset); const { tableId } = description;
    if (!description.list && !tables.has(tableId)) {
      const saved = known.get(`${owner}|${tableId}`);
      const partKeys = (count: number) => Array.from({ length: count }, (_, part) => tableKey(owner, tableId, part));
      // Rows already stored for an earlier answer only get their lifetime extended, unless they have gone.
      const extended = saved ? (await redisBatch(partKeys(saved.parts).map(key => ['EXPIRE', key, ttl]))).every(reply => reply === 1) : false;
      if (extended) tables.set(tableId, saved!.parts);
      else {
        const text = await pack(tableData(dataset)); const parts = Math.max(Math.ceil(text.length / PART), 1);
        for (let part = 0; part < parts; part += 1) rows.push(['SET', tableKey(owner, tableId, part), text.slice(part * PART, (part + 1) * PART), 'EX', ttl]);
        tables.set(tableId, parts); keys.push(...partKeys(parts));
      }
    }
    const record: SharedDataset = { ...description, parts: tables.get(tableId) ?? 0 };
    records.push(['SET', datasetKey(owner, dataset.id), await pack(record), 'EX', ttl]); keys.push(datasetKey(owner, dataset.id));
  }
  if (context) { records.push(['SET', contextKey(owner, contextId), await pack(context), 'EX', seconds(contextTtlMs())]); keys.push(contextKey(owner, contextId)); }
  if (!keys.length) return;
  // The index is written first: signing out can then always find what was stored.
  await redisBatch([['SADD', indexKey(owner), ...keys], ['EXPIRE', indexKey(owner), INDEX_SECONDS]]);
  await sendAll(rows); await sendAll(records);
  for (const [tableId, parts] of tables) known.set(`${owner}|${tableId}`, { parts, at: Date.now() });
}

/** Brings a dataset into this instance's memory when another instance created it. */
export async function loadSharedDataset(id: string, owner: string | null) {
  if (!sharedStoreEnabled() || !owner || !ID.test(id) || getDataset(id, owner)) return;
  const text = await redisRead(['GET', datasetKey(owner, id)]);
  if (typeof text !== 'string') return;
  const { parts, ...description } = await unpack<SharedDataset>(text);
  if (description.meta.owner !== owner || description.id !== id) return;
  if (description.list) { putDataset(description, null); return; }
  let table: TableData | null = null;
  if (!hasTable(description.tableId)) {
    const pieces: string[] = [];
    // One at a time: each piece can be as large as a reply from the store may be.
    for (let part = 0; part < parts; part += 1) { const piece = await redisRead(['GET', tableKey(owner, description.tableId, part)]); if (typeof piece !== 'string') return; pieces.push(piece); }
    table = await unpack<TableData>(pieces.join(''));
  }
  putDataset(description, table);
  known.set(`${owner}|${description.tableId}`, { parts, at: Date.now() });
}

/** Brings the context of an earlier answer into memory; with its datasets when a follow-up question needs them. */
export async function loadSharedContext(id: unknown, owner: string | null, options: { datasets: boolean }) {
  if (!sharedStoreEnabled() || !owner || typeof id !== 'string' || !ID.test(id)) return;
  let context = contextRecord(id, owner);
  if (!context) {
    const text = await redisRead(['GET', contextKey(owner, id)]);
    if (typeof text !== 'string') return;
    context = await unpack<StoredContext>(text);
    if (context.owner !== owner || context.id !== id || context.expires <= Date.now()) return;
    putContextRecord(context);
  }
  if (options.datasets) for (const dataset of new Set(context.outcomes.flatMap(outcome => outcome.datasetIds))) await loadSharedDataset(dataset, owner);
}

/** Removes everything stored for a session that signed out. */
export async function forgetShared(owner: string) {
  if (!sharedStoreEnabled()) return;
  const keys = await redisRead(['SMEMBERS', indexKey(owner)]);
  await redis(['UNLINK', indexKey(owner), ...(Array.isArray(keys) ? keys.map(String) : [])]);
}

/** The answer in hand is still shown when it cannot be stored; only its follow-ups and downloads may then ask to repeat the question. */
export async function shareAnswerSafely(...args: Parameters<typeof shareAnswer>) {
  try { await shareAnswer(...args); } catch (error) { console.error('[shared] an answer could not be stored:', error instanceof SharedStoreError ? error.reason : error instanceof Error ? error.name : 'unknown error'); }
}
