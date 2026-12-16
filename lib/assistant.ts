import type { SeriesPoint } from './report-types';

export type AssistantSource = 'GSC' | 'Semrush';

/** Explicit cross-source wording takes precedence over the sidebar source. */
export function assistantSources(selected: readonly string[] | undefined, prompt: string): AssistantSource[] {
  const sources = [...new Set((selected ?? []).filter((source): source is AssistantSource => source === 'GSC' || source === 'Semrush'))];
  const asksForBoth = /(?:gsc|search console)[\s\S]*(?:semrush)|(?:semrush)[\s\S]*(?:gsc|search console)|(?:both|compare|versus|vs)[\s\S]*(?:gsc|search console)[\s\S]*(?:semrush)|(?:both|compare|versus|vs)[\s\S]*(?:semrush)[\s\S]*(?:gsc|search console)/i.test(prompt);
  if (asksForBoth) return ['GSC', 'Semrush'];
  return sources.length ? sources : ['GSC'];
}

export function chartableMetrics(metrics: readonly string[], series: readonly SeriesPoint[]): string[] {
  return metrics.filter((metric) => series.some((point) => typeof point[metric] === 'number' && Number.isFinite(point[metric])));
}

export type TrendStatus = 'ready' | 'single-snapshot' | 'empty';

export function trendStatus(metrics: readonly string[], series: readonly SeriesPoint[]): TrendStatus {
  const chartable = chartableMetrics(metrics, series);
  if (!chartable.length) return 'empty';
  if (series.length < 2) return 'single-snapshot';
  return 'ready';
}
