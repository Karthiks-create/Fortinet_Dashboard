import dotenv from 'dotenv';
import { getGoogleAccessToken } from '../lib/connectors/google-auth';

dotenv.config({ path: '.env.local' });

type Row = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
const limit = 25_000;
const maxPages = Math.min(Math.max(Number(process.env.GSC_MAX_PAGES ?? 4), 1), 8);
const site = process.env.GSC_SITE_URL;
if (!site) throw new Error('GSC_SITE_URL is not configured.');
const property = site;

async function request(body: Record<string, unknown>) {
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
    if (response.ok) return ((await response.json()) as { rows?: Row[] }).rows ?? [];
    if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) throw new Error(`GSC request failed (${response.status}).`);
    await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
  }
  return [];
}

async function queryAll(dimensions?: string[]) {
  const rows: Row[] = []; const seen = new Set<string>(); let pages = 0; let truncated = false;
  for (let page = 0; page < maxPages; page += 1) {
    const batch = await request({ startDate: '2026-11-01', endDate: '2026-11-30', type: 'web', dataState: 'final', rowLimit: limit, startRow: page * limit, ...(dimensions ? { dimensions } : {}) });
    pages += 1;
    for (const row of batch) { const key = (row.keys ?? []).join('\u241f'); if (!seen.has(key)) { seen.add(key); rows.push(row); } }
    if (batch.length < limit) return { rows, pages, truncated };
  }
  truncated = true;
  return { rows, pages, truncated };
}

function sum(rows: Row[]) {
  const clicks = rows.reduce((total, row) => total + (row.clicks ?? 0), 0);
  const impressions = rows.reduce((total, row) => total + (row.impressions ?? 0), 0);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? rows.reduce((total, row) => total + (row.position ?? 0) * (row.impressions ?? 0), 0) / impressions : 0 };
}

async function main() {
  const [totals, queries, pages, queryPages] = await Promise.all([queryAll(), queryAll(['query']), queryAll(['page']), queryAll(['query', 'page'])]);
  const buckets = { top3: 0, positions4to10: 0, positions11to20: 0, positions21to50: 0, positions51to100: 0, above100: 0 };
  for (const row of queries.rows) {
    const position = row.position ?? 0;
    if (position > 0 && position <= 3) buckets.top3 += 1;
    else if (position <= 10) buckets.positions4to10 += 1;
    else if (position <= 20) buckets.positions11to20 += 1;
    else if (position <= 50) buckets.positions21to50 += 1;
    else if (position <= 100) buckets.positions51to100 += 1;
    else buckets.above100 += 1;
  }
  console.log(JSON.stringify({ period: '2026-11', rowLimit: limit, maxPages, totals: sum(totals.rows), observedQueries: queries.rows.length, observedPages: pages.rows.length, queryPageRows: queryPages.rows.length, queryPageDistinctQueries: new Set(queryPages.rows.map(row => row.keys?.[0])).size, queryPageDistinctPages: new Set(queryPages.rows.map(row => row.keys?.[1])).size, observedPageMetrics: sum(pages.rows), positionBuckets: buckets, retrieval: { totalPages: totals.pages, queryPages: queries.pages, pagePages: pages.pages, queryPagePages: queryPages.pages, truncated: totals.truncated || queries.truncated || pages.truncated || queryPages.truncated } }));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'GSC coverage retrieval failed'); process.exitCode = 1; });
