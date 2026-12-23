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
const store = () => boundedStore<Snapshot>('ahrefs-live-positions', { maxBytes: () => 16 * MB, maxEntries: 8, ttlMs: () => TTL });
const running = new Map<string, Promise<Snapshot>>();

async function rangeRows(device: Device, date: string, range: Range): Promise<Record<string, unknown>[]> {
  const from = { field: 'volume', is: ['gte', range.from] }; const where = range.below === null ? from : { and: [from, { field: 'volume', is: ['lt', range.below] }] };
  const rows = ((await ahrefsFree('/rank-tracker/overview', { project_id: ahrefsProject(), device, date, select: FIELDS, limit: MAX_ROWS, where: JSON.stringify(where) })) as { overviews?: Record<string, unknown>[] } | null)?.overviews;
  if (!Array.isArray(rows)) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'no rows field');
  if (rows.length < MAX_ROWS) return rows;
  const middle = range.below === null ? Math.max(range.from * 4, 10) : Math.floor((range.from + range.below) / 2);
  if (middle <= range.from || middle > 1e9) throw new AhrefsError('incomplete', 'The tracked keywords could not be retrieved completely.', 'range cannot be split');
  return [...await rangeRows(device, date, { from: range.from, below: middle }), ...await rangeRows(device, date, { from: middle, below: range.below })];
}

export async function retrieveSnapshot(device: Device, date: string): Promise<Snapshot> {
  const expected = ((await ahrefsFree('/management/project-keywords', { project_id: ahrefsProject() })) as { keywords?: Record<string, unknown>[] } | null)?.keywords;
  if (!Array.isArray(expected)) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'no keyword list');
  const rows = new Map<string, RankRow>();
  for (const range of START) for (const raw of await rangeRows(device, date, range)) rows.set(String(raw.keyword).toLowerCase(), toRankRow(raw));
  const missing = [...new Set(expected.map(item => String(item.keyword).toLowerCase()))].filter(keyword => !rows.has(keyword));
  if (missing.length) throw new AhrefsError('incomplete', 'The tracked keywords could not be retrieved completely.', `${missing.length} of ${expected.length} keywords missing`);
  return { date, device, rows: [...rows.values()], retrievedAt: new Date().toISOString(), live: true };
}
/** Shared between servers as well, so that a new server does not have to ask again. A convenience: without it, Ahrefs is asked. */
const sharedName = (device: Device, date: string) => sharedKey('ahrefs', 'positions', `${ahrefsProject()}-${device}-${date}`);
async function readShared(name: string): Promise<Snapshot | null> {
  if (!sharedStoreEnabled()) return null;
  try { const text = await redisRead(['GET', name]) as string | null; return text ? JSON.parse((await unpack(text)).toString('utf8')) as Snapshot : null; } catch { return null; }
}
async function writeShared(name: string, snapshot: Snapshot) {
  if (!sharedStoreEnabled()) return;
  try { await redis(['SET', name, await pack(Buffer.from(JSON.stringify(snapshot))), 'EX', TTL / 1000]); } catch { console.warn('[ahrefs] positions could not be kept in shared storage'); }
}
/** Free positions, reused for twelve hours. A manual refresh asks again, except within a minute. */
export async function liveSnapshot(device: Device, date: string, refresh = false): Promise<Snapshot> {
  const key = `${ahrefsProject()}|${device}|${date}`; const name = sharedName(device, date);
  const usable = (item: Snapshot | null | undefined): Snapshot | null => { const age = item ? Date.now() - Date.parse(item.retrievedAt ?? '') : NaN; return item && age < (refresh ? 60_000 : TTL) ? { ...item, reused: true } : null; };
  const known = usable(store().get(key)); if (known) return known;
  let work = running.get(key);
  if (!work) {
    work = (async () => {
      const shared = usable(await readShared(name)); const snapshot = shared ?? await retrieveSnapshot(device, date);
      store().set(key, snapshot, estimateBytes(snapshot)); if (!shared) await writeShared(name, snapshot);
      return snapshot;
    })().finally(() => running.delete(key));
    running.set(key, work);
  }
  return work;
}
