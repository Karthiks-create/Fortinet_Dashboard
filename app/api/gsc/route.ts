import { NextResponse } from 'next/server';
import { getGoogleAccessToken } from '@/lib/connectors/google-auth';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type GscRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };

function dateRange(searchParams: URLSearchParams) {
  const lag = Number(process.env.GSC_REPORTING_LAG_DAYS ?? 3);
  const cutoff = new Date(); cutoff.setUTCDate(cutoff.getUTCDate() - lag);
  const end = searchParams.get('end') || cutoff.toISOString().slice(0, 10);
  const days = Math.min(Math.max(Number(searchParams.get('days') ?? 7), 1), 480);
  const start = searchParams.get('start') || (() => { const d = new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - days + 1); return d.toISOString().slice(0, 10); })();
  if (start > end || end > cutoff.toISOString().slice(0, 10)) throw new Error('Invalid date range or finalized GSC cutoff.');
  return { start, end };
}

async function query(site: string, body: Record<string, unknown>) {
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  const res = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`GSC ${res.status}: ${(await res.text()).slice(0, 240)}`);
  return ((await res.json()) as { rows?: GscRow[] }).rows ?? [];
}

function aggregate(rows: GscRow[]) {
  const clicks = rows.reduce((n, r) => n + (r.clicks ?? 0), 0); const impressions = rows.reduce((n, r) => n + (r.impressions ?? 0), 0);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? rows.reduce((n, r) => n + (r.position ?? 0) * (r.impressions ?? 0), 0) / impressions : 0 };
}

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const site = process.env.GSC_SITE_URL;
    if (!site) throw new Error('GSC_SITE_URL is not configured.');
    const range = dateRange(new URL(req.url).searchParams);
    const common = { startDate: range.start, endDate: range.end, type: 'web', rowLimit: 25000, dataState: 'final' };
    const [totals, trend] = await Promise.all([query(site, common), query(site, { ...common, dimensions: ['date'] })]);
    return NextResponse.json({ source: 'gsc', property: site, period: range, fetchedAt: new Date().toISOString(), totals: aggregate(totals), trend: trend.map((r) => ({ date: r.keys?.[0], ...aggregate([r]) })) });
  } catch (err) { return NextResponse.json({ error: err instanceof Error ? err.message : 'GSC request failed' }, { status: 500 }); }
}
