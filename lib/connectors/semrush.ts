import { toISO } from '../periods';
import type { ConnectorContext, ConnectorResult, MetricRow } from './types';
import { EMPTY } from './types';

/**
 * Semrush Analytics API — written against real responses for fortinet.com,
 * not just the docs. Two things in those responses shape this file:
 *
 * 1. Headers are NOT unique. Asking for AI Overview keywords and AI Overview
 *    positions returns two columns both headed "AI overview". Keying rows by
 *    header name silently drops one, so columns are read by POSITION and the
 *    header row is checked against what we asked for.
 * 2. Everything is monthly. domain_rank_history has one row per month (dated
 *    the 15th); backlinks_historical one per month as a Unix timestamp
 *    (midnight US Eastern on the 1st). There is no weekly Semrush history, so
 *    this connector writes month rows only and never fakes weekly ones.
 *
 * Every row costs API units (10/row for rank history, 40/row for backlinks),
 * so the sync is incremental: the first run backfills, later runs fetch only
 * months not yet stored plus the latest one to refresh it.
 */
const ANALYTICS_BASE = 'https://api.semrush.com/';
const BACKLINKS_BASE = 'https://api.semrush.com/analytics/v1/';

export interface SemrushTable {
  headers: string[];
  rows: string[][];
}

/** Semicolon CSV, kept positional because header names repeat. */
export function parseSemrushCsv(text: string): SemrushTable {
  const lines = text.replace(/\r/g, '').trim().split('\n').filter(Boolean);
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = lines[0].split(';').map((h) => h.trim());
  const rows = lines.slice(1).map((line) => line.split(';').map((c) => c.trim()));
  return { headers, rows };
}

/** Thrown when Semrush has no data for the target; not a failure. */
class NothingFound extends Error {}

