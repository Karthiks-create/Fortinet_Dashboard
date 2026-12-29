import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { dataPath } from './persistent-data';
import { redisBatch, redisRead, sharedKey, sharedStoreEnabled } from './shared-store';

export type SemrushSnapshot = {
  client: 'fortinet'; domain: string; database: string;
  snapshotType: 'historical' | 'current'; reportingPeriod: string | null;
  period: string | null; sourcePeriod: string | null; retrievedAt: string; /** Set when parts were retrieved earlier. */ oldestRetrievedAt?: string;
  reportType: string; sourceReport?: string; notes?: string[];
  coverage: 'complete' | 'limited'; rowCount: number; apiUnits: number | null;
  data: Record<string, unknown>[];
  datasets?: Array<{ report: string; reportingPeriod: string | null; retrievedAt: string; coverage: 'complete' | 'limited'; apiUnits: number | null; rows: Record<string, unknown>[] }>;
};

export const snapshotDirectory = dataPath('fortinet', 'semrush');

// Semrush's domain_rank CSV shortens the position bucket headers to X0-XA.
// The retained response metadata URL explicitly lists the requested export
// columns in this order, so these aliases are schema-backed rather than
// inferred from an arbitrary response array position.
const domainRankBucketAliases: Record<string, string> = {
  x0: 'positions_1_3', x1: 'positions_4_10', x2: 'positions_11_20',
  x3: 'positions_21_30', x4: 'positions_31_40', x5: 'positions_41_50',
  x6: 'positions_51_60', x7: 'positions_61_70', x8: 'positions_71_80',
  x9: 'positions_81_90', xa: 'positions_91_100',
};

/** Semrush sends "Traffic" (visits) and "Traffic (%)". Older files kept only the percentage, under the name of the visits. */
function shareNotVisits(row: Record<string, unknown>): Record<string, unknown> {
  if (row.traffic_share !== undefined || row.traffic === undefined) return row;
  const { traffic, traffic_cost, ...rest } = row;
  return { ...rest, traffic_share: traffic, ...(traffic_cost !== undefined ? { traffic_cost_share: traffic_cost } : {}) };
}
const SHARE_DATASETS = ['domain_organic_subdomains', 'resource_organic_unique'];

function normalizeSnapshotRow(row: Record<string, unknown>): Record<string, unknown> {
  if (row._semrush_report !== 'domain_rank' && typeof row.domain !== 'string') return row;
  const normalized = { ...row };
  for (const [shortKey, canonicalKey] of Object.entries(domainRankBucketAliases)) {
    if (normalized[canonicalKey] === undefined && normalized[shortKey] !== undefined) normalized[canonicalKey] = normalized[shortKey];
  }
  const buckets = Object.values(domainRankBucketAliases).map(key => Number(normalized[key])).filter(Number.isFinite);
  if (buckets.length === Object.keys(domainRankBucketAliases).length) {
    const total = buckets.reduce((sum, value) => sum + value, 0);
    normalized.distribution_total = total;
    const organicKeywords = Number(normalized.organic_keywords);
    if (Number.isFinite(organicKeywords)) normalized.distribution_gap = organicKeywords - total;
  }
  return normalized;
}

function environmentSnapshots(): SemrushSnapshot[] {
  const raw = process.env.SEMRUSH_SNAPSHOT_JSON_GZIP_B64?.trim()
    ? gunzipSync(Buffer.from(process.env.SEMRUSH_SNAPSHOT_JSON_GZIP_B64.trim(), 'base64')).toString('utf8')
    : process.env.SEMRUSH_SNAPSHOT_JSON?.trim();
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const values = Array.isArray(parsed) ? parsed : Object.values(parsed as Record<string, unknown>);
    return values.map(validateSnapshot);
  } catch (error) {
    return [];
  }
}

export function environmentSnapshotIssue() {
  const compressed = process.env.SEMRUSH_SNAPSHOT_JSON_GZIP_B64?.trim();
  const raw = process.env.SEMRUSH_SNAPSHOT_JSON?.trim();
  if (!compressed && !raw) return 'missing';
  try {
    const decoded = compressed ? gunzipSync(Buffer.from(compressed, 'base64')).toString('utf8') : raw!;
    const parsed: unknown = JSON.parse(decoded);
    const values = Array.isArray(parsed) ? parsed : Object.values(parsed as Record<string, unknown>);
    values.map(validateSnapshot);
    return null;
  } catch {
    return 'invalid';
  }
}

