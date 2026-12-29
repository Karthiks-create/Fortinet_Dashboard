import { boundedStore, estimateBytes, MB } from '../memory-budget';
import { redis, redisRead, sharedKey, sharedStoreEnabled } from '../shared-store';
import { AhrefsError, ahrefsFree } from './client';
import { pack, toRankRow, unpack, type Device, type RankRow, type Snapshot } from './datasets';

/**
 * Tracked keywords from Rank Tracker (free). A response holds at most 500 rows and has no further pages,
 * so the keywords are retrieved in volume ranges. A full range is split again, and the result is compared
 * with the project's keyword list: an incomplete retrieval is an error, never a shorter report.
 */
const MAX_ROWS = 500; const FIELDS = 'keyword,position,best_position_kind,url,volume,traffic,tags,serp_features,serp_updated';
export const ahrefsProject = () => process.env.AHREFS_PROJECT_ID?.trim() || '4271344';
type Range = { from: number; below: number | null };
const START: Range[] = [{ from: 0, below: 1000 }, { from: 1000, below: null }];
const TTL = 12 * 60 * 60_000;
/** Every tracked keyword from an endpoint that lists them, in volume ranges. */
export async function keywordRows(endpoint: '/rank-tracker/overview' | '/rank-tracker/competitors-overview', select: string, device: Device, date: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = []; for (const range of START) rows.push(...await rangeRows(endpoint, select, device, date, range)); return rows;
}
async function rangeRows(endpoint: '/rank-tracker/overview' | '/rank-tracker/competitors-overview', select: string, device: Device, date: string, range: Range): Promise<Record<string, unknown>[]> {
  const from = { field: 'volume', is: ['gte', range.from] }; const where = range.below === null ? from : { and: [from, { field: 'volume', is: ['lt', range.below] }] };
  const answer = await ahrefsFree(endpoint, { project_id: ahrefsProject(), device, date, select, limit: MAX_ROWS, where: JSON.stringify(where) }) as Record<string, Record<string, unknown>[]> | null; const rows = answer?.[endpoint === '/rank-tracker/overview' ? 'overviews' : 'keywords'];
  if (!Array.isArray(rows)) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'no rows field');
  if (rows.length < MAX_ROWS) return rows;
  const middle = range.below === null ? Math.max(range.from * 4, 10) : Math.floor((range.from + range.below) / 2);
  if (middle <= range.from || middle > 1e9) throw new AhrefsError('incomplete', 'The tracked keywords could not be retrieved completely.', 'range cannot be split');
  return [...await rangeRows(endpoint, select, device, date, { from: range.from, below: middle }), ...await rangeRows(endpoint, select, device, date, { from: middle, below: range.below })];
}

export async function retrieveSnapshot(device: Device, date: string): Promise<Snapshot> {
  const expected = ((await ahrefsFree('/management/project-keywords', { project_id: ahrefsProject() })) as { keywords?: Record<string, unknown>[] } | null)?.keywords;
  if (!Array.isArray(expected)) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'no keyword list');
  const rows = new Map<string, RankRow>();
  for (const raw of await keywordRows('/rank-tracker/overview', FIELDS, device, date)) rows.set(String(raw.keyword).toLowerCase(), toRankRow(raw));
  const missing = [...new Set(expected.map(item => String(item.keyword).toLowerCase()))].filter(keyword => !rows.has(keyword));
  if (missing.length) throw new AhrefsError('incomplete', 'The tracked keywords could not be retrieved completely.', `${missing.length} of ${expected.length} keywords missing`);
  return { date, device, rows: [...rows.values()], retrievedAt: new Date().toISOString(), live: true };
}

type Measured = { retrievedAt?: string; reused?: boolean };
const store = () => boundedStore<Measured>('ahrefs-live-positions', { maxBytes: () => 16 * MB, maxEntries: 8, ttlMs: () => TTL });
const running = new Map<string, Promise<Measured>>();
async function readShared<T>(name: string): Promise<T | null> {
  if (!sharedStoreEnabled()) return null;
  try { const text = await redisRead(['GET', name]) as string | null; return text ? JSON.parse((await unpack(text)).toString('utf8')) as T : null; } catch { return null; }
}
async function writeShared(name: string, value: unknown) {
  if (!sharedStoreEnabled()) return;
  try { await redis(['SET', name, await pack(Buffer.from(JSON.stringify(value))), 'EX', TTL / 1000]); } catch { console.warn('[ahrefs] a measurement could not be kept in shared storage'); }
}
/**
 * A free measurement, reused for twelve hours. A manual refresh asks again, except within a minute. The copy is
 * shared between servers, so that a new server does not have to ask again; without it, Ahrefs is asked.
 */
export async function reuseMeasurement<T extends Measured>(kind: 'positions' | 'competition', device: Device, date: string, refresh: boolean, retrieve: () => Promise<T>): Promise<T> {
  const name = sharedKey('ahrefs', kind, `${ahrefsProject()}-${device}-${date}`);
  const usable = (item: T | null | undefined): T | null => { const age = item ? Date.now() - Date.parse(item.retrievedAt ?? '') : NaN; return item && age < (refresh ? 60_000 : TTL) ? { ...item, reused: true } : null; };
  const known = usable(store().get(name) as T | undefined); if (known) return known;
  let work = running.get(name) as Promise<T> | undefined;
  if (!work) {
    work = (async () => {
      const shared = usable(await readShared<T>(name)); const value = shared ?? await retrieve();
      store().set(name, value, estimateBytes(value)); if (!shared) await writeShared(name, value);
      return value;
    })().finally(() => running.delete(name));
    running.set(name, work);
  }
  return work;
}
export const liveSnapshot = (device: Device, date: string, refresh = false): Promise<Snapshot> => reuseMeasurement('positions', device, date, refresh, () => retrieveSnapshot(device, date));
