import { getGoogleAccessToken } from './connectors/google-auth';

export type LiveRange = { from: string; to: string };
export type LiveRow = { date?: string; query?: string; page?: string; clicks: number; impressions: number; ctr: number; position: number };
export type LiveReport = { source: 'gsc'; property: string; range: LiveRange; fetchedAt: string; totals: LiveRow; trend: LiveRow[]; queries: LiveRow[]; pages: LiveRow[] };

function cutoffDate() { const d = new Date(); d.setUTCDate(d.getUTCDate() - Number(process.env.GSC_REPORTING_LAG_DAYS ?? 3)); return d.toISOString().slice(0, 10); }
function validateRange(range: LiveRange) { if (!range.from || !range.to || range.from > range.to || range.to > cutoffDate()) throw new Error(`Invalid range. Final GSC data is available through ${cutoffDate()}.`); }
function aggregate(rows: LiveRow[]): LiveRow { const clicks = rows.reduce((n, r) => n + r.clicks, 0); const impressions = rows.reduce((n, r) => n + r.impressions, 0); return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? rows.reduce((n, r) => n + r.position * r.impressions, 0) / impressions : 0 }; }

async function query(body: Record<string, unknown>): Promise<LiveRow[]> {
  const site = process.env.GSC_SITE_URL; if (!site) throw new Error('GSC_SITE_URL is not configured.');
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  const response = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
  if (!response.ok) throw new Error(`GSC ${response.status}: ${(await response.text()).slice(0, 240)}`);
  const json = (await response.json()) as { rows?: { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number }[] };
  return (json.rows ?? []).map((r) => ({ date: r.keys?.[0], query: r.keys?.[0], page: r.keys?.[0], clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, ctr: r.ctr ?? 0, position: r.position ?? 0 }));
}

export async function getLiveGscReport(range: LiveRange): Promise<LiveReport> {
  validateRange(range); const common = { startDate: range.from, endDate: range.to, type: 'web', rowLimit: 25000, dataState: 'final' };
  const [totals, trend, queries, pages] = await Promise.all([query(common), query({ ...common, dimensions: ['date'] }), query({ ...common, dimensions: ['query'], rowLimit: 100 }), query({ ...common, dimensions: ['page'], rowLimit: 100 })]);
  return { source: 'gsc', property: process.env.GSC_SITE_URL!, range, fetchedAt: new Date().toISOString(), totals: aggregate(totals), trend, queries, pages };
}

/** One small request: shows that the connection works, and the newest day with final data. */
export async function checkSearchConsole(): Promise<string | null> {
  const end = cutoffDate(); const start = new Date(Date.parse(end) - 6 * 86_400_000).toISOString().slice(0, 10);
  return (await query({ startDate: start, endDate: end, type: 'web', dimensions: ['date'], rowLimit: 10, dataState: 'final' })).map(row => row.date!).sort().at(-1) ?? null;
}

export { aggregate, cutoffDate };
