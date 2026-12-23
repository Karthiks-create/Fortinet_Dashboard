import { METRIC_BY_KEY, type Unit } from './metrics';
import { chartableMetrics } from './assistant';
import type { SeriesPoint } from './report-types';

/**
 * Decides how a multi-metric trend is drawn so that no metric is flattened by
 * another's scale:
 * - actual values: every metric gets its own panel and Y-axis (small multiples);
 *   counts and rates start at zero, average position is inverted (lower is better);
 * - normalized (indexed) mode: one shared axis, explicitly labelled as % change
 *   from the first period and not actual values.
 * Actual values are never transformed.
 */
export type ChartPanel = { metrics: string[]; unit: Unit; reversed: boolean; zeroBaseline: boolean; title: string; axisNote: string };
export type ChartPlan = { mode: 'normalized' | 'single' | 'split'; panels: ChartPanel[]; note: string };

export const NORMALIZED_NOTE = 'Normalized values: % change from the first period. These are not actual metric values.';
const UNIT_NOTE: Record<Unit, string> = { count: 'Actual values', percent: 'Actual values, %', position: 'Lower is better · axis inverted so improvement points up', currency: 'Actual values, USD' };

export function planChartPanels(metrics: readonly string[], series: readonly SeriesPoint[], indexed: boolean): ChartPlan {
  const chartable = chartableMetrics([...metrics], [...series]);
  const label = (key: string) => METRIC_BY_KEY[key]?.label ?? key;
  if (indexed) {
    return { mode: 'normalized', note: NORMALIZED_NOTE, panels: [{ metrics: chartable, unit: 'percent', reversed: false, zeroBaseline: false, title: 'Normalized change from first period', axisNote: 'Normalized · % change from first period, not actual values' }] };
  }
  const panels: ChartPanel[] = chartable.map(key => {
    const unit = METRIC_BY_KEY[key]?.unit ?? 'count';
    return { metrics: [key], unit, reversed: unit === 'position', zeroBaseline: unit !== 'position', title: label(key), axisNote: UNIT_NOTE[unit] };
  });
  return { mode: panels.length > 1 ? 'split' : 'single', panels, note: panels.length > 1 ? 'Each metric has its own chart and axis, showing actual values.' : 'Actual values.' };
}

/**
 * Evenly spaced, rounded Y-axis ticks for a panel (steps of 1, 2, 2.5 or 5 x
 * 10^n). Counts and rates start at zero; position is padded around its data.
 */
export function panelTicks(panel: ChartPanel, series: readonly SeriesPoint[], target = 5): number[] {
  const values = series.flatMap(point => panel.metrics.map(key => point[key])).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (!values.length) return [0, 1];
  const min = Math.min(...values); const max = Math.max(...values);
  const low = panel.zeroBaseline && min >= 0 ? 0 : min;
  const span = Math.max(max - low, Math.abs(max) * 0.02, 1e-6);
  const step = niceStep(span / target);
  let first = Math.floor(low / step) * step;
  if (!panel.zeroBaseline && first === min) first -= step;
  if (panel.unit === 'position') first = Math.max(first, 1);
  let last = Math.ceil(max / step) * step;
  if (!panel.zeroBaseline && last === max) last += step;
  const ticks: number[] = [];
  for (let value = first; value <= last + step / 1000; value += step) ticks.push(Number(value.toFixed(10)));
  return ticks;
}

export function panelDomain(panel: ChartPanel, series: readonly SeriesPoint[]): [number, number] {
  const ticks = panelTicks(panel, series);
  return [ticks[0], ticks[ticks.length - 1]];
}

/** Decimals needed to label a tick step unambiguously (0.25 -> 2, 0.5 -> 1, 20000 -> 0). */
export function stepDecimals(step: number) {
  for (let decimals = 0; decimals <= 4; decimals += 1) if (Math.abs(Number(step.toFixed(decimals)) - step) < 1e-9) return decimals;
  return 4;
}

function niceStep(raw: number) {
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10) * power;
}

export const FULL_SUFFIX = '__full';
export const PARTIAL_SUFFIX = '__partial';

/**
 * Separates partial-period points (point.partial === 1) from the full-period
 * trend: `<key>__full` holds full periods only (so the trend line never
 * connects to a partial point) and `<key>__partial` holds partial periods only
 * (drawn as unconnected hollow markers). The original `<key>` values are kept
 * unchanged for axes, tooltips and exports.
 */
export function splitPartialPoints<T extends SeriesPoint>(series: readonly T[], keys: readonly string[]): (T & Record<string, number | string | null>)[] {
  return series.map(point => {
    const partial = point.partial === 1;
    const extra: Record<string, number | null> = {};
    for (const key of keys) {
      const value = typeof point[key] === 'number' ? (point[key] as number) : null;
      extra[`${key}${FULL_SUFFIX}`] = partial ? null : value;
      extra[`${key}${PARTIAL_SUFFIX}`] = partial ? value : null;
    }
    return { ...point, ...extra };
  });
}