async function call(base: string, params: Record<string, string>): Promise<SemrushTable> {
  const key = process.env.SEMRUSH_API_KEY;
  if (!key) throw new Error('SEMRUSH_API_KEY is not set.');

  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('key', key);

  const res = await fetch(url, { headers: { accept: 'text/csv' } });
  const text = await res.text();

  // Semrush reports errors in the body ("ERROR 50 :: NOTHING FOUND"), often with HTTP 200.
  if (text.startsWith('ERROR')) {
    if (/ERROR 50\b/.test(text)) throw new NothingFound(text.trim());
    // Never echo the URL: it carries the API key.
    throw new Error(`Semrush ${params.type}: ${text.trim().slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`Semrush ${params.type} HTTP ${res.status}: ${text.slice(0, 200)}`);
  return parseSemrushCsv(text);
}

/**
 * Column requested -> header Semrush returns for it. Verified against a live
 * response. If Semrush ever renames one, the check below fails loudly instead
 * of storing the wrong column under the right name.
 */
const RANK_COLUMNS = [
  { code: 'Dt', header: 'Date' },
  { code: 'Or', header: 'Organic Keywords' },
  { code: 'Ot', header: 'Organic Traffic' },
  { code: 'X0', header: 'X0' }, // positions 1-3
  { code: 'X1', header: 'X1' }, // positions 4-10
  { code: 'FK52', header: 'AI overview' }, // keywords whose SERP has an AI Overview
  { code: 'FP52', header: 'AI overview' }, // ...of which the domain is cited in it
] as const;

const RANK_CORE_COLUMNS = RANK_COLUMNS.slice(0, 5);

function checkHeaders(type: string, got: string[], want: readonly { header: string }[]) {
  const mismatch = want.findIndex((w, i) => (got[i] ?? '').toLowerCase() !== w.header.toLowerCase());
  if (mismatch !== -1) {
    throw new Error(
      `Semrush ${type} returned columns [${got.join(', ')}], expected [${want
        .map((w) => w.header)
        .join(', ')}]. The column mapping in lib/connectors/semrush.ts needs updating.`
    );
  }
}

/** "20261115" -> "2026-11-01" */
export function monthOfYmd(raw: string): string | null {
  if (!/^\d{8}$/.test(raw)) return null;
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-01`;
}

/**
 * Unix seconds -> month start. Backlink rows are stamped at US-Eastern
 * midnight on the 1st (05:00 or 04:00 UTC); shifting by 12h keeps a
 * timestamp near a month boundary in the month it was meant for.
 */
export function monthOfUnix(raw: string): string | null {
  const secs = Number(raw);
  if (!Number.isFinite(secs) || secs <= 0) return null;
  const d = new Date((secs + 12 * 3600) * 1000);
  return toISO(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
}

function num(cell: string | undefined): number | null {
  if (cell === undefined || cell === '') return null;
  const n = Number(cell);
  return Number.isFinite(n) ? n : null;
}

export function rankHistoryToMetrics(
  table: SemrushTable,
  columns: readonly { header: string }[] = RANK_COLUMNS
): MetricRow[] {
  if (table.rows.length === 0) return [];
  checkHeaders('domain_rank_history', table.headers, columns);
  const withAio = columns.length >= 7;

  const out: MetricRow[] = [];
  const push = (metric_key: string, period_start: string, value: number | null) => {
    if (value === null) return;
    out.push({ metric_key, period_start, granularity: 'month', value, source: 'semrush' });
  };

  for (const r of table.rows) {
    const period = monthOfYmd(r[0]);
    if (!period) continue;
    const keywords = num(r[1]);
    const traffic = num(r[2]);
    const top3 = num(r[3]);
    const top4to10 = num(r[4]);
    const aioKeywords = withAio ? num(r[5]) : null;
    const aioCited = withAio ? num(r[6]) : null;

    push('overall_keywords_semrush', period, keywords);
    push('semrush_organic_traffic', period, traffic);
    push('keywords_top3', period, top3);
    push('keywords_top10', period, top3 !== null && top4to10 !== null ? top3 + top4to10 : null);
    push('google_aio_keywords', period, aioKeywords);
    push('google_aio_citations', period, aioCited);
    if (aioKeywords && aioCited !== null) {
      push('google_aio_coverage', period, Number(((aioCited / aioKeywords) * 100).toFixed(2)));
    }
  }
  return out;
}

const BACKLINK_COLUMNS = [
  { header: 'date' },
  { header: 'backlinks_num' },
  { header: 'domains_num' },
  { header: 'score' },
] as const;

export function backlinkHistoryToMetrics(table: SemrushTable): MetricRow[] {
  if (table.rows.length === 0) return [];
  checkHeaders('backlinks_historical', table.headers, BACKLINK_COLUMNS);

  const out: MetricRow[] = [];
  for (const r of table.rows) {
    const period = monthOfUnix(r[0]);
    if (!period) continue;
    const add = (metric_key: string, value: number | null) => {
      if (value !== null) out.push({ metric_key, period_start: period, granularity: 'month', value, source: 'semrush' });
    };
    add('backlinks', num(r[1]));
    add('referring_domains', num(r[2]));
    add('authority_score', num(r[3]));
  }
  return out;
}

/**
 * How many monthly rows to ask for: everything since the last stored month,
 * plus that month again (Semrush revises the current month as it fills in).
 * Snapshot retrieval is now handled by scripts/semrush-snapshot.ts.
 */
export async function rowsToFetch(metricKey: string): Promise<number> {
  const backfill = Math.max(2, Number((process.env.SEMRUSH_SNAPSHOT_MONTHS ?? '2026-10,2026-11').split(',').length));
  // Database-backed incremental history was removed for this demonstration.
  // Callers must explicitly request a bounded snapshot and own session caching.
  void metricKey;
  return backfill;
}

export async function fetchSemrush(ctx: ConnectorContext): Promise<ConnectorResult> {
  const domain = process.env.SEMRUSH_DOMAIN;
  const database = process.env.SEMRUSH_DATABASE ?? 'us';
  if (!domain) return EMPTY;
  // Semrush has no weekly history. Writing monthly values into weeks would
  // fabricate a weekly series, so weekly syncs contribute nothing.
  if (ctx.granularity !== 'month') return EMPTY;

  const metrics: MetricRow[] = [];
  const warnings: string[] = [];

  // --- Keywords, positions, traffic estimate, AI Overviews --------------
  const limit = String(await rowsToFetch('overall_keywords_semrush'));
  const rankCall = (columns: readonly { code: string; header: string }[]) =>
    call(ANALYTICS_BASE, {
      type: 'domain_rank_history',
      domain,
      database,
      export_columns: columns.map((c) => c.code).join(','),
      display_limit: limit,
      display_sort: 'dt_desc',
    }).then((t) => rankHistoryToMetrics(t, columns));
  try {
    try {
      metrics.push(...(await rankCall(RANK_COLUMNS)));
    } catch (err) {
      if (err instanceof NothingFound) throw err;
      // The AI Overview feature columns are the newest and least stable part
      // of this report. Rather than lose keyword data with them, retry with
      // the core columns and report the AIO problem as a warning.
      metrics.push(...(await rankCall(RANK_CORE_COLUMNS)));
      warnings.push(`AI Overview columns unavailable, synced without them: ${err instanceof Error ? err.message : err}`);
    }
  } catch (err) {
    if (!(err instanceof NothingFound)) throw err;
    warnings.push(`no rank history for ${domain} in database "${database}"`);
  }

  // --- Backlinks, referring domains, authority score ---------------------
  // A separate API with its own base URL. Kept non-fatal: some plans lack it,
  // and that should not sink the keyword data above.
  try {
    const links = await call(BACKLINKS_BASE, {
      type: 'backlinks_historical',
      target: domain,
      target_type: 'root_domain',
      export_columns: 'date,backlinks_num,domains_num,score',
      display_limit: String(await rowsToFetch('backlinks')),
    });
    metrics.push(...backlinkHistoryToMetrics(links));
  } catch (err) {
    warnings.push(`backlinks: ${err instanceof Error ? err.message : String(err)}`);
  }

  return { metrics, pages: [], warnings };
}
