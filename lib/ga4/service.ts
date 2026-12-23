import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants } from 'node:zlib';
import { boundedStore, envNumber, estimateBytes, MB } from '../memory-budget';
import type { ReportPayload } from '../provider-report';
import { redis, redisRead, sharedKey, sharedStoreEnabled } from '../shared-store';
import { ga4ConnectionId } from './client';
import { settledThrough } from './periods';
import { buildGa4Report, type Ga4ReportQuery } from './reports';

/**
 * Finished GA4 reports, kept for a while so that repeated views use no quota:
 * six hours for processed days, ten minutes while Google may still change them.
 * In memory, and on serverless hosting also in shared storage. Reports contain totals and page
 * addresses, never tokens. Identical requests at the same moment share one retrieval.
 */
type Cached = { report: ReportPayload; expires: number };
const memory = () => boundedStore<Cached>('ga4-reports', { maxBytes: () => envNumber('GA4_CACHE_MAX_MB', 64, 1, 1024) * MB, maxEntries: 200, ttlMs: () => 6 * 60 * 60_000 });
const inProgress = new Map<string, Promise<ReportPayload>>();
const lifetime = (query: Ga4ReportQuery) => (query.range.end > settledThrough() ? 10 : envNumber('GA4_CACHE_TTL_MINUTES', 360, 1, 1440)) * 60_000;
/** A manual refresh within a minute shows the copy that was just retrieved. */
const REFRESH_AFTER = 60_000;

const keyOf = (query: Ga4ReportQuery) => createHash('sha256').update(JSON.stringify([5, ga4ConnectionId(), query.report, query.range.start, query.range.end, query.grain, query.compare, Object.entries(query.filters).filter(([, value]) => value).sort(([a], [b]) => a.localeCompare(b))])).digest('hex').slice(0, 40);
const fresh = (entry: Cached | undefined, refresh: boolean) => entry && entry.expires > Date.now() && !(refresh && Date.now() - Date.parse(entry.report.fetchedAt!) > REFRESH_AFTER) ? { ...entry.report, origin: 'cache' as const } : null;

/** The cache is a convenience: when shared storage does not answer, the report is simply retrieved again. */
async function readShared(key: string): Promise<Cached | undefined> {
  if (!sharedStoreEnabled()) return undefined;
  try { const text = await redisRead(['GET', sharedKey('ga4', key)]) as string | null; return text ? JSON.parse((await promisify(brotliDecompress)(Buffer.from(text, 'base64'))).toString('utf8')) as Cached : undefined; } catch { return undefined; }
}
async function writeShared(key: string, entry: Cached) {
  if (!sharedStoreEnabled()) return;
  try {
    const text = (await promisify(brotliCompress)(Buffer.from(JSON.stringify(entry)), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })).toString('base64');
    await redis(['SET', sharedKey('ga4', key), text, 'EX', Math.max(Math.ceil((entry.expires - Date.now()) / 1000), 1)]);
  } catch { console.warn('[ga4] the report could not be cached in shared storage'); }
}

export async function ga4Report(query: Ga4ReportQuery, options: { refresh?: boolean } = {}): Promise<ReportPayload> {
  const key = keyOf(query); const refresh = options.refresh === true;
  const known = fresh(memory().get(key), refresh); if (known) return known;
  const running = inProgress.get(key); if (running) return running;
  const work = (async () => {
    const stored = await readShared(key); const usable = fresh(stored, refresh);
    if (usable) { memory().set(key, stored!, estimateBytes(stored)); return usable; }
    const report = await buildGa4Report(query); const entry = { report, expires: Date.now() + lifetime(query) };
    memory().set(key, entry, estimateBytes(entry)); await writeShared(key, entry);
    return report;
  })();
  inProgress.set(key, work);
  try { return await work; } finally { inProgress.delete(key); }
}
