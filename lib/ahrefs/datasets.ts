import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants } from 'node:zlib';
import { ahrefsFreeRequestsEnabled, ahrefsSynthetic } from '../provider-access';
import { redis, redisBatch, redisRead, sharedKey, sharedStoreEnabled } from '../shared-store';
import type { Params } from './catalog';
import { liveCompetition } from './competition';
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
export type ShareRow = { competitor: string; aiOverviews: number | null; snippets: number | null; top3: number | null; top10: number | null; notRanked: number | null; /** Share of the estimated Google visits of all tracked keywords, in percent. */ shareOfVoice: number | null; shareOfValue: number | null; averagePosition: number | null; visits: number | null };
/** A website found for the tracked keywords, whether or not it is set up as a competitor. */
export type DomainRow = { domain: string; shareOfVoice: number | null; visits: number | null; keywords: number | null };
/** A tracked keyword for which a competitor has a placement. */
export type RivalKeyword = { keyword: string; volume: number | null; own: { position: number | null; kind: string | null; url: string | null }; rival: { name: string; position: number; kind: string; url: string | null } };
export type Competition = { date: string; device: Device; rows: ShareRow[]; domains?: DomainRow[]; keywords?: RivalKeyword[]; retrievedAt?: string; live?: boolean; reused?: boolean };
export type Purchased = { endpoint: string; params: Params; country: string; date: string | null; dateCompared: string | null; retrievedAt: string; data: Record<string, unknown> };
export type AhrefsData = { synthetic: boolean; snapshots: Snapshot[]; shares: Competition[]; purchased: Purchased[]; /** What a report was built from; filled while it is built. */ used?: { at?: string; live?: 'live' | 'cache' }[] };

export class AhrefsDataError extends Error { constructor(readonly detail: string) { super('Ahrefs data is not available right now.'); this.name = 'AhrefsDataError'; } }

export type InventoryFile = { file: string; bytes: number; sha256: string; [key: string]: unknown };
export type Inventory = { spentUnits: number; files: InventoryFile[] };
export const datasetDirectory = () => process.env.AHREFS_DATA_DIR || path.join(process.cwd(), 'data', 'fortinet', 'ahrefs');
const inventoryKey = () => sharedKey('ahrefs', 'data', 'inventory'); const fileKey = (sha256: string) => sharedKey('ahrefs', 'data', sha256);
const sha = (body: Buffer) => createHash('sha256').update(body).digest('hex');
export const pack = async (body: Buffer) => (await promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })).toString('base64');
export const unpack = (text: string) => promisify(brotliDecompress)(Buffer.from(text, 'base64'));

