import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

export type SemrushSnapshot = {
  client: 'fortinet'; domain: string; database: string;
  snapshotType: 'historical' | 'current'; reportingPeriod: string | null;
  period: string | null; sourcePeriod: string | null; retrievedAt: string;
  reportType: string; sourceReport?: string; notes?: string[];
  coverage: 'complete' | 'limited'; rowCount: number; apiUnits: number | null;
  data: Record<string, unknown>[];
  datasets?: Array<{ report: string; reportingPeriod: string | null; retrievedAt: string; coverage: 'complete' | 'limited'; apiUnits: number | null; rows: Record<string, unknown>[] }>;
};

export const snapshotDirectory = path.join(process.cwd(), 'data', 'fortinet', 'semrush');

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
  return { ...snapshot, snapshotType, reportingPeriod, period: reportingPeriod, sourcePeriod: reportingPeriod, sourceReport: snapshot.sourceReport ?? snapshot.reportType } as SemrushSnapshot;
}

export async function readSnapshot(period: string): Promise<SemrushSnapshot | null> {
  try { return validateSnapshot(JSON.parse(await fs.readFile(snapshotPath(period), 'utf8'))); }
  catch (error: any) {
    if (error?.code !== 'ENOENT') throw error;
    return environmentSnapshots().find(snapshot => snapshot.period === period) ?? null;
  }
}

export async function readCurrentSnapshot(): Promise<SemrushSnapshot | null> {
  try { return validateSnapshot(JSON.parse(await fs.readFile(currentSnapshotPath(), 'utf8'))); }
  catch (error: any) {
    if (error?.code !== 'ENOENT') throw error;
    return environmentSnapshots().find(snapshot => snapshot.snapshotType === 'current') ?? null;
  }
}

export async function writeSnapshot(snapshot: SemrushSnapshot) {
  validateSnapshot(snapshot);
  await fs.mkdir(snapshotDirectory, { recursive: true });
  const target = snapshot.snapshotType === 'current' ? currentSnapshotPath() : snapshotPath(snapshot.reportingPeriod!);
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, target);
}

export async function availableSnapshotPeriods() {
  let local: string[] = [];
  try { local = (await fs.readdir(snapshotDirectory)).filter(name => /^\d{4}-\d{2}\.json$/.test(name)).map(name => name.slice(0, 7)); }
  catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
  return [...new Set([...local, ...environmentSnapshots().filter(snapshot => snapshot.snapshotType === 'historical' && snapshot.reportingPeriod).map(snapshot => snapshot.reportingPeriod!)])].sort();
}
