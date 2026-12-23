import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { dataPath } from './persistent-data';
import { updateSharedJson } from './shared-json';
import { redisRead, sharedKey, sharedStoreEnabled } from './shared-store';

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

// Snapshots retrieved by a hosted server: one record, by month or "current". Read at most once a minute.
type Shared = Record<string, SemrushSnapshot>;
const snapshotsKey = () => sharedKey('semrush', 'snapshots');
let shared: { key: string; at: number; value: Promise<Shared> } | null = null;
const parseShared = (raw: string | null): Shared => raw === null ? {} : Object.fromEntries(Object.entries(JSON.parse(raw) as Record<string, unknown>).map(([id, value]) => [id, validateSnapshot(value)]));
function sharedSnapshots(): Promise<Shared> {
  if (!sharedStoreEnabled()) return Promise.resolve({});
  if (!shared || shared.key !== snapshotsKey() || Date.now() - shared.at > 60_000) {
    const next = { key: snapshotsKey(), at: Date.now(), value: redisRead(['GET', snapshotsKey()]).then(raw => parseShared(raw as string | null)) };
    // A stored copy that cannot be read must not hide the snapshots that came with the application.
    next.value = next.value.catch(() => { console.error('[semrush] shared snapshots could not be read'); if (shared === next) shared = null; return {}; });
    shared = next;
  }
  return shared.value;
}
export function resetSharedSnapshots() { shared = null; }

async function fromFile(file: string): Promise<SemrushSnapshot | null> {
  try { return validateSnapshot(JSON.parse(await fs.readFile(file, 'utf8'))); }
  catch (error: any) { if (error?.code !== 'ENOENT') throw error; return null; }
}
const newest = (items: (SemrushSnapshot | null | undefined)[]) => items.filter((item): item is SemrushSnapshot => Boolean(item)).sort((a, b) => b.retrievedAt.localeCompare(a.retrievedAt))[0] ?? null;

export async function readSnapshot(period: string): Promise<SemrushSnapshot | null> {
  return newest([(await sharedSnapshots())[period], await fromFile(snapshotPath(period)) ?? environmentSnapshots().find(snapshot => snapshot.period === period)]);
}

export async function readCurrentSnapshot(): Promise<SemrushSnapshot | null> {
  return newest([(await sharedSnapshots()).current, await fromFile(currentSnapshotPath()) ?? environmentSnapshots().find(snapshot => snapshot.snapshotType === 'current')]);
}

export async function writeSnapshot(snapshot: SemrushSnapshot) {
  validateSnapshot(snapshot);
  const id = snapshot.snapshotType === 'current' ? 'current' : snapshot.reportingPeriod!;
  if (sharedStoreEnabled()) { await updateSharedJson(snapshotsKey(), parseShared, all => ({ value: { ...all, [id]: snapshot }, result: true }), { repeatable: true }); shared = null; return; }
  await fs.mkdir(snapshotDirectory, { recursive: true });
  const target = id === 'current' ? currentSnapshotPath() : snapshotPath(id);
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, target);
}

export async function availableSnapshotPeriods() {
  let local: string[] = [];
  try { local = (await fs.readdir(snapshotDirectory)).filter(name => /^\d{4}-\d{2}\.json$/.test(name)).map(name => name.slice(0, 7)); }
  catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
  return [...new Set([...Object.keys(await sharedSnapshots()).filter(id => id !== 'current'), ...local, ...environmentSnapshots().filter(snapshot => snapshot.snapshotType === 'historical' && snapshot.reportingPeriod).map(snapshot => snapshot.reportingPeriod!)])].sort();
}