export function parseInventory(text: string): Inventory {
  let value: Inventory; try { value = JSON.parse(text) as Inventory; } catch { throw new AhrefsDataError('inventory is not valid JSON'); }
  const valid = Array.isArray(value.files) && value.files.length > 0 && Number.isInteger(value.spentUnits) && value.files.every(item => typeof item.file === 'string' && /^[\w-][\w./-]*\.json$/.test(item.file) && !item.file.includes('..') && /^[a-f0-9]{64}$/.test(item.sha256) && Number.isInteger(item.bytes));
  if (!valid || new Set(value.files.map(item => item.file)).size !== value.files.length) throw new AhrefsDataError('inventory is incomplete');
  return value;
}
const FILES_PER_REQUEST = 8;
/** Reading is free and changes nothing, so a failed request is repeated once. */
const readTexts = (names: string[]) => { const commands = names.map(name => ['GET', name]); return redisBatch(commands).catch(() => redisBatch(commands)); };
/** All files with their contents. One missing or changed file stops the import: half a dataset would give wrong reports. */
export async function readDatasets(includeFile: (file: string) => boolean = () => true): Promise<{ inventory: Inventory; files: Map<string, unknown>; bodies: Map<string, Buffer>; from: 'files' | 'shared storage' }> {
  const directory = datasetDirectory(); const local = await fs.readFile(path.join(directory, 'inventory.json'), 'utf8').catch(() => null);
  const shared = local === null && sharedStoreEnabled() ? await redisRead(['GET', inventoryKey()]) as string | null : null;
  if (local === null && shared === null) throw new AhrefsDataError('no datasets found');
  const inventory = parseInventory((local ?? shared)!); const bodies = new Map<string, Buffer>();
  const selected = inventory.files.filter(item => includeFile(item.file));
  // Several files per request: Cloudflare allows 50 requests for one answer, and there are about as many files.
  const copies = local !== null ? null : (await Promise.all(Array.from({ length: Math.ceil(selected.length / FILES_PER_REQUEST) }, (_, part) => readTexts(selected.slice(part * FILES_PER_REQUEST, (part + 1) * FILES_PER_REQUEST).map(item => fileKey(item.sha256)))))).flat();
  await Promise.all(selected.map(async (item, index) => {
    const body = copies === null ? await fs.readFile(path.join(directory, item.file)).catch(() => null) : typeof copies[index] === 'string' ? await unpack(copies[index] as string) : null;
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

export function toShareRow(raw: Record<string, unknown>): ShareRow {
  return { competitor: String(raw.competitor ?? '').replace(/\/$/, ''), aiOverviews: num(raw.ai_overview_count), snippets: num(raw.featured_snippet_count), top3: num(raw.pos_1_3), top10: num(raw.pos_1_3) === null || num(raw.pos_4_10) === null ? null : Number(raw.pos_1_3) + Number(raw.pos_4_10), notRanked: num(raw.pos_no_rank), shareOfVoice: num(raw.share_of_voice), shareOfValue: num(raw.share_of_traffic_value), averagePosition: num(raw.average_position), visits: num(raw.traffic) };
}

/** Reports about competitors, from Rank Tracker; and those from Site Explorer. All others use the tracked positions. */
const COMPETITION = ['aio-competitions', 'share-of-voice']; const ESTIMATES = ['citation', 'backlinks', 'organic-estimate', 'search', 'new-content'];
export const usesPositions = (report: string) => !COMPETITION.includes(report) && !ESTIMATES.includes(report); export const usesCompetition = (report: string) => COMPETITION.includes(report);
/** The stored files a report reads. A kind of file that no report asks for would silently leave its report empty. */
export function needsFile(report: string, device: Device, file: string): boolean {
  if (usesCompetition(report)) return /^rank-tracker\/(?:share-of-voice|competition)-/.test(file) && file.endsWith(`-${device}.json`);
  if (!usesPositions(report)) return file.startsWith('site-explorer-');
  if ((report === 'aio' || report === 'insights') && file.startsWith('rank-tracker/competition-') && file.endsWith(`-${device}.json`)) return true;
  return (file.startsWith('rank-tracker/rankings-') && file.endsWith(`-${device}.json`)) || (report === 'overall' && file.startsWith('site-explorer-') && file.includes('/10-'));
}
async function fromDatasets(selection: { report: string; device: Device }): Promise<AhrefsData> {
  if (selection.report === '__all__') {
    const { files } = await readDatasets(); const data: AhrefsData = { synthetic: false, snapshots: [], shares: [], purchased: [] };
    return assembleDatasets(files, data);
  }
  const { files } = await readDatasets(file => needsFile(selection.report, selection.device, file)); const data: AhrefsData = { synthetic: false, snapshots: [], shares: [], purchased: [] };
  return assembleDatasets(files, data);
}
async function assembleDatasets(files: Map<string, unknown>, data: AhrefsData): Promise<AhrefsData> {
  for (const [file, content] of files) {
    const { meta, data: rows } = content as { meta?: Record<string, string>; data?: unknown }; if (!meta || !rows) continue;
    const list = rows as Record<string, unknown>[]; const device = meta.device as Device;
    if (file.startsWith('rank-tracker/rankings-')) data.snapshots.push({ date: meta.date, device, retrievedAt: meta.retrievedAt, rows: list.map(toRankRow) });
    else if (file.startsWith('rank-tracker/share-of-voice-')) data.shares.push({ date: meta.date, device, retrievedAt: meta.retrievedAt, rows: list.map(toShareRow) });
    else if (file.startsWith('rank-tracker/competition-')) data.shares.push({ ...(rows as Competition), date: meta.date, device, retrievedAt: meta.retrievedAt });
    else if (file.startsWith('site-explorer-')) data.purchased.push({ endpoint: meta.endpoint, params: meta.params as unknown as Params, country: meta.country ?? 'Worldwide', date: meta.date ?? null, dateCompared: meta.dateCompared ?? null, retrievedAt: meta.retrievedAt, data: rows as Record<string, unknown> });
  }
  if (sharedStoreEnabled()) {
    const [bought, positions, competition] = await Promise.all([refreshedData(), kept<Snapshot>('positions'), kept<Competition>('competition')]); data.purchased.push(...bought);
    data.snapshots.push(...positions.filter(item => !data.snapshots.some(known => known.device === item.device && known.date === item.date))); data.shares.push(...competition.filter(item => !data.shares.some(known => known.device === item.device && known.date === item.date)));
  }
  data.snapshots.sort((a, b) => a.date.localeCompare(b.date)); data.shares.sort((a, b) => a.date.localeCompare(b.date)); data.purchased = joinMonths(data.purchased);
  return data;
}
/** The rows of a history by month; they are the only list in it. */
const monthList = (item: Purchased) => { const field = /-history$/.test(item.endpoint) ? Object.keys(item.data).find(name => Array.isArray(item.data[name])) : undefined; return field ? { field, rows: item.data[field] as Record<string, unknown>[] } : null; };
/** A refresh brings only the newest months of a history. They replace the same months retrieved before, and the earlier months stay. */
export function joinMonths(items: Purchased[]): Purchased[] {
  const joined: Purchased[] = [];
  for (const item of [...items].sort((a, b) => a.retrievedAt.localeCompare(b.retrievedAt))) {
    const list = monthList(item); const at = list ? joined.findIndex(known => known.endpoint === item.endpoint && known.country === item.country) : -1; if (!list || at < 0) { joined.push(item); continue; }
    const month = (row: Record<string, unknown>) => String(row.date).slice(0, 7); const known = new Map(monthList(joined[at])!.rows.map(row => [month(row), row])); for (const row of list.rows) known.set(month(row), row);
    joined[at] = { ...item, data: { ...item.data, [list.field]: [...known.values()].sort((a, b) => month(a).localeCompare(month(b))) } };
  }
  return joined;
}

/** Ahrefs sets no fixed limit in its general terms; two years cover every comparison the reports make. */
const KEEP_SECONDS = 730 * 24 * 60 * 60;
const refreshedIndex = () => sharedKey('ahrefs', 'data', 'refreshed'); const refreshedKey = (id: string) => sharedKey('ahrefs', 'data', 'refreshed', id);
/** Results of confirmed paid refreshes: one copy for each kind of data and date; of a history, all months retrieved so far. */
export async function refreshedData(): Promise<Purchased[]> { return readIndexed<Purchased>(refreshedIndex(), refreshedKey); }
export async function storeRefreshed(item: Purchased) {
  const name = item.endpoint.split('/').pop()!; const id = item.date ? `${name}:${item.date}` : name; let value = item;
  if (monthList(item)) { const before = await redisRead(['GET', refreshedKey(id)]) as string | null; if (before) value = joinMonths([JSON.parse((await unpack(before)).toString('utf8')) as Purchased, item])[0]; }
  await redis(['SET', refreshedKey(id), await pack(Buffer.from(JSON.stringify(value))), 'EX', KEEP_SECONDS]); await redis(['SADD', refreshedIndex(), id]); cached = null;
}
async function readIndexed<T>(index: string, key: (id: string) => string): Promise<T[]> {
  const ids = (await redisRead(['SMEMBERS', index]) as string[] | null) ?? []; if (!ids.length) return [];
  const values = await redisBatch(ids.map(id => ['GET', key(id)]));
  return Promise.all(values.filter((text): text is string => typeof text === 'string').map(async text => JSON.parse((await unpack(text)).toString('utf8')) as T));
}

/** Free measurements that are kept, so that the history grows: those of the scheduled job, and month ends that were asked for. */
type Kept = 'positions' | 'competition'; const keptIndex = (kind: Kept) => sharedKey('ahrefs', `kept-${kind}`); const keptKey = (kind: Kept, id: string) => sharedKey('ahrefs', `kept-${kind}`, id);
async function keep(kind: Kept, { live: _live, reused: _reused, ...item }: Snapshot | Competition) {
  const id = `${item.device}-${item.date}`; await redis(['SET', keptKey(kind, id), await pack(Buffer.from(JSON.stringify(item))), 'EX', KEEP_SECONDS]); await redis(['SADD', keptIndex(kind), id]); cached = null;
}
export const keepSnapshot = (item: Snapshot) => keep('positions', item); export const keepCompetition = (item: Competition) => keep('competition', item);
const kept = <T>(kind: Kept) => readIndexed<T>(keptIndex(kind), id => keptKey(kind, id));

/** What was requested for units: the only part a refresh has to look at. */
export const purchasedData = async (): Promise<Purchased[]> => (await ahrefsData({ report: 'backlinks', device: 'desktop' })).purchased;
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

const monthEnd = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(8, 10) === '01';
/** The date to ask for when the stored measurements do not reach the end of the period (at most today); null when they do. */
function missingDate(data: AhrefsData, stored: string | undefined, end: string) {
  const today = new Date().toISOString().slice(0, 10); if (data.synthetic || !ahrefsFreeRequestsEnabled()) return null;
  const wanted = end < today ? end : today; return wanted < today && stored && stored >= wanted ? null : wanted;
}
/** Adds a free measurement to the stored ones. A finished month end is kept. When it fails, the stored measurements are used. */
async function withMeasurement<T extends Snapshot | Competition>(list: T[], device: Device, wanted: string, retrieve: () => Promise<T>, store: (item: T) => Promise<void>): Promise<{ list: T[]; problem?: string }> {
  try {
    const live = await retrieve(); const today = new Date().toISOString().slice(0, 10);
    if (monthEnd(wanted) && wanted < today && !live.reused && sharedStoreEnabled()) await store(live).catch(() => console.warn('[ahrefs] a month end could not be kept'));
    return { list: [...list.filter(item => item.device !== device || item.date !== live.date), live].sort((a, b) => a.date.localeCompare(b.date)) };
  } catch (error) { console.error(`[ahrefs] live measurement: ${error instanceof Error ? error.message : 'failed'}`); return { list, problem: 'Positions are from the most recent measurement available.' }; }
}
/** Positions for the end of the period, when free live requests are enabled and the stored files do not reach that far. */
export async function withLivePositions(data: AhrefsData, device: Device, end: string, refresh = false): Promise<{ data: AhrefsData; problem?: string }> {
  const wanted = missingDate(data, data.snapshots.filter(item => item.device === device && item.rows.some(row => row.position !== null)).at(-1)?.date, end); if (!wanted) return { data };
  const { list, problem } = await withMeasurement(data.snapshots, device, wanted, () => liveSnapshot(device, wanted, refresh), keepSnapshot); return { data: { ...data, snapshots: list }, ...(problem ? { problem } : {}) };
}
/** A date on which nothing was measured comes back as zeros for every website. That is not a share of zero. */
export const wasMeasured = (item: Competition) => item.rows.some(row => Boolean(row.visits || row.aiOverviews || row.top10));
export async function withLiveCompetition(data: AhrefsData, device: Device, end: string, refresh = false): Promise<{ data: AhrefsData; problem?: string }> {
  const wanted = missingDate(data, data.shares.filter(item => item.device === device && wasMeasured(item)).at(-1)?.date, end); if (!wanted) return { data };
  const { list, problem } = await withMeasurement(data.shares, device, wanted, () => liveCompetition(device, wanted, refresh), keepCompetition); return { data: { ...data, shares: list }, ...(problem ? { problem } : {}) };
}
