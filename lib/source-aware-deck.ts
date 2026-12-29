import { generateInsights } from './claude';
import { semrushAiAuthorized } from './provider-access';
import type { SemrushAiContext } from './semrush-ai-context';
import type { DeckSpec } from './deck-spec';
import type { MetricTotal, ResolvedDeck, ResolvedSlide, SeriesPoint } from './report-types';

const n = (value: unknown) => { const parsed = typeof value === 'number' ? value : Number(String(value ?? '').replaceAll(',', '')); return Number.isFinite(parsed) ? parsed : null; };
const metricTotal = (key: string, current: number | null): MetricTotal => ({ key, current, previous: null, pctChange: null, perPeriod: current, goalProgress: null });
const rangeFor = (context: SemrushAiContext) => context.snapshot.reportingPeriod ? { from: `${context.snapshot.reportingPeriod}-01`, to: `${context.snapshot.reportingPeriod}-28` } : { from: context.snapshot.retrievedAt.slice(0, 10), to: context.snapshot.retrievedAt.slice(0, 10) };
function localInsights(totals: MetricTotal[]) {
  return totals.filter(total => total.current !== null).slice(0, 3).map(total => ({ tone: 'neutral' as const, label: 'VERIFIED SOURCE DATA', body: `${total.key} is reported from the selected stored connector snapshot. No comparison is shown because an equivalent comparison period is unavailable.` }));
}

function requestedKeys(prompt: string, context: SemrushAiContext, combined: boolean): string[] {
  const text = prompt.toLowerCase();
  const keys: string[] = [];
  if (combined || /gsc|search console|click|impression|ctr/.test(text)) keys.push('gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position');
  if (/rank|keyword|traffic|competitor|landing|subdomain|semrush|organic/.test(text) || !keys.length) {
    keys.push('overall_keywords_semrush', 'semrush_organic_traffic', 'semrush_rank', 'semrush_traffic_cost');
  }
  if (/distribution|position/.test(text)) keys.push('semrush_top_3_keywords', 'semrush_top_10_keywords');
  return [...new Set(keys)];
}

