import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants } from 'node:zlib';
import { ahrefsFreeRequestsEnabled, ahrefsSynthetic } from '../provider-access';
import { redis, redisBatch, redisRead, sharedKey, sharedStoreEnabled } from '../shared-store';
import { REFRESHABLE_ENDPOINTS, type Params } from './catalog';
import { syntheticData } from './fixtures';
import { liveSnapshot } from './rankings';

/**
 * The Ahrefs data the reports are built from: the datasets that were already retrieved, plus today's
 * free Rank Tracker positions when live requests are enabled. The files stay outside Git
 * (data/fortinet/ahrefs). Hosted servers have no such files and read a copy from shared storage, which
 * only `npm run ahrefs -- datasets upload` creates. Every file is checked against its checksum.
 */
export type Device = 'desktop' | 'mobile';
export type RankRow = { keyword: string; /** Best placement of the site, of any kind; null when it was not found. */ position: number | null; kind: string | null; url: string | null; volume: number | null; traffic: number | null; tags: string[]; aiOverview: boolean; measured: string | null };
export type Snapshot = { /** Requested date; the rows say when each keyword was really measured. */ date: string; device: Device; rows: RankRow[]; retrievedAt?: string; /** Retrieved from Rank Tracker by this server, instead of read from a stored file. */ live?: boolean; /** A live measurement that an earlier view had already retrieved. */ reused?: boolean };
export type ShareRow = { competitor: string; aiOverviews: number | null; snippets: number | null; top3: number | null; top10: number | null; notRanked: number | null };
export type Purchased = { endpoint: string; params: Params; country: string; date: string | null; dateCompared: string | null; retrievedAt: string; data: Record<string, unknown> };
export type AhrefsData = { synthetic: boolean; snapshots: Snapshot[]; shares: { date: string; device: Device; rows: ShareRow[]; retrievedAt?: string }[]; purchased: Purchased[]; /** What a report was built from; filled while it is built. */ used?: { at?: string; live?: 'live' | 'cache' }[] };

export class AhrefsDataError extends Error { constructor(readonly detail: string) { super('Ahrefs data is not available right now.'); this.name = 'AhrefsDataError'; } }

export type InventoryFile = { file: string; bytes: number; sha256: string; [key: string]: unknown };
export type Inventory = { spentUnits: number; files: InventoryFile[] };
export const datasetDirectory = () => process.env.AHREFS_DATA_DIR || path.join(process.cwd(), 'data', 'fortinet', 'ahrefs');
const inventoryKey = () => sharedKey('ahrefs', 'data', 'inventory'); const fileKey = (sha256: string) => sharedKey('ahrefs', 'data', sha256); const refreshedKey = (endpoint: string) => sharedKey('ahrefs', 'data', 'refreshed', endpoint.split('/').pop()!);
const sha = (body: Buffer) => createHash('sha256').update(body).digest('hex');
export const pack = async (body: Buffer) => (await promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })).toString('base64');
export const unpack = (text: string) => promisify(brotliDecompress)(Buffer.from(text, 'base64'));

