import { periodStart, toISO } from '../periods';
import type { ConnectorContext, ConnectorResult, MetricRow } from './types';
import { EMPTY } from './types';

/**
 * Bing Webmaster Tools API.
 * Docs: https://learn.microsoft.com/en-us/bingwebmaster/getting-access
 */
interface BingStat {
  Date: string; // "/Date(1735689600000)/"
  Clicks: number;
  Impressions: number;
}

function parseBingDate(raw: string): Date | null {
  const match = /\/Date\((\d+)\)\//.exec(raw);
  return match ? new Date(Number(match[1])) : null;
}

export async function fetchBing(ctx: ConnectorContext): Promise<ConnectorResult> {
  const apiKey = process.env.BING_API_KEY;
  const siteUrl = process.env.BING_SITE_URL;
  if (!apiKey || !siteUrl) return EMPTY;

  const { range, granularity } = ctx;
  const url = new URL('https://ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats');
  url.searchParams.set('apikey', apiKey);
  url.searchParams.set('siteUrl', siteUrl);

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Bing ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { d?: BingStat[] };
  const rows = json.d ?? [];

  const clicks = new Map<string, number>();
  const impressions = new Map<string, number>();

  for (const row of rows) {
    const d = parseBingDate(row.Date);
    if (!d) continue;
    const period = toISO(periodStart(d, granularity));
    if (period < range.from || period > range.to) continue;
    clicks.set(period, (clicks.get(period) ?? 0) + (row.Clicks ?? 0));
    impressions.set(period, (impressions.get(period) ?? 0) + (row.Impressions ?? 0));
  }

  const metrics: MetricRow[] = [];
  for (const [period, value] of clicks) {
    metrics.push({ metric_key: 'bing_clicks', period_start: period, granularity, value, source: 'bing' });
  }
  for (const [period, value] of impressions) {
    metrics.push({ metric_key: 'bing_impressions', period_start: period, granularity, value, source: 'bing' });
  }

  return { metrics, pages: [] };
}
