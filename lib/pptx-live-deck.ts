import { ga4Report } from './ga4/service';
import type { Ga4ReportId } from './ga4/reports';
import type { DeckSpec } from './deck-spec';
import { liveDeck } from './live-deck';
import { parseISO, periodStart, periodsBetween, toISO } from './periods';
import type { MetricTotal, ResolvedDeck, SeriesPoint } from './report-types';
import type { ReportPayload } from './provider-report';

const GSC_METRICS = new Set(['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position']);
const GA4_SESSION_REPORT: Record<string, Ga4ReportId> = {
  overall_traffic: 'all',
  organic_traffic: 'organic',
  direct_traffic: 'direct',
  llm_traffic: 'llm',
};
const GA4_SESSION_ID = 'ga4-sessions';
const GA4_GRAIN = { day: 'Daily', week: 'Weekly', month: 'Monthly' } as const;

const requestedMetrics = (spec: DeckSpec) => [...new Set(spec.slides.flatMap(slide => 'metrics' in slide ? slide.metrics : 'metric' in slide ? [slide.metric] : []))];
const sessionValue = (report: ReportPayload, values: (number | null)[]) => {
  const index = report.metrics.findIndex(metric => metric.id === GA4_SESSION_ID);
  return index < 0 ? null : values[index] ?? null;
};

/** Resolve common GA4 session metrics alongside GSC for the live PPTX path. */
export async function pptxLiveDeck(spec: DeckSpec): Promise<ResolvedDeck> {
  const requested = requestedMetrics(spec);
  const gscMetrics = requested.filter(key => GSC_METRICS.has(key));
  const ga4Metrics = requested.filter(key => key in GA4_SESSION_REPORT);
  const unsupported = requested.filter(key => !GSC_METRICS.has(key) && !(key in GA4_SESSION_REPORT));
  if (unsupported.length) throw new Error(`This live export does not support these metrics yet: ${unsupported.join(', ')}`);
  if (!gscMetrics.length || !ga4Metrics.length) return liveDeck(spec, { generateNarrativeInsights: false });

  const gscSpec: DeckSpec = {
    ...spec,
    slides: [{ type: 'kpi_tiles', title: 'Search and traffic performance', metrics: gscMetrics }],
  };
  const deck = await liveDeck(gscSpec, { generateNarrativeInsights: false });
  const compare = spec.compare === 'prev_year' ? 'year' : 'previous';
  const reports = new Map<Ga4ReportId, ReportPayload>();
  await Promise.all([...new Set(ga4Metrics.map(key => GA4_SESSION_REPORT[key]))].map(async reportId => {
    reports.set(reportId, await ga4Report({
      report: reportId,
      range: { start: spec.range.from, end: spec.range.to },
      grain: GA4_GRAIN[spec.granularity],
      compare,
      filters: {},
    }));
  }));

  const totals = new Map<string, MetricTotal>();
  for (const key of ga4Metrics) {
    const report = reports.get(GA4_SESSION_REPORT[key])!;
    const current = sessionValue(report, report.totals);
    const previous = spec.compare === 'none' ? null : sessionValue(report, report.previous);
    totals.set(key, {
      key,
      current,
      previous,
      pctChange: current !== null && previous !== null && previous !== 0 ? ((current - previous) / previous) * 100 : null,
      perPeriod: current,
      goalProgress: null,
    });
  }

  const kpis = deck.slides.find(slide => slide.type === 'kpi_tiles');
  if (kpis?.type === 'kpi_tiles') {
    const existing = new Map(kpis.totals.map(total => [total.key, total]));
    kpis.totals = requested.map(key => totals.get(key) ?? existing.get(key)).filter((item): item is MetricTotal => Boolean(item));
  }

  const gscSeries = deck.slides.find(slide => slide.type === 'trend_chart');
  if (gscSeries?.type === 'trend_chart') {
    const periods = periodsBetween(spec.range, spec.granularity);
    const gscByPeriod = new Map<string, { clicks: number; impressions: number; positionTotal: number }>();
    for (const point of gscSeries.series) {
      const start = toISO(periodStart(parseISO(point.period), spec.granularity));
      const current = gscByPeriod.get(start) ?? { clicks: 0, impressions: 0, positionTotal: 0 };
      const impressions = Number(point.gsc_impressions ?? 0);
      current.clicks += Number(point.gsc_clicks ?? 0);
      current.impressions += impressions;
      current.positionTotal += Number(point.gsc_position ?? 0) * impressions;
      gscByPeriod.set(start, current);
    }
    const ga4ByMetric = new Map<string, Map<string, number | null>>();
    for (const key of ga4Metrics) {
      const report = reports.get(GA4_SESSION_REPORT[key])!;
      const values = new Map<string, number | null>();
      for (const point of report.now) values.set(toISO(periodStart(parseISO(point.date), spec.granularity)), sessionValue(report, point.values));
      ga4ByMetric.set(key, values);
    }
    gscSeries.metrics = requested;
    gscSeries.subtitle = 'Google Search Console clicks and Google Analytics 4 sessions.';
    gscSeries.series = periods.map(period => {
      const gsc = gscByPeriod.get(period);
      const values: SeriesPoint = { period };
      for (const key of requested) {
        if (key === 'gsc_clicks') values[key] = gsc?.clicks ?? 0;
        else if (key === 'gsc_impressions') values[key] = gsc?.impressions ?? 0;
        else if (key === 'gsc_ctr') values[key] = gsc?.impressions ? gsc.clicks / gsc.impressions * 100 : 0;
        else if (key === 'gsc_position') values[key] = gsc?.impressions ? gsc.positionTotal / gsc.impressions : 0;
        else values[key] = ga4ByMetric.get(key)?.get(period) ?? null;
      }
      return values;
    });
  }

  deck.spec = spec;
  deck.dataStatus.sources = [
    ...deck.dataStatus.sources,
    ...[...new Map(ga4Metrics.map(key => {
      const report = reports.get(GA4_SESSION_REPORT[key])!;
      return [GA4_SESSION_REPORT[key], { source: 'ga4', lastSync: report.fetchedAt ?? new Date().toISOString() }];
    })).values()],
  ];
  deck.subtitle = `Live Google Search Console and Google Analytics 4 report · ${spec.range.from} to ${spec.range.to}`;
  deck.liveReport = { gsc: deck.liveReport, ga4: Object.fromEntries(reports) };
  return deck;
}