export function snapshotPath(period: string) { return path.join(snapshotDirectory, `${period}.json`); }
export function currentSnapshotPath() { return path.join(snapshotDirectory, 'current.json'); }

export function validateSnapshot(value: unknown): SemrushSnapshot {
  if (!value || typeof value !== 'object') throw new Error('Snapshot must be an object.');
  const snapshot = value as Partial<SemrushSnapshot>;
  const snapshotType = snapshot.snapshotType ?? (snapshot.period ? 'historical' : 'current');
  const reportingPeriod = snapshot.reportingPeriod ?? snapshot.period ?? null;
  if (snapshot.client !== 'fortinet' || !['historical', 'current'].includes(snapshotType)) {
    throw new Error('Snapshot client or historical period metadata is invalid.');
  }
  if (snapshotType === 'historical' && (!/^\d{4}-\d{2}$/.test(reportingPeriod ?? '') || (snapshot.sourcePeriod ?? reportingPeriod) !== reportingPeriod)) throw new Error('Historical snapshot reporting period metadata is invalid.');
  if (snapshotType === 'current' && reportingPeriod !== null) throw new Error('Current snapshots must have reportingPeriod=null.');
  if (!snapshot.domain || !snapshot.database || !snapshot.reportType || !Array.isArray(snapshot.data)) throw new Error('Snapshot metadata or data is incomplete.');
  if (snapshot.rowCount !== snapshot.data.length) throw new Error('Snapshot row count does not match data.');
  return { ...snapshot, snapshotType, reportingPeriod, period: reportingPeriod, sourcePeriod: reportingPeriod, sourceReport: snapshot.sourceReport ?? snapshot.reportType, data: snapshot.data.map(normalizeSnapshotRow).map(row => snapshotType === 'current' && row._semrush_report === 'resource_organic' ? shareNotVisits(row) : row), ...(snapshot.datasets ? { datasets: snapshot.datasets.map(dataset => SHARE_DATASETS.includes(dataset.report) ? { ...dataset, rows: dataset.rows.map(shareNotVisits) } : dataset) } : {}) } as SemrushSnapshot;
}

/**
 * How long Semrush data is kept.
 *
 * The terms allow copies for one month, counted from each retrieval, unless Semrush agrees in writing to more.
 * So every part of a snapshot (overview, keywords, each table) has its own end, whatever was retrieved later:
 * it is no longer read from any place after that, and the shared store deletes it by itself.
 * SEMRUSH_EXTENDED_RETENTION_DAYS is only for a period that Semrush has confirmed in writing.
 */
const DAY = 24 * 60 * 60_000;
const ONE_MONTH = 30;
export const semrushRetentionDays = () => { const days = Number(process.env.SEMRUSH_EXTENDED_RETENTION_DAYS?.trim() || 0); return Number.isInteger(days) && days > ONE_MONTH ? days : ONE_MONTH; };
/** An unreadable date ends at once. */
export const semrushKeepUntil = (retrievedAt: string) => { const from = Date.parse(retrievedAt); return Number.isFinite(from) ? from + semrushRetentionDays() * DAY : 0; };

type Row = Record<string, unknown>;
/** One report of a snapshot, as it is stored: `id` is a month or "current". */
export type SnapshotPart = { id: string; report: string; retrievedAt: string; coverage: 'complete' | 'limited'; units: number | null; domain: string; database: string; notes?: string[]; rows: Row[] };
const idOf = (snapshot: SemrushSnapshot) => (snapshot.snapshotType === 'current' ? 'current' : snapshot.reportingPeriod!);
const oldestOf = (dates: string[]) => [...dates].sort()[0];
const stampOf = (row: Row, fallback: string) => (typeof row._retrieved_at === 'string' ? row._retrieved_at : fallback);

