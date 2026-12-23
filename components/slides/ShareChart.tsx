'use client';

import React from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CHART_COLORS } from './types';
import { formatExact, formatValue } from '@/lib/format';
import type { ShareRow } from '@/lib/report-types';

/**
 * Category charts for breakdowns and rankings.
 * - donut / pie: parts of one whole (e.g. clicks by device); shares are shown next to each slice.
 * - bar: rankings and many categories (countries, ranking buckets, top keywords), horizontal so long labels stay readable.
 * Values are never altered; tooltips show the exact value.
 */
export function ShareChart({ chart, rows, valueLabel, unit, note }: { chart: 'pie' | 'donut' | 'bar'; rows: ShareRow[]; valueLabel: string; unit: 'count' | 'percent'; note?: string }) {
  const fmtUnit = unit === 'percent' ? 'percent' : 'count';
  const tooltip = (value: number, _name: string, item: { payload?: ShareRow }) => [`${formatValue(value, fmtUnit)} (exact ${formatExact(value, fmtUnit)})${item.payload?.share !== undefined ? ` · ${item.payload.share.toFixed(2)}% share` : ''}`, valueLabel];
  if (chart === 'bar') {
    const height = Math.max(160, rows.length * 30 + 40);
    return <figure data-share-chart="bar" className="min-w-0">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 24, bottom: 4, left: 8 }}>
            <CartesianGrid horizontal={false} stroke="#e4e6e9" />
            <XAxis type="number" tickFormatter={value => formatValue(Number(value), fmtUnit)} tick={{ fontSize: 11, fill: '#5d6670' }} domain={[0, 'auto']} />
            <YAxis type="category" dataKey="label" width={170} interval={0} tick={{ fontSize: 11, fill: '#12161c' }} tickFormatter={(value: string) => (value.length > 26 ? `${value.slice(0, 25)}…` : value)} />
            <Tooltip formatter={tooltip as never} labelStyle={{ fontWeight: 700 }} />
            <Bar dataKey="value" fill={CHART_COLORS[0]} isAnimationActive={false} radius={[0, 3, 3, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {note && <figcaption className="mt-1 text-[11px] text-muted">{note}</figcaption>}
    </figure>;
  }
  return <figure data-share-chart={chart} className="grid min-w-0 items-center gap-4 sm:grid-cols-[minmax(0,260px)_1fr]">
    <div className="h-[240px]">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={rows} dataKey="value" nameKey="label" innerRadius={chart === 'donut' ? '55%' : 0} outerRadius="90%" paddingAngle={rows.length > 1 ? 1 : 0} isAnimationActive={false}>
            {rows.map((row, index) => <Cell key={row.label} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}
          </Pie>
          <Tooltip formatter={tooltip as never} />
        </PieChart>
      </ResponsiveContainer>
    </div>
    <ul className="grid gap-1.5 text-[13px]">
      {rows.map((row, index) => <li key={row.label} className="flex items-center justify-between gap-3">
        <span className="inline-flex min-w-0 items-center gap-2"><span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: CHART_COLORS[index % CHART_COLORS.length] }} /><span className="truncate">{row.label}</span></span>
        <span className="shrink-0 tabular-nums text-muted" title={`exact ${formatExact(row.value, fmtUnit)}`}><b className="text-ink">{formatValue(row.value, fmtUnit)}</b>{row.share !== undefined ? ` · ${row.share.toFixed(2)}%` : ''}</span>
      </li>)}
      {note && <li className="mt-1 text-[11px] text-muted">{note}</li>}
    </ul>
  </figure>;
}
