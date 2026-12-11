import { getGoogleAccessToken } from './google-auth';
import { periodStart, toISO } from '../periods';
import type { ConnectorContext, ConnectorResult, MetricRow, PageRow } from './types';
import { EMPTY } from './types';

/**
 * Google Analytics 4 Data API.
 *
 * Pulls sessions by date and channel, derives the traffic metric family, and
 * fetches a landing-page breakdown for the gain/loss tables.
 */
const SCOPE = ['https://www.googleapis.com/auth/analytics.readonly'];

interface RunReportRow {
  dimensionValues: { value: string }[];
  metricValues: { value: string }[];
}

async function runReport(body: unknown): Promise<RunReportRow[]> {
  const propertyId = process.env.GA4_PROPERTY_ID;
  if (!propertyId) throw new Error('GA4_PROPERTY_ID is not set.');
  const token = await getGoogleAccessToken(SCOPE);

  const res = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) throw new Error(`GA4 ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { rows?: RunReportRow[] };
  return json.rows ?? [];
}

/** Maps a landing-page path to the site segment it belongs to. */
function segmentOf(path: string): string | null {
  if (path.includes('/resources/cyberglossary')) return 'cyberglossary_organic';
  if (path.startsWith('/blog') || path.includes('/blog/')) return 'blog_organic';
  if (path.startsWith('/products') || path.startsWith('/support')) return 'products_organic';
  if (/^\/(jp|lat|tw|kr|cn|de|fr|es|it|br)\//.test(path)) return 'international_organic';
  return null;
}

export async function fetchGa4(ctx: ConnectorContext): Promise<ConnectorResult> {
  if (!process.env.GA4_PROPERTY_ID) return EMPTY;

  const { range, granularity } = ctx;
  const metrics: MetricRow[] = [];
  const pages: PageRow[] = [];
  const bucket = new Map<string, number>();

  const add = (key: string, period: string, value: number) => {
    const id = `${key}|${period}`;
    bucket.set(id, (bucket.get(id) ?? 0) + value);
  };

  // --- Sessions by date and channel ------------------------------------
  const channelRows = await runReport({
    dateRanges: [{ startDate: range.from, endDate: range.to }],
    dimensions: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }],
    metrics: [{ name: 'sessions' }],
    limit: 100000,
  });

  for (const row of channelRows) {
    const raw = row.dimensionValues[0].value; // YYYYMMDD
    const channel = row.dimensionValues[1].value;
    const sessions = Number(row.metricValues[0].value);
    const d = new Date(
      Date.UTC(Number(raw.slice(0, 4)), Number(raw.slice(4, 6)) - 1, Number(raw.slice(6, 8)))
    );
    const period = toISO(periodStart(d, granularity));

    add('overall_traffic', period, sessions);
    if (channel === 'Organic Search') add('organic_traffic', period, sessions);
    if (channel === 'Direct') add('direct_traffic', period, sessions);
  }

  // --- Organic landing pages (segments + per-page breakdown) ------------
  const pageRows = await runReport({
    dateRanges: [{ startDate: range.from, endDate: range.to }],
    dimensions: [{ name: 'date' }, { name: 'landingPagePlusQueryString' }],
    metrics: [{ name: 'sessions' }],
    dimensionFilter: {
      filter: {
        fieldName: 'sessionDefaultChannelGroup',
        stringFilter: { value: 'Organic Search' },
      },
    },
    limit: 100000,
  });

  for (const row of pageRows) {
    const raw = row.dimensionValues[0].value;
    const path = row.dimensionValues[1].value.split('?')[0];
    const sessions = Number(row.metricValues[0].value);
    const d = new Date(
      Date.UTC(Number(raw.slice(0, 4)), Number(raw.slice(4, 6)) - 1, Number(raw.slice(6, 8)))
    );
    const period = toISO(periodStart(d, granularity));

    const segment = segmentOf(path);
    if (segment) add(segment, period, sessions);

    pages.push({
      page: path,
      metric_key: 'organic_traffic',
      period_start: period,
      granularity,
      value: sessions,
    });
  }

  for (const [id, value] of bucket) {
    const [metric_key, period_start] = id.split('|');
    metrics.push({ metric_key, period_start, granularity, value, source: 'ga4' });
  }

  // Page rows arrive per-day; collapse duplicates into their period.
  const pageBucket = new Map<string, PageRow>();
  for (const p of pages) {
    const id = `${p.page}|${p.metric_key}|${p.period_start}`;
    const existing = pageBucket.get(id);
    if (existing) existing.value += p.value;
    else pageBucket.set(id, { ...p });
  }

  return { metrics, pages: [...pageBucket.values()] };
}
