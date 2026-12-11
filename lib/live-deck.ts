import { generateInsights } from './claude';
import { getLiveGscReport, type LiveRange, type LiveReport } from './live-reporting';
import type { DeckSpec } from './deck-spec';
import type { ResolvedDeck } from './report-types';

const GSC_KEYS = ['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position'];
function formatRange(range: LiveRange) { return `${range.from} to ${range.to}`; }
function periodBefore(range: LiveRange): LiveRange { const end = new Date(`${range.from}T00:00:00Z`); const length = Math.round((new Date(`${range.to}T00:00:00Z`).getTime() - end.getTime()) / 86400000) + 1; end.setUTCDate(end.getUTCDate() - 1); const start = new Date(end); start.setUTCDate(start.getUTCDate() - length + 1); return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) }; }
function metric(key: string, report: LiveReport, previous: LiveReport | null) { const map: Record<string, number> = { gsc_clicks: report.totals.clicks, gsc_impressions: report.totals.impressions, gsc_ctr: report.totals.ctr * 100, gsc_position: report.totals.position }; const previousMap: Record<string, number> = previous ? { gsc_clicks: previous.totals.clicks, gsc_impressions: previous.totals.impressions, gsc_ctr: previous.totals.ctr * 100, gsc_position: previous.totals.position } : {}; const current = map[key] ?? null; const prior = previousMap[key] ?? null; return { key, current, previous: prior, pctChange: current !== null && prior ? ((current - prior) / prior) * 100 : null, perPeriod: current, goalProgress: null }; }

export async function liveDeck(spec: DeckSpec): Promise<ResolvedDeck> {
  const requested = [...new Set(spec.slides.flatMap((s: any) => s.metrics ?? (s.metric ? [s.metric] : [])))]; const unsupported = requested.filter((key) => !GSC_KEYS.includes(key)); if (unsupported.length) throw new Error(`This live demonstration currently supports GSC metrics only. Unsupported metrics: ${unsupported.join(', ')}`);
  const report = await getLiveGscReport(spec.range); const previous = spec.compare === 'none' ? null : await getLiveGscReport(periodBefore(spec.range)); const totals = requested.map((key) => metric(key, report, previous));
  const insightInput = totals.map((t) => ({ ...t, current: t.current, previous: t.previous, pctChange: t.pctChange })); const insights = await generateInsights(insightInput as any, spec.range, spec.granularity, 'the previous period of equal length').catch(() => []);
  const series = report.trend.map((row) => ({ period: row.date!, gsc_clicks: row.clicks, gsc_impressions: row.impressions, gsc_ctr: row.ctr * 100, gsc_position: row.position }));
  const slides = [{ section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'insights', title: 'Key Insights', insights }, { section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'kpi_tiles', title: 'Search Performance', totals }, { section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'trend_chart', title: 'Performance Timeline', subtitle: 'Daily actual data from Google Search Console.', chart: 'line', indexed: false, metrics: requested, series }] as any;
  return { title: spec.title, subtitle: `Live Google Search Console report · ${formatRange(report.range)}`, range: report.range, comparisonRange: previous?.range ?? null, rangeLabel: formatRange(report.range), granularity: spec.granularity, compare: spec.compare, slides, sections: [{ key: 'traffic', index: '03', label: 'Traffic', slides: [0, 1, 2] }], spec, dataStatus: { sources: [{ source: 'gsc', lastSync: report.fetchedAt }], sampleMetrics: [] }, liveReport: report };
}