export function parseInventory(text: string): Inventory {
  let value: Inventory; try { value = JSON.parse(text) as Inventory; } catch { throw new AhrefsDataError('inventory is not valid JSON'); }
  const valid = Array.isArray(value.files) && value.files.length > 0 && Number.isInteger(value.spentUnits) && value.files.every(item => typeof item.file === 'string' && /^[\w-][\w./-]*\.json$/.test(item.file) && !item.file.includes('..') && /^[a-f0-9]{64}$/.test(item.sha256) && Number.isInteger(item.bytes));
  if (!valid || new Set(value.files.map(item => item.file)).size !== value.files.length) throw new AhrefsDataError('inventory is incomplete');
  return value;
}
/** All files with their contents. One missing or changed file stops the import: half a dataset would give wrong reports. */
export async function readDatasets(includeFile: (file: string) => boolean = () => true): Promise<{ inventory: Inventory; files: Map<string, unknown>; bodies: Map<string, Buffer>; from: 'files' | 'shared storage' }> {
  const directory = datasetDirectory(); const local = await fs.readFile(path.join(directory, 'inventory.json'), 'utf8').catch(() => null);
  const shared = local === null && sharedStoreEnabled() ? await redisRead(['GET', inventoryKey()]) as string | null : null;
  if (local === null && shared === null) throw new AhrefsDataError('no datasets found');
  const inventory = parseInventory((local ?? shared)!); const bodies = new Map<string, Buffer>();
  const selected = inventory.files.filter(item => includeFile(item.file));
  await Promise.all(selected.map(async item => {
    const body = local !== null ? await fs.readFile(path.join(directory, item.file)).catch(() => null) : await redisRead(['GET', fileKey(item.sha256)]).then(text => (text ? unpack(text as string) : null));
    if (!body) throw new AhrefsDataError(`${item.file} is missing`);
    if (body.length !== item.bytes || sha(body) !== item.sha256) throw new AhrefsDataError(`${item.file} differs from its checksum`);
    bodies.set(item.file, body);
  }));
  return { inventory, bodies, files: new Map([...bodies].map(([file, body]) => [file, JSON.parse(body.toString('utf8')) as unknown])), from: local !== null ? 'files' : 'shared storage' };
}
/** Search Console figures kept for a comparison. No report uses them, and the privacy policy allows no lasting copy. */
const LOCAL_ONLY = /^gsc-comparison\//;
/** Copies the verified files to shared storage. The inventory comes last, so readers never see half a copy. */
export async function uploadDatasets() {
  const { inventory: complete, bodies } = await readDatasets(); let bytes = 0; const inventory = { ...complete, files: complete.files.filter(item => !LOCAL_ONLY.test(item.file)) };
  for (const item of inventory.files) { const text = await pack(bodies.get(item.file)!); bytes += text.length; await redis(['SET', fileKey(item.sha256), text]); }
  await redis(['SET', inventoryKey(), JSON.stringify(inventory)]);
  return { files: inventory.files.length, bytes };
}

const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null; const str = (value: unknown) => typeof value === 'string' && value ? value : null;
export function toRankRow(raw: Record<string, unknown>): RankRow {
  const position = num(raw.position);
  return { keyword: String(raw.keyword ?? ''), position, kind: position === null ? null : str(raw.best_position_kind) ?? 'organic', url: position === null ? null : str(raw.url), volume: num(raw.volume), traffic: num(raw.traffic), tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [], aiOverview: Array.isArray(raw.serp_features) && raw.serp_features.includes('ai_overview'), measured: str(raw.serp_updated)?.slice(0, 10) ?? null };
}

async function fromDatasets(selection: { report: string; device: Device }): Promise<AhrefsData> {
  if (selection.report === '__all__') {
    const { files } = await readDatasets(); const data: AhrefsData = { synthetic: false, snapshots: [], shares: [], purchased: [] };
    return assembleDatasets(files, data);
  }
  const tracked = !['citation', 'backlinks', 'organic-estimate', 'search', 'aio-competitions'].includes(selection.report);
  const includeFile = (file: string) => tracked
    ? (file.startsWith(`rank-tracker/rankings-`) && file.endsWith(`-${selection.device}.json`)) || (selection.report === 'overall' && file.startsWith('site-explorer-') && file.includes('/10-'))
    : file.startsWith('site-explorer-');
  const { files } = await readDatasets(includeFile); const data: AhrefsData = { synthetic: false, snapshots: [], shares: [], purchased: [] };
  return assembleDatasets(files, data);
}
async function assembleDatasets(files: Map<string, unknown>, data: AhrefsData): Promise<AhrefsData> {
  for (const [file, content] of files) {
    const { meta, data: rows } = content as { meta?: Record<string, string>; data?: unknown }; if (!meta || !rows) continue;
    const list = rows as Record<string, unknown>[]; const device = meta.device as Device;
    if (file.startsWith('rank-tracker/rankings-')) data.snapshots.push({ date: meta.date, device, retrievedAt: meta.retrievedAt, rows: list.map(toRankRow) });
    else if (file.startsWith('rank-tracker/share-of-voice-')) data.shares.push({ date: meta.date, device, retrievedAt: meta.retrievedAt, rows: list.map(row => ({ competitor: String(row.competitor), aiOverviews: num(row.ai_overview_count), snippets: num(row.featured_snippet_count), top3: num(row.pos_1_3), top10: row.pos_1_3 === null || row.pos_4_10 === null ? null : Number(row.pos_1_3) + Number(row.pos_4_10), notRanked: num(row.pos_no_rank) })) });
    else if (file.startsWith('site-explorer-')) data.purchased.push({ endpoint: meta.endpoint, params: meta.params as unknown as Params, country: meta.country ?? 'Worldwide', date: meta.date ?? null, dateCompared: meta.dateCompared ?? null, retrievedAt: meta.retrievedAt, data: rows as Record<string, unknown> });
  }
  if (sharedStoreEnabled()) { const [bought, kept] = await Promise.all([refreshedData(), keptSnapshots()]); data.purchased.push(...bought); data.snapshots.push(...kept.filter(item => !data.snapshots.some(known => known.device === item.device && known.date === item.date))); }
  data.snapshots.sort((a, b) => a.date.localeCompare(b.date));
  return data;
}
/** Results of confirmed paid refreshes: the newest copy for each kind of request. */
export async function refreshedData(): Promise<Purchased[]> {
  const values = await redisBatch(REFRESHABLE_ENDPOINTS.map(endpoint => ['GET', refreshedKey(endpoint)]));
  return Promise.all(values.filter((text): text is string => typeof text === 'string').map(async text => JSON.parse((await unpack(text)).toString('utf8')) as Purchased));
}
export async function storeRefreshed(item: Purchased) { await redis(['SET', refreshedKey(item.endpoint), await pack(Buffer.from(JSON.stringify(item)))]); cached = null; }

