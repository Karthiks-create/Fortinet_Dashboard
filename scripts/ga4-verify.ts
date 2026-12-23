import { writeFileSync } from 'node:fs';
import dotenv from 'dotenv';
import { UserRefreshClient } from 'google-auth-library';

/**
 * Read-only check of the live GA4 property through the Google Analytics Data API v1.
 *
 *   npx tsx scripts/ga4-verify.ts [--out <file outside the repository>]
 *
 * Prints report figures and quota, never credentials or tokens. Changes nothing.
 */
dotenv.config({ path: '.env.local', quiet: true } as dotenv.DotenvConfigOptions);

type Row = { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] };
type Report = { rows?: Row[]; totals?: Row[]; rowCount?: number; metadata?: Record<string, unknown>; propertyQuota?: Record<string, { consumed?: number; remaining?: number }> };
type Definition = { apiName: string; uiName: string; category?: string; customDefinition?: boolean; deprecatedApiNames?: string[]; blockedReasons?: string[] };
type Range = { startDate: string; endDate: string };

const need = (name: string) => { const value = process.env[name]?.trim(); if (!value) throw new Error(`${name} is not set. Run scripts/ga4-authorize.ts first.`); return value; };
const property = need('GA4_PROPERTY_ID');
const client = new UserRefreshClient({ clientId: need('GA4_CLIENT_ID'), clientSecret: need('GA4_CLIENT_SECRET'), refreshToken: need('GA4_REFRESH_TOKEN') });
const base = `https://analyticsdata.googleapis.com/v1beta/properties/${property}`;

let latestQuota: Report['propertyQuota'];
async function call<T>(action: string, data?: unknown): Promise<T> {
  try { return (await client.request<T>({ url: `${base}${action}`, method: data ? 'POST' : 'GET', data, timeout: 60_000 })).data; } catch (error) {
    const body = (error as { response?: { status?: number; data?: { error?: string | { status?: string; message?: string }; error_description?: string } } }).response;
    const detail = body?.data?.error;
    throw new Error(`${action || '/'}: ${body?.status ?? 'no response'} ${typeof detail === 'string' ? `${detail} ${body?.data?.error_description ?? ''}` : `${detail?.status ?? ''} ${detail?.message ?? ''}`}`.slice(0, 500));
  }
}
const names = (list: string[]) => list.map(name => ({ name }));
async function report(range: Range, metrics: string[], dimensions: string[] = [], extra: Record<string, unknown> = {}) {
  const result = await call<Report>(':runReport', { dateRanges: [range], metrics: names(metrics), dimensions: names(dimensions), returnPropertyQuota: true, ...extra });
  latestQuota = result.propertyQuota ?? latestQuota;
  return result;
}
const table = (result: Report, dimensions: string[], metrics: string[]) => (result.rows ?? []).map(row => Object.fromEntries([...dimensions.map((name, i) => [name, row.dimensionValues?.[i]?.value]), ...metrics.map((name, i) => [name, Number(row.metricValues?.[i]?.value)])]));
/** Everything Google says about limits of the returned data. */
const remarks = (result: Report) => {
  const m = (result.metadata ?? {}) as { dataLossFromOtherRow?: boolean; subjectToThresholding?: boolean; samplingMetadatas?: unknown[]; schemaRestrictionResponse?: unknown; emptyReason?: string };
  return { ...(m.subjectToThresholding ? { thresholding: true } : {}), ...(m.dataLossFromOtherRow ? { otherRow: true } : {}), ...(m.samplingMetadatas?.length ? { sampling: m.samplingMetadatas } : {}), ...(m.schemaRestrictionResponse && Object.keys(m.schemaRestrictionResponse).length ? { restricted: m.schemaRestrictionResponse } : {}), ...(m.emptyReason ? { empty: m.emptyReason } : {}) };
};

const TIME_ZONE = 'America/Los_Angeles';
const iso = (date: Date) => date.toISOString().slice(0, 10);
const shift = (day: string, days: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000));
const today = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());
const TOTALS = ['sessions', 'totalUsers', 'activeUsers', 'engagedSessions', 'engagementRate', 'screenPageViews', 'keyEvents'];
const top = (metric: string, limit: number) => ({ orderBys: [{ metric: { metricName: metric }, desc: true }], limit });

