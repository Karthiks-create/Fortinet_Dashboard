'use client';

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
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
import { METRIC_BY_KEY } from '@/lib/metrics';
import { compact, formatValue } from '@/lib/format';
import { formatPeriodLabel } from '@/lib/periods';
import type { SeriesPoint } from '@/lib/report-types';
import { chartableMetrics, trendStatus } from '@/lib/assistant';
import { CHART_COLORS } from './types';

interface Props {
  metrics: string[];
  series: SeriesPoint[];
  chart: 'line' | 'area' | 'bar';
  indexed: boolean;
  granularity: 'day' | 'week' | 'month';
  source?: string;
  /** Pixel height of the plot. Presentation slides pass a taller value. */
  height?: number;
}

export function TrendChart({ metrics, series, chart, indexed, granularity, source, height }: Props) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const chartMetrics = chartableMetrics(metrics, series);
  const status = trendStatus(metrics, series);

  const data = useMemo(() => {
    if (!indexed) {
      return series.map((p) => ({ ...p, label: formatPeriodLabel(p.period, granularity) }));
    }
    // Indexed mode: every series starts at 0% so metrics of very different
    // magnitude can share one axis. Never two y-axes.
    const bases: Record<string, number> = {};
    for (const key of chartMetrics) {
      const first = series.find((p) => typeof p[key] === 'number' && Number.isFinite(p[key]) && p[key] !== 0);
      bases[key] = typeof first?.[key] === 'number' ? (first[key] as number) : 1;
    }
    return series.map((p) => {
      const row: Record<string, string | number | null> = {
        period: p.period,
        label: formatPeriodLabel(p.period, granularity),
      };
      for (const key of chartMetrics) {
        const v = p[key];
        row[key] = typeof v === 'number' && Number.isFinite(v) ? ((v - bases[key]) / bases[key]) * 100 : null;
      }
      return row;
    });
  }, [series, chartMetrics, indexed, granularity]);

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

  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const visible = chartMetrics.filter((m) => !hidden.has(m));
  const ChartRoot = chart === 'area' ? AreaChart : chart === 'bar' ? BarChart : LineChart;

  const axisTick = { fill: '#5d6670', fontSize: 11 };
  const yFormat = (v: number) => (indexed ? `${v.toFixed(0)}%` : compact(v));

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-muted">
          {indexed ? '% change from first period' : 'Absolute values'} · hover for values · click a
          series to toggle
        </span>
        {source && (
          <span className="pill border border-line bg-canvas font-mono text-[10px] text-muted">
            {source}
          </span>
        )}
      </div>

      <div className="w-full" style={{ height: height ?? 320 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ChartRoot data={data} margin={{ top: 8, right: 16, bottom: 4, left: 4 }}>
            <CartesianGrid stroke="#e4e6e9" strokeDasharray="0" vertical={false} />
            <XAxis
              dataKey="label"
              tick={axisTick}
              tickLine={false}
              axisLine={{ stroke: '#e4e6e9' }}
              minTickGap={24}
            />
            <YAxis
              tick={axisTick}
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={yFormat}
            />
            <Tooltip
              cursor={{ stroke: '#9aa3ac', strokeWidth: 1 }}
              contentStyle={{
                borderRadius: 12,
                border: '1px solid #e4e6e9',
                fontSize: 12,
                boxShadow: '0 6px 24px rgba(0,0,0,0.08)',
              }}
              formatter={(value: number, name: string) => {
                const def = METRIC_BY_KEY[name];
                return [
                  indexed ? `${value >= 0 ? '+' : ''}${value.toFixed(1)}%` : formatValue(value, def?.unit ?? 'count'),
                  def?.label ?? name,
                ];
              }}
            />
            <Legend
              verticalAlign="bottom"
              height={36}
              onClick={(e: any) => toggle(String(e.dataKey))}
              formatter={(value: string) => (
                <span
                  className={`cursor-pointer text-xs ${hidden.has(value) ? 'text-muted line-through' : 'text-ink'}`}
                >
                  {METRIC_BY_KEY[value]?.label ?? value}
                </span>
              )}
            />

            {chartMetrics.map((key, i) => {
              const colour = CHART_COLORS[i % CHART_COLORS.length];
              const isHidden = hidden.has(key);
              if (chart === 'bar') {
                return (
                  <Bar
                    key={key}
                    dataKey={key}
                    fill={colour}
                    hide={isHidden}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={28}
                  />
                );
              }
              if (chart === 'area') {
                return (
                  <Area
                    key={key}
                    type="monotone"
                    dataKey={key}
                    stroke={colour}
                    fill={colour}
                    fillOpacity={0.14}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }}
                    hide={isHidden}
                    connectNulls
                  />
                );
              }
              return (
                <Line
                  key={key}
                  type="monotone"
                  dataKey={key}
                  stroke={colour}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }}
                  hide={isHidden}
                  connectNulls
                />
              );
            })}
          </ChartRoot>
        </ResponsiveContainer>
      </div>

      {visible.length === 0 && (
        <p className="mt-2 text-center text-sm text-muted">All series hidden — click a name to bring it back.</p>
      )}
    </div>
  );
}