/** Weekly positions stored by the scheduled job, so that the history grows. They stay until they are removed by an administrator. */
const keptIndex = () => sharedKey('ahrefs', 'kept-positions'); const keptKey = (id: string) => sharedKey('ahrefs', 'kept-positions', id);
export async function keepSnapshot({ date, device, rows, retrievedAt }: Snapshot) {
  const id = `${device}-${date}`; await redis(['SET', keptKey(id), await pack(Buffer.from(JSON.stringify({ date, device, rows, retrievedAt })))]); await redis(['SADD', keptIndex(), id]); cached = null;
}
async function keptSnapshots(): Promise<Snapshot[]> {
  const ids = (await redisRead(['SMEMBERS', keptIndex()]) as string[] | null) ?? []; if (!ids.length) return [];
  const values = await redisBatch(ids.map(id => ['GET', keptKey(id)]));
  return Promise.all(values.filter((text): text is string => typeof text === 'string').map(async text => JSON.parse((await unpack(text)).toString('utf8')) as Snapshot));
}

let cached: { key: string; expires: number; data: Promise<AhrefsData> } | null = null;
export function resetAhrefsData() { cached = null; }
/** The data for the reports, kept in memory for ten minutes. */
export async function ahrefsData(selection: { report: string; device: Device } = { report: '__all__', device: 'desktop' }): Promise<AhrefsData> {
  if (ahrefsSynthetic()) return syntheticData();
  const key = `${datasetDirectory()}:${selection.report}:${selection.device}`;
  if (!cached || cached.key !== key || cached.expires < Date.now()) {
    const entry = { key, expires: Date.now() + 10 * 60_000, data: fromDatasets(selection) }; cached = entry;
    entry.data.catch(() => { if (cached === entry) cached = null; });
  }
  return cached.data;
}
/**
 * Adds the positions for the end of the period (at most today) when free live requests are enabled and the
 * stored files do not reach that far. The stored measurements are used when that fails.
 */
export async function withLivePositions(data: AhrefsData, device: Device, end: string, refresh = false): Promise<{ data: AhrefsData; problem?: string }> {
  const today = new Date().toISOString().slice(0, 10);
  if (data.synthetic || !ahrefsFreeRequestsEnabled()) return { data };
  const wanted = end < today ? end : today; const stored = data.snapshots.filter(item => item.device === device && item.rows.some(row => row.position !== null)).at(-1)?.date;
  if (wanted < today && stored && stored >= wanted) return { data };
  try { const live = await liveSnapshot(device, wanted, refresh); return { data: { ...data, snapshots: [...data.snapshots.filter(item => item.device !== device || item.date !== live.date), live].sort((a, b) => a.date.localeCompare(b.date)) } }; }
  catch (error) { console.error(`[ahrefs] live positions: ${error instanceof Error ? error.message : 'failed'}`); return { data, problem: 'Positions are from the most recent measurement available.' }; }
}