async function main() {
  await client.getAccessToken();
  console.log('Refresh token works: a new access token was issued.');
  const output: Record<string, unknown> = { property, checkedAt: new Date().toISOString(), today };

  // Monday to Sunday, the week the dashboard calls "last calendar week".
  const sunday = shift(today, -(new Date(`${today}T00:00:00Z`).getUTCDay() || 7));
  const recent: Range = { startDate: shift(today, -9), endDate: today };
  const [metadata, daily, hours] = await Promise.all([
    call<{ dimensions: Definition[]; metrics: Definition[] }>('/metadata'),
    report(recent, ['sessions', 'activeUsers', 'screenPageViews'], ['date'], { orderBys: [{ dimension: { dimensionName: 'date' } }] }),
    report({ startDate: shift(today, -3), endDate: today }, ['sessions'], ['dateHour'], { orderBys: [{ dimension: { dimensionName: 'dateHour' }, desc: true }], limit: 80 }),
  ]);
  const days = table(daily, ['date'], ['sessions', 'activeUsers', 'screenPageViews']);
  const lastDay = String(days.at(-1)?.date ?? ''); const latest = lastDay ? `${lastDay.slice(0, 4)}-${lastDay.slice(4, 6)}-${lastDay.slice(6)}` : today;
  output.property_settings = { timeZone: daily.metadata?.timeZone, currency: daily.metadata?.currencyCode };
  output.recent_days = days; output.newest_hour = table(hours, ['dateHour'], ['sessions'])[0] ?? null;

  const periods: Record<string, Range> = { november_2026: { startDate: '2026-11-01', endDate: '2026-11-30' }, previous_calendar_week: { startDate: shift(sunday, -6), endDate: sunday }, latest_date: { startDate: latest, endDate: latest } };
  for (const [name, range] of Object.entries(periods)) {
    const [totals, channels] = await Promise.all([report(range, TOTALS), report(range, ['sessions'], ['sessionDefaultChannelGroup'], top('sessions', 50))]);
    const byChannel = table(channels, ['channel'], ['sessions']); const channel = (label: string) => byChannel.find(row => row.channel === label)?.sessions ?? 0;
    output[name] = { range, ...table(totals, [], TOTALS)[0], organicSearchSessions: channel('Organic Search'), directSessions: channel('Direct'), referralSessions: channel('Referral'), channels: byChannel, remarks: { totals: remarks(totals), channels: remarks(channels) } };
  }

  const november = periods.november_2026;
  const LANDING = ['sessions', 'activeUsers', 'engagementRate', 'keyEvents']; const SOURCE = ['sessions', 'totalUsers', 'engagedSessions', 'keyEvents'];
  const [landing, source, events] = await Promise.all([report(november, LANDING, ['landingPage'], top('sessions', 10)), report(november, SOURCE, ['sessionSourceMedium'], top('sessions', 10)), report(november, ['keyEvents', 'eventCount'], ['eventName'], top('keyEvents', 15))]);
  output.landing_pages = { rows: table(landing, ['landingPage'], LANDING), rowCount: landing.rowCount, remarks: remarks(landing) };
  output.source_medium = { rows: table(source, ['sessionSourceMedium'], SOURCE), rowCount: source.rowCount, remarks: remarks(source) };
  output.key_events = { rows: table(events, ['eventName'], ['keyEvents', 'eventCount']), eventNames: events.rowCount, remarks: remarks(events) };

  // Which requested combinations does Google refuse? (A check, not a report.)
  const compatibility: Record<string, string> = {};
  for (const [label, dimensions, metrics] of [['landing page', ['landingPage'], TOTALS], ['source / medium', ['sessionSourceMedium'], TOTALS], ['channel', ['sessionDefaultChannelGroup'], TOTALS], ['page', ['pagePath'], TOTALS], ['country and device', ['country', 'deviceCategory'], TOTALS], ['event name', ['eventName'], TOTALS], ['Search Console query', ['organicGoogleSearchQuery'], ['organicGoogleSearchClicks', 'sessions']], ['Search Console landing page', ['landingPagePlusQueryString'], ['organicGoogleSearchClicks', 'organicGoogleSearchImpressions']]] as [string, string[], string[]][]) {
    try {
      const result = await call<{ dimensionCompatibilities?: { compatibility: string; dimensionMetadata: Definition }[]; metricCompatibilities?: { compatibility: string; metricMetadata: Definition }[] }>(':checkCompatibility', { dimensions: names(dimensions), metrics: names(metrics), compatibilityFilter: 'INCOMPATIBLE' });
      const refused = [...(result.dimensionCompatibilities ?? []).map(item => item.dimensionMetadata.apiName), ...(result.metricCompatibilities ?? []).map(item => item.metricMetadata.apiName)].filter(name => dimensions.includes(name) || metrics.includes(name));
      compatibility[label] = refused.length ? `incompatible: ${refused.join(', ')}` : 'compatible';
    } catch (error) { compatibility[label] = `refused: ${(error as Error).message}`; }
  }
  output.compatibility = compatibility;

  const custom = (list: Definition[]) => list.filter(item => item.customDefinition).map(item => ({ apiName: item.apiName, uiName: item.uiName }));
  const categories = (list: Definition[]) => list.reduce<Record<string, number>>((all, item) => { const key = item.category ?? 'Other'; all[key] = (all[key] ?? 0) + 1; return all; }, {});
  output.available = { dimensions: metadata.dimensions.length, metrics: metadata.metrics.length, dimensionCategories: categories(metadata.dimensions), metricCategories: categories(metadata.metrics), customDimensions: custom(metadata.dimensions), customMetrics: custom(metadata.metrics), blockedMetrics: metadata.metrics.filter(item => item.blockedReasons?.length).map(item => `${item.apiName}: ${item.blockedReasons!.join(', ')}`) };
  output.quota = latestQuota;

  const text = JSON.stringify(output, null, 1);
  const at = process.argv.indexOf('--out'); if (at > 0) writeFileSync(process.argv[at + 1], text);
  console.log(text);
}

main().catch(error => { console.error('GA4 check stopped:', error instanceof Error ? error.message : 'unknown error'); process.exitCode = 1; });
