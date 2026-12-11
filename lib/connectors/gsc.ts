import { getGoogleAccessToken } from './google-auth';
import { periodStart, periodsBetween, toISO } from '../periods';
import type { ConnectorContext, ConnectorResult, MetricRow, PageRow } from './types';
import { EMPTY } from './types';

/** Google Search Console Search Analytics API. */
const SCOPE = ['https://www.googleapis.com/auth/webmasters.readonly'];

interface GscRow {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

async function searchAnalytics(body: unknown): Promise<GscRow[]> {
  const site = process.env.GSC_SITE_URL;
  if (!site) throw new Error('GSC_SITE_URL is not set.');
  const token = await getGoogleAccessToken(SCOPE);

  const res = await fetch(
    `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) throw new Error(`GSC ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { rows?: GscRow[] };
  return json.rows ?? [];
}

export async function fetchGsc(ctx: ConnectorContext): Promise<ConnectorResult> {
  if (!process.env.GSC_SITE_URL) return EMPTY;
  const { range, granularity } = ctx;

  const metrics: MetricRow[] = [];
  const clicks = new Map<string, number>();
  const impressions = new Map<string, number>();

  const byDate = await searchAnalytics({
    startDate: range.from,
    endDate: range.to,
    dimensions: ['date'],
    rowLimit: 25000,
  });

  // Weeks and months are stored only when every day of them is in Search
  // Console. A week holding just its Monday would read as a 90% collapse;
  // the latest days stay available to daily decks.
  const days = byDate.map((r) => r.keys[0]).sort();
  const firstDay = days[0] ?? range.from;
  const lastDay = days[days.length - 1] ?? range.to;
  const complete = (period: string) =>
    granularity === 'day' || (period >= firstDay && periodEnd(period, granularity) <= lastDay);

  for (const row of byDate) {
    const d = new Date(`${row.keys[0]}T00:00:00Z`);
    const period = toISO(periodStart(d, granularity));
    if (!complete(period)) continue;
    clicks.set(period, (clicks.get(period) ?? 0) + row.clicks);
    impressions.set(period, (impressions.get(period) ?? 0) + row.impressions);
  }

  for (const [period, value] of clicks) {
    metrics.push({ metric_key: 'gsc_clicks', period_start: period, granularity, value, source: 'gsc' });
  }
  for (const [period, value] of impressions) {
    metrics.push({ metric_key: 'gsc_impressions', period_start: period, granularity, value, source: 'gsc' });
    const c = clicks.get(period) ?? 0;
    metrics.push({
      metric_key: 'gsc_ctr',
      period_start: period,
      granularity,
      value: value ? (c / value) * 100 : 0,
      source: 'gsc',
    });
  }

  // --- Per-page clicks, for the gain/loss tables ------------------------
  // One ['page'] query per period, rather than one ['date','page'] query for
  // the whole range: the latter returns a row per page per DAY and hits the
  // 25,000-row cap within weeks on a site this size, silently dropping pages.
  // Daily decks don't get page tables (day-to-day page swings are noise).
  const pages: PageRow[] = [];
  if (granularity !== 'day') {
    const periods = periodsBetween(range, granularity).filter(complete);
    for (const period of periods) {
      const start = period < range.from ? range.from : period;
      const end = periodEnd(period, granularity);
      const rows = await searchAnalytics({
        startDate: start,
        endDate: end > range.to ? range.to : end,
        dimensions: ['page'],
        rowLimit: Number(process.env.GSC_PAGE_ROWS ?? 5000), // top pages by clicks
      });
      const bucket = new Map<string, number>();
      for (const row of rows) {
        let path = row.keys[0];
        try {
          path = new URL(path).pathname;
        } catch {
          /* already a path */
        }
        bucket.set(path, (bucket.get(path) ?? 0) + row.clicks);
      }
      for (const [page, value] of bucket) {
        pages.push({ page, metric_key: 'gsc_clicks', period_start: period, granularity, value });
      }
    }
  }

  return { metrics, pages };
}

/** Last day of the period starting at `period`. */
function periodEnd(period: string, granularity: 'week' | 'month'): string {
  const d = new Date(`${period}T00:00:00Z`);
  const end =
    granularity === 'week'
      ? new Date(d.getTime() + 6 * 86_400_000)
      : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  return toISO(end);
}
