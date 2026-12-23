'use client';

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Cell,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useMemo, useState } from 'react';
import { METRIC_BY_KEY, type Unit } from '@/lib/metrics';
import { compact, formatExact, formatValue } from '@/lib/format';
import { formatPeriodLabel } from '@/lib/periods';
import type { SeriesPoint } from '@/lib/report-types';
import { trendStatus } from '@/lib/assistant';
import { FULL_SUFFIX, PARTIAL_SUFFIX, panelTicks, planChartPanels, splitPartialPoints, stepDecimals, type ChartPanel } from '@/lib/chart-plan';
import { CHART_COLORS } from './types';

interface Props {
  metrics: string[];
  series: SeriesPoint[];
  chart: 'line' | 'area' | 'bar';
  indexed: boolean;
  granularity: 'day' | 'week' | 'month';
  source?: string;
  /** Pixel height of each panel's plot. Presentation slides pass a taller value. */
  height?: number;
}

type Row = SeriesPoint & { label: string; detail: string; partial: number };

const axisTick = { fill: '#5d6670', fontSize: 11 };
const tooltipStyle = { borderRadius: 12, border: '1px solid #e4e6e9', fontSize: 12, boxShadow: '0 6px 24px rgba(0,0,0,0.08)' };

function fullDate(period: string) {
  const date = new Date(`${period}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? period : date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** Tick labels with exactly the decimals the step needs, so labels are even and unambiguous. */
export function axisFormatter(unit: Unit, step = 1) {
  const decimals = stepDecimals(step);
  return (value: number) => (unit === 'percent' ? `${value.toFixed(decimals)}%` : unit === 'position' ? value.toFixed(Math.max(decimals, 1)) : unit === 'currency' ? `$${compact(value)}` : compact(value));
}

/**
 * Trend as small multiples: one panel per metric, each with its own axis,
 * so no metric is flattened by another's scale. Normalized mode keeps one
 * shared axis and says plainly that it shows % change, not actual values.
 */
export function TrendChart({ metrics, series, chart, indexed, granularity, source, height }: Props) {
  const status = trendStatus(metrics, series);
  const plan = useMemo(() => planChartPanels(metrics, series, indexed), [metrics, series, indexed]);

  const rows: Row[] = useMemo(() => {
    const base = series.map((point) => ({
      ...point,
      label: typeof point.label === 'string' ? point.label : formatPeriodLabel(point.period, granularity),
      detail: typeof point.detail === 'string' ? point.detail : granularity === 'day' ? fullDate(point.period) : String(point.period),
      partial: point.partial === 1 ? 1 : 0,
    })) as Row[];
    if (!indexed) return base;
    const keys = plan.panels.flatMap((panel) => panel.metrics);
    const first: Record<string, number> = {};
    for (const key of keys) {
      const found = series.find((point) => typeof point[key] === 'number' && Number.isFinite(point[key]) && point[key] !== 0);
      first[key] = typeof found?.[key] === 'number' ? (found[key] as number) : 1;
    }
    return base.map((row, index) => {
      const next: Row = { ...row };
      for (const key of keys) {
        const value = series[index][key];
        next[`__actual_${key}`] = typeof value === 'number' ? value : null;
        next[key] = typeof value === 'number' && Number.isFinite(value) ? ((value - first[key]) / first[key]) * 100 : null;
      }
      return next;
    });
  }, [series, granularity, indexed, plan]);

  if (status === 'empty') {
    return (
      <div className="rounded-xl border border-dashed border-edge bg-white px-4 py-8 text-center">
        <p className="text-sm font-medium text-ink">No chartable data is available for this response.</p>
        <p className="mt-1 text-xs text-muted">The source returned no numeric series for the selected metrics.</p>
      </div>
    );
  }

  if (status === 'single-snapshot') {
    return (
      <div className="rounded-xl border border-dashed border-edge bg-white px-4 py-8 text-center">
        <p className="text-sm font-medium text-ink">Single snapshot available</p>
        <p className="mt-1 text-xs text-muted">A trend needs at least two reporting periods. No trend has been inferred.</p>
      </div>
    );
  }

  const hasPartial = rows.some((row) => row.partial === 1);

  return (
    <div data-chart-mode={plan.mode}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className={`font-mono text-[11px] ${plan.mode === 'normalized' ? 'font-semibold text-warn' : 'text-muted'}`}>
          {plan.note} Hover for exact values.
        </span>
        {source && <span className="pill border border-line bg-canvas font-mono text-[10px] text-muted">{source}</span>}
      </div>

      {plan.mode === 'normalized' ? (
        <NormalizedPanel panel={plan.panels[0]} rows={rows} chart={chart} height={height ?? 320} />
      ) : (
        <div className={`grid gap-4 ${plan.panels.length > 1 ? 'lg:grid-cols-2' : ''}`}>
          {plan.panels.map((panel, index) => (
            <MetricPanel key={panel.metrics.join('|')} panel={panel} rows={rows} chart={chart} height={height ? Math.round(height * 0.7) : 220} colour={CHART_COLORS[index % CHART_COLORS.length]} />
          ))}
        </div>
      )}

      {hasPartial && (
        <p className="mt-2 font-mono text-[10px] text-muted">
          Partial periods (labels marked *) are shown as separate hollow markers that are not connected to the trend line: they cover fewer days, so their totals are not comparable with full periods. Exact values are in the tables and CSV.
        </p>
      )}
    </div>
  );
}

function FullDot(props: { cx?: number; cy?: number; stroke?: string; value?: number | null }) {
  const { cx, cy, stroke, value } = props;
  if (value === null || value === undefined || cx === undefined || cy === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return <g />;
  return <circle cx={cx} cy={cy} r={2.5} fill={stroke} stroke={stroke} />;
}

function HollowMarker(props: { cx?: number; cy?: number; stroke?: string; value?: number | null }) {
  const { cx, cy, stroke, value } = props;
  if (value === null || value === undefined || cx === undefined || cy === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return <g />;
  return <circle cx={cx} cy={cy} r={4.5} fill="#fff" stroke={stroke} strokeWidth={2} strokeDasharray="2 1.5" data-partial-marker />;
}

/** "week" or "month" when the partial points are weeks or months, otherwise the generic "period". */
function partialUnit(rows: Row[]) {
  if (rows.some((row) => row.partial === 1 && /partial week/.test(row.detail))) return 'week';
  return rows.some((row) => row.partial === 1 && /partial month/.test(row.detail)) ? 'month' : 'period';
}

function MetricPanel({ panel, rows, chart, height, colour }: { panel: ChartPanel; rows: Row[]; chart: 'line' | 'area' | 'bar'; height: number; colour: string }) {
  const key = panel.metrics[0];
  const def = METRIC_BY_KEY[key];
  const label = def?.label ?? key;
  const unit = panel.unit;
  const ticks = panelTicks(panel, rows);
  const domain: [number, number] = [ticks[0], ticks[ticks.length - 1]];
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  const Root = chart === 'area' ? AreaChart : chart === 'bar' ? BarChart : LineChart;
  const hasPartial = rows.some((row) => row.partial === 1);
  const fullCount = rows.filter((row) => row.partial !== 1).length;
  const showDots = rows.length <= 16 || hasPartial;
  const data = hasPartial ? splitPartialPoints(rows, [key]) : rows;
  const fullKey = hasPartial ? `${key}${FULL_SUFFIX}` : key;
  const partialKey = `${key}${PARTIAL_SUFFIX}`;
  const period = partialUnit(rows);
  const format = (value: number, name: string) => {
    const partial = name === partialKey;
    return [
      `${formatValue(value, unit)}  (exact ${formatExact(value, unit)})${partial ? ` · partial ${period}: covers fewer days, not comparable with full ${period}s` : ''}`,
      partial ? `${label} · partial ${period}` : label,
    ];
  };
  return (
    <figure className="rounded-xl border border-line bg-white p-3" data-metric-panel={key} data-axis-reversed={panel.reversed ? 'true' : 'false'}>
      <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-sm font-medium text-ink">{panel.title}</span>
        <span className={`font-mono text-[10px] ${panel.reversed ? 'text-warn' : 'text-muted'}`}>{panel.axisNote}</span>
      </figcaption>
      <div className="w-full" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <Root data={data} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
            <CartesianGrid stroke="#e4e6e9" vertical={false} />
            <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={{ stroke: '#e4e6e9' }} minTickGap={18} />
            <YAxis tick={axisTick} tickLine={false} axisLine={false} width={58} tickFormatter={axisFormatter(unit, step)} domain={domain} ticks={ticks} interval={0} reversed={panel.reversed} allowDecimals />
            <Tooltip
              cursor={{ stroke: '#9aa3ac', strokeWidth: 1 }}
              contentStyle={tooltipStyle}
              labelFormatter={(_label, payload) => {
                const row = payload?.[0]?.payload as Row | undefined;
                return row ? row.detail : String(_label);
              }}
              formatter={format}
            />
            {chart === 'bar' ? (
              <Bar dataKey={key} fill={colour} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false}>
                {rows.map((row, index) => <Cell key={index} fillOpacity={row.partial === 1 ? 0.3 : 1} stroke={row.partial === 1 ? colour : undefined} strokeDasharray={row.partial === 1 ? '3 2' : undefined} />)}
              </Bar>
            ) : chart === 'area' ? (
              <Area type="monotone" dataKey={fullKey} stroke={colour} fill={colour} fillOpacity={0.14} strokeWidth={2} dot={showDots ? <FullDot /> : false} connectNulls={false} isAnimationActive={false} />
            ) : (
              <Line type="monotone" dataKey={fullKey} stroke={colour} strokeWidth={2} dot={showDots ? <FullDot /> : false} activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }} connectNulls={false} isAnimationActive={false} />
            )}
            {hasPartial && chart !== 'bar' && (
              <Line dataKey={partialKey} stroke={colour} strokeWidth={0} dot={<HollowMarker />} activeDot={{ r: 5, fill: '#fff', stroke: colour, strokeWidth: 2 }} isAnimationActive={false} legendType="none" />
            )}
          </Root>
        </ResponsiveContainer>
      </div>
      {hasPartial && (
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted" data-partial-legend>
          <span className="inline-flex items-center gap-1.5"><svg width="18" height="8" aria-hidden="true"><line x1="0" y1="4" x2="18" y2="4" stroke={colour} strokeWidth="2" /></svg>Full {period}s ({fullCount}), connected</span>
          <span className="inline-flex items-center gap-1.5"><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" fill="#fff" stroke={colour} strokeWidth="2" strokeDasharray="2 1.5" /></svg>Partial {period} (fewer days, not connected, not comparable)</span>
        </div>
      )}
    </figure>
  );
}

function NormalizedPanel({ panel, rows, chart, height }: { panel: ChartPanel; rows: Row[]; chart: 'line' | 'area' | 'bar'; height: number }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setHidden((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const Root = chart === 'area' ? AreaChart : chart === 'bar' ? BarChart : LineChart;
  return (
    <figure className="rounded-xl border border-warn/40 bg-white p-3" data-metric-panel="normalized">
      <figcaption className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-warn">{panel.axisNote}</figcaption>
      <div className="w-full" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <Root data={rows} margin={{ top: 8, right: 16, bottom: 4, left: 4 }}>
            <CartesianGrid stroke="#e4e6e9" vertical={false} />
            <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={{ stroke: '#e4e6e9' }} minTickGap={24} />
            <YAxis tick={axisTick} tickLine={false} axisLine={false} width={56} tickFormatter={(value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(0)}%`} />
            <Tooltip
              contentStyle={tooltipStyle}
              labelFormatter={(_label, payload) => (payload?.[0]?.payload as Row | undefined)?.detail ?? String(_label)}
              formatter={(value: number, name: string, item: { payload?: Row }) => {
                const def = METRIC_BY_KEY[name];
                const actual = item?.payload?.[`__actual_${name}`];
                return [`${value >= 0 ? '+' : ''}${value.toFixed(1)}% vs first period (actual ${typeof actual === 'number' ? formatValue(actual, def?.unit ?? 'count') : '—'})`, def?.label ?? name];
              }}
            />
            <Legend
              verticalAlign="bottom"
              height={36}
              onClick={(entry: { dataKey?: unknown }) => toggle(String(entry.dataKey))}
              formatter={(value: string) => <span className={`cursor-pointer text-xs ${hidden.has(value) ? 'text-muted line-through' : 'text-ink'}`}>{METRIC_BY_KEY[value]?.label ?? value}</span>}
            />
            {panel.metrics.map((key, index) => {
              const colour = CHART_COLORS[index % CHART_COLORS.length];
              if (chart === 'bar') return <Bar key={key} dataKey={key} fill={colour} hide={hidden.has(key)} radius={[4, 4, 0, 0]} maxBarSize={28} />;
              if (chart === 'area') return <Area key={key} type="monotone" dataKey={key} stroke={colour} fill={colour} fillOpacity={0.14} strokeWidth={2} dot={false} hide={hidden.has(key)} connectNulls />;
              return <Line key={key} type="monotone" dataKey={key} stroke={colour} strokeWidth={2} dot={false} hide={hidden.has(key)} connectNulls />;
            })}
          </Root>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