export function splitSnapshot(snapshot: SemrushSnapshot): SnapshotPart[] {
  const common = { id: idOf(snapshot), domain: snapshot.domain, database: snapshot.database, ...(snapshot.notes ? { notes: snapshot.notes } : {}) }; const [overview, ...keywords] = snapshot.data; const parts: SnapshotPart[] = [];
  if (overview && overview.organic_keywords !== undefined) parts.push({ ...common, report: 'domain_rank', retrievedAt: stampOf(overview, snapshot.retrievedAt), coverage: snapshot.coverage, units: null, rows: [overview] });
  if (keywords.length) parts.push({ ...common, report: 'resource_organic', retrievedAt: oldestOf(keywords.map(row => stampOf(row, snapshot.retrievedAt))), coverage: snapshot.coverage, units: null, rows: keywords });
  for (const dataset of snapshot.datasets ?? []) if (dataset.rows.length) parts.push({ ...common, report: dataset.report, retrievedAt: dataset.retrievedAt, coverage: dataset.coverage, units: dataset.apiUnits, rows: dataset.rows });
  return parts;
}
function joinParts(id: string, parts: SnapshotPart[]): SemrushSnapshot | null {
  if (!parts.length) return null;
  const period = id === 'current' ? null : id; const overview = parts.find(part => part.report === 'domain_rank'); const keywords = parts.find(part => part.report === 'resource_organic'); const tables = parts.filter(part => part !== overview && part !== keywords);
  const stamped = (part: SnapshotPart | undefined) => (part?.rows ?? []).map(row => ({ ...row, _semrush_report: part!.report, _retrieved_at: stampOf(row, part!.retrievedAt) })); const data = [stamped(overview)[0] ?? { _semrush_report: 'domain_rank' }, ...stamped(keywords)];
  const dates = parts.map(part => part.retrievedAt).sort(); const reportType = parts.map(part => part.report).join('+'); const units = parts.flatMap(part => (part.units === null ? [] : [part.units]));
  return validateSnapshot({
    client: 'fortinet', domain: parts[0].domain, database: parts[0].database, snapshotType: period ? 'historical' : 'current', reportingPeriod: period, period, sourcePeriod: period, retrievedAt: dates.at(-1)!, ...(dates[0] < dates.at(-1)! ? { oldestRetrievedAt: dates[0] } : {}),
    reportType, sourceReport: reportType, coverage: [overview, keywords].every(part => !part || part.coverage === 'complete') ? 'complete' : 'limited', rowCount: data.length, apiUnits: units.length ? units.reduce((sum, value) => sum + value, 0) : null, notes: parts.find(part => part.notes)?.notes ?? [], data,
    ...(tables.length ? { datasets: tables.map(part => ({ report: part.report, reportingPeriod: period, retrievedAt: part.retrievedAt, coverage: part.coverage, apiUnits: part.units, rows: part.rows })) } : {}),
  });
}

// Parts retrieved by a hosted server: one record each, which the store deletes when its month is over. Read at most once a minute.
const indexKey = () => sharedKey('semrush', 'parts');
const partKey = (name: string) => sharedKey('semrush', 'part', name);
const isPart = (value: unknown): value is SnapshotPart => { const part = value as SnapshotPart | null; return Boolean(part) && /^(?:current|\d{4}-\d{2})$/.test(part!.id) && typeof part!.report === 'string' && typeof part!.retrievedAt === 'string' && Array.isArray(part!.rows); };
type Shared = { parts: SnapshotPart[]; /** A part was stored once and has been deleted since. */ ended: boolean };
let shared: { key: string; at: number; value: Promise<Shared> } | null = null;
async function readParts(): Promise<Shared> {
  const names = (await redisRead(['SMEMBERS', indexKey()]) as string[] | null ?? []).sort(); if (!names.length) return { parts: [], ended: false };
  const raw = await redisRead(['MGET', ...names.map(partKey)]) as (string | null)[]; const parts = raw.flatMap(item => { if (item === null) return []; const part = JSON.parse(item) as unknown; return isPart(part) ? [part] : []; });
  return { parts, ended: raw.some(item => item === null) };
}
function sharedParts(): Promise<Shared> {
  if (!sharedStoreEnabled()) return Promise.resolve({ parts: [], ended: false });
  if (!shared || shared.key !== indexKey() || Date.now() - shared.at > 60_000) {
    const next = { key: indexKey(), at: Date.now(), value: readParts() };
    // A stored copy that cannot be read must not hide the data that came with the application.
    next.value = next.value.catch(() => { console.error('[semrush] shared snapshots could not be read'); if (shared === next) shared = null; return { parts: [], ended: false }; });
    shared = next;
  }
  return shared.value;
}
export function resetSharedSnapshots() { shared = null; }
export async function storeParts(parts: SnapshotPart[]) {
  const kept = parts.map(part => ({ part, seconds: Math.floor((semrushKeepUntil(part.retrievedAt) - Date.now()) / 1000) })).filter(item => item.seconds > 0); if (!kept.length) return 0;
  await redisBatch(kept.flatMap(({ part, seconds }) => { const name = `${part.id}:${part.report}`; return [['SET', partKey(name), JSON.stringify(part), 'EX', seconds], ['SADD', indexKey(), name]]; }), true); shared = null; return kept.length;
}