export async function buildSemrushDeck(prompt: string, context: SemrushAiContext, combined = false, gsc?: { report: any; previous: any | null }, useAiInsights = true): Promise<ResolvedDeck> {
  const aggregate = context.aggregate;
  const keys = requestedKeys(prompt, context, combined);
  const semrushValues: Record<string, number | null> = {
    overall_keywords_semrush: n(aggregate.organic_keywords), semrush_organic_traffic: n(aggregate.organic_traffic), semrush_rank: n(aggregate.rank), semrush_traffic_cost: n(aggregate.organic_cost ?? aggregate.organic_traffic_cost),
    semrush_top_3_keywords: n(aggregate.positions_1_3), semrush_top_10_keywords: (n(aggregate.positions_1_3) ?? 0) + (n(aggregate.positions_4_10) ?? 0),
  };
  const totals: MetricTotal[] = [];
  const series: SeriesPoint[] = [];
  const range = rangeFor(context);
  for (const key of keys) {
    if (key.startsWith('gsc_') && gsc) {
      const map: Record<string, number | null> = { gsc_clicks: gsc.report.totals.clicks, gsc_impressions: gsc.report.totals.impressions, gsc_ctr: gsc.report.totals.ctr * 100, gsc_position: gsc.report.totals.position };
      totals.push(metricTotal(key, map[key]));
    } else if (!key.startsWith('gsc_')) totals.push(metricTotal(key, semrushValues[key] ?? null));
  }
  if (gsc) {
    for (const point of gsc.report.trend) series.push({ period: point.date, gsc_clicks: point.clicks, gsc_impressions: point.impressions, gsc_ctr: point.ctr * 100, gsc_position: point.position });
  } else series.push({ period: context.snapshot.reportingPeriod ?? 'latest', ...Object.fromEntries(keys.filter(key => !key.startsWith('gsc_')).map(key => [key, semrushValues[key] ?? null])) });
  const trendMetrics = gsc ? keys.filter(key => key.startsWith('gsc_')) : keys.filter(key => !key.startsWith('gsc_'));
  const hasTrend = series.length > 1 && trendMetrics.some(key => series.some(point => typeof point[key] === 'number' && Number.isFinite(point[key])));
  const allowClientDataToAi = process.env.AI_CLIENT_DATA_AUTHORIZED === 'true' && semrushAiAuthorized();
  const insights = useAiInsights && allowClientDataToAi ? await generateInsights(totals, range, context.snapshot.reportingPeriod ? 'month' : 'day', 'no comparison available').catch(() => localInsights(totals)) : localInsights(totals);
  const spec: DeckSpec = { title: combined ? 'GSC and Semrush performance' : 'Semrush performance', subtitle: `Source-aware report for Fortinet · ${context.snapshot.reportingPeriod ?? 'latest snapshot'}`, range, granularity: context.snapshot.reportingPeriod ? 'month' : 'day', compare: 'none', slides: [{ type: 'kpi_tiles', title: 'Verified source metrics', metrics: keys as any }, ...(hasTrend ? [{ type: 'trend_chart' as const, title: 'Source trend', metrics: trendMetrics as any, chart: 'line' as const, indexed: false }] : [])] };
  const slides: ResolvedSlide[] = [
    { section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'insights', title: 'Key Insights', insights },
    { section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'kpi_tiles', title: 'Verified source metrics', totals },
    ...(hasTrend ? [{ section: 'traffic' as const, sectionLabel: 'Traffic', sectionIndex: '03', type: 'trend_chart' as const, title: 'Source trend', subtitle: combined ? 'GSC trend shown separately; Semrush aggregate values are not treated as a time series.' : 'Stored Semrush trend.', chart: 'line' as const, indexed: false, metrics: trendMetrics, series }] : []),
  ];
  const keywordRows = context.keywords.slice(0, 20).map(row => ({ page: String(row.keyword), first: n(row.position) ?? 0, last: n(row.position) ?? 0, change: 0, changePct: null }));
  if (keywordRows.length && /keyword|ranking|position/.test(prompt.toLowerCase())) slides.push({ section: 'keywords', sectionLabel: 'Keywords', sectionIndex: '01', type: 'page_table', title: 'Individual keyword rankings', metric: 'semrush_rank', direction: 'gain', rows: keywordRows, total: null, firstPeriod: range.from, lastPeriod: range.to });
  const tableRequests: Array<{ pattern: RegExp; dataset: string; title: string; metric: string; name: (row: Record<string, unknown>) => string; value: (row: Record<string, unknown>) => number | null }> = [
    { pattern: /competitor/, dataset: 'domain_organic_organic', title: 'Organic competitors', metric: 'semrush_organic_traffic', name: row => String(row.domain ?? 'Unknown domain'), value: row => n(row.organic_traffic) },
    { pattern: /landing|page/, dataset: 'resource_organic_unique', title: 'Organic landing pages', metric: 'semrush_organic_traffic', name: row => String(row.url ?? 'Unknown page'), value: row => n(row.traffic) },
    { pattern: /subdomain/, dataset: 'domain_organic_subdomains', title: 'Organic subdomains', metric: 'semrush_organic_traffic', name: row => String(row.url ?? row.subdomain ?? 'Unknown subdomain'), value: row => n(row.traffic) },
  ];
  for (const request of tableRequests) {
    const rows = (context.datasets[request.dataset] ?? []).slice(0, 20).map(row => { const value = request.value(row) ?? 0; return { page: request.name(row), first: value, last: value, change: 0, changePct: null }; });
    if (rows.length && request.pattern.test(prompt.toLowerCase())) slides.push({ section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'page_table', title: request.title, subtitle: 'Limited stored Semrush sample; no historical comparison is implied.', metric: request.metric, direction: 'gain', rows, total: null, firstPeriod: range.from, lastPeriod: range.to });
  }
  return { title: spec.title, subtitle: spec.subtitle, range, comparisonRange: null, rangeLabel: context.snapshot.reportingPeriod ?? 'Latest snapshot · reporting period not supplied', granularity: spec.granularity, compare: 'none', slides, sections: [{ key: 'traffic', index: '03', label: 'Traffic', slides: slides.map((_, i) => i) }], spec, notice: `Semrush values are stored snapshots. Estimated traffic is not GSC clicks; limited datasets and partial ranking distributions are not exhaustive.${hasTrend ? '' : ' No trend is shown because this response has only one reporting point.'}`, dataStatus: { sources: [{ source: 'semrush', lastSync: context.snapshot.retrievedAt }, ...(gsc ? [{ source: 'gsc', lastSync: gsc.report.fetchedAt }] : [])], sampleMetrics: [] } };
}