async function fileSnapshots(): Promise<SemrushSnapshot[]> {
  let names: string[] = [];
  try { names = (await fs.readdir(snapshotDirectory)).filter(name => /^(?:current|\d{4}-\d{2})\.json$/.test(name)); } catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
  return (await Promise.all(names.map(async name => { try { return validateSnapshot(JSON.parse(await fs.readFile(path.join(snapshotDirectory, name), 'utf8'))); } catch (error: any) { if (error?.code !== 'ENOENT') throw error; return null; } }))).filter((item): item is SemrushSnapshot => item !== null);
}

/** Months from the history table that have no overview of their own. Only months that were complete when it was retrieved. */
function addHistory(parts: Map<string, SnapshotPart[]>) {
  const history = parts.get('current')?.find(part => part.report === 'resource_rank_history'); if (!history) return;
  for (const row of history.rows) {
    const date = String(row.date ?? '').replace(/-/g, ''); const month = `${date.slice(0, 4)}-${date.slice(4, 6)}`; if (!/^\d{8}$/.test(date) || month >= history.retrievedAt.slice(0, 7) || row.organic_keywords === undefined) continue;
    const own = parts.get(month) ?? []; if (!own.some(part => part.report === 'domain_rank')) parts.set(month, [{ ...history, id: month, report: 'domain_rank', coverage: 'complete', units: null, rows: [row] }, ...own]);
  }
}

export type SemrushStock = { months: SemrushSnapshot[]; current: SemrushSnapshot | null; /** Data existed, and the time it may be kept is over. */ ended: boolean };
/** All Semrush data that may still be shown. Of the same report, the newest copy counts. */
export async function semrushStock(): Promise<SemrushStock> {
  const stored = await sharedParts(); const all = [...stored.parts, ...[...await fileSnapshots(), ...environmentSnapshots()].flatMap(splitSnapshot)]; const now = Date.now(); const parts = new Map<string, SnapshotPart[]>();
  const valid = all.filter(part => semrushKeepUntil(part.retrievedAt) > now);
  for (const part of valid) {
    const own = parts.get(part.id) ?? []; const index = own.findIndex(item => item.report === part.report);
    if (index < 0) own.push(part); else if (own[index].retrievedAt < part.retrievedAt) own[index] = part;
    parts.set(part.id, own);
  }
  addHistory(parts);
  const order = ['domain_rank', 'resource_organic']; const rank = (part: SnapshotPart) => (order.includes(part.report) ? order.indexOf(part.report) : order.length);
  const snapshot = (id: string) => joinParts(id, [...(parts.get(id) ?? [])].sort((x, y) => rank(x) - rank(y)));
  return { months: [...parts.keys()].filter(id => id !== 'current').sort().map(id => snapshot(id)!), current: snapshot('current'), ended: stored.ended || valid.length < all.length };
}
export const readSnapshot = async (period: string): Promise<SemrushSnapshot | null> => (await semrushStock()).months.find(item => item.reportingPeriod === period) ?? null;
export const readCurrentSnapshot = async (): Promise<SemrushSnapshot | null> => (await semrushStock()).current;
export const availableSnapshotPeriods = async () => (await semrushStock()).months.map(item => item.reportingPeriod!);

/** `only`: the report that was just retrieved, so that copies of the other parts are not written again. */
export async function writeSnapshot(snapshot: SemrushSnapshot, only?: string) {
  const valid = validateSnapshot(snapshot); const id = idOf(valid);
  if (sharedStoreEnabled()) { await storeParts(splitSnapshot(valid).filter(part => !only || part.report === only)); return; }
  await fs.mkdir(snapshotDirectory, { recursive: true });
  const target = id === 'current' ? currentSnapshotPath() : snapshotPath(id);
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, target);
}
