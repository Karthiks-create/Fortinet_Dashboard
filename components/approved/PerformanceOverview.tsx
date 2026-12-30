'use client'
import React, { useEffect, useId, useMemo, useState } from 'react'
import { ChartArea, ChartColumn, ChartLine, ChartPie, Donut } from 'lucide-react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { availableChartTypes, resolveChartType, type ChartType } from '@/lib/visibility'
import { compact, daysIn, display, grains, hasGrains, longDate, number, type Band, type Filters, type Grain, type KeywordChangeSummary, type Metric, type Report, type TimelineBand } from './reportData'
import { aggregateReport, axisLabel, chartBuckets, periodLabel, type TimelineBucket } from './reportTimeline'
import { Segmented, Select } from './controls'

const TYPE_ICON = { Line: ChartLine, Area: ChartArea, Bar: ChartColumn, Pie: ChartPie, Donut } as const
const GRAIN_LABEL: Record<Grain, string> = { Daily: 'Daily', Weekly: 'Weekly', Monthly: 'Monthly', Quarterly: 'Quarterly', Yearly: 'Yearly' }
const TICK = { fill: '#566578', fontSize: 12 }
const TOOLTIP = { borderRadius: 8, borderColor: '#dfe6df', boxShadow: '0 4px 12px #102b2214', fontSize: 13, padding: '8px 12px' }
const TOOLTIP_LABEL = { color: '#102b22', fontWeight: 600, marginBottom: 2 }
const TOOLTIP_ITEM = { color: '#3d5148', padding: '1px 0' }
const GRID = '#e9eeea'
const SHARE_COLORS = ['#176655', '#3fa58c', '#9bd0bd', '#e0a93f', '#b9722a', '#9aa7a0']

type Share = { label: string; unit: string; bands: Band[] }

/** Parts of a whole in this report: position groups, devices and countries (the largest five and the rest). */
export function shareViews(report: Report): Share[] {
  const views: Share[] = []
  if (report.bands?.length) views.push({ label: report.bandLabel ?? 'Ranking positions', unit: report.bandUnit ?? 'Keywords', bands: report.bands })
  for (const table of report.supplementalTables ?? []) {
    const subject = /by device$/.test(table.title) ? 'Devices' : /by country$/.test(table.title) ? 'Countries' : /by platform$/.test(table.title) && report.shareUnit ? 'Platforms' : null
    if (!subject || !table.rows.length) continue
    const rows = [...table.rows].sort((a, b) => b.values[0] - a.values[0])
    const rest = rows.slice(5).reduce((sum, row) => sum + row.values[0], 0)
    const bands = [...rows.slice(0, 5).map((row, index) => ({ name: row.name, value: row.values[0], color: SHARE_COLORS[index] })), ...(rest > 0 ? [{ name: 'All others', value: rest, color: SHARE_COLORS[5] }] : [])].filter(band => band.value > 0)
    if (bands.length > 1) views.push({ label: subject, unit: report.shareUnit ?? 'Clicks', bands })
  }
  return views
}

/** One chart at a time. Every type is drawn from the report already loaded, so switching makes no request. */
export function PerformanceOverview({ report, filters: applied, onFilters }: { report: Report; filters: Filters; onFilters: (value: Filters) => void }) {
  // Stored snapshots are monthly, whatever granularity another report was using.
  const isGsc = hasGrains(report)
  const filters = useMemo(() => isGsc ? applied : { ...applied, grain: 'Monthly' as Grain }, [applied, isGsc])
  const all = useMemo(() => aggregateReport(report, filters.grain, filters), [report, filters])
  const { points, omitted } = useMemo(() => chartBuckets(all), [all])
  const shares = useMemo(() => shareViews(report), [report])
  const usable = useMemo(() => report.metrics.map((_, index) => index).filter(index => report.metrics[index].shownIn !== 'table' && all.some(point => Number.isFinite(point.current[index]))), [report.metrics, all])
  // Metrics counted on the same scale can share an axis with their real values; others only as an index.
  const sameScale = report.kind === 'Keywords' && usable.length > 1 && usable.every(index => report.metrics[index].unit === 'count')
  const available = availableChartTypes({ intervals: usable.length ? points.length : 0, hasShares: shares.length > 0 })

  const [chosen, setChosen] = useState<ChartType | null>(null)
  const [metricId, setMetricId] = useState<string | null>(null)
  const [together, setTogether] = useState(false)
  const [showPrior, setShowPrior] = useState(true)
  const [shareLabel, setShareLabel] = useState<string | null>(null)
  const [barView, setBarView] = useState('Trend')
  const metricKey = report.metrics.map(metric => metric.id).join('|')
  useEffect(() => { setMetricId(null); setTogether(false); setBarView('Trend') }, [metricKey])

  const type = resolveChartType(chosen, available)
  if (!type) return <p className="py-10 text-center text-muted">There is nothing to chart for this period. Choose a longer period or another source.</p>
  const overTime = type === 'Line' || type === 'Area' || type === 'Bar'
  const barViews = ['Trend', ...(report.timelineBands?.length ? ['Position groups'] : []), ...(report.keywordChanges ? ['Ranking movement'] : [])]
  const view = type === 'Bar' && barViews.includes(barView) ? barView : 'Trend'
  const share = shares.find(item => item.label === shareLabel) ?? shares[0]
  const preferred = report.metrics.findIndex(metric => metric.id === 'gsc-p4_10' || metric.id === 'ah-ai' || metric.id === 'ga4-sessions')
  const single = usable.find(index => report.metrics[index].id === metricId) ?? (usable.includes(preferred) ? preferred : (report.source && usable.find(index => all.some(point => point.current[index]))) || usable[0])
  const combine = together && usable.length > 1 && (sameScale || points.length > 1)
  const selected = combine ? usable : [single]
  const indexed = combine && !sameScale
  const metric = report.metrics[single]
  const hasPrior = !combine && points.some(point => Number.isFinite(point.prior[single]))

  const snapshot = report.now[0]?.date === 'latest'
  const days = daysIn(filters)
  const grainOptions = isGsc ? grains.filter(grain => grain === 'Daily' ? days <= 31 : grain === 'Weekly' ? days <= 182 : grain === 'Monthly' ? days <= 730 : grain === 'Quarterly' ? days > 92 : days > 366) : (['Monthly'] as Grain[])
  const shownGrains = grainOptions.includes(filters.grain) ? grainOptions : [filters.grain, ...grainOptions]

  const notes = overTime && view === 'Trend' ? [
    indexed ? 'Indexed: each metric starts at 100, so only the direction can be compared. Hover for the real values.' : '',
    !combine && metric?.lower ? 'Lower is better.' : '',
    omitted.length ? `The chart shows full ${filters.grain === 'Weekly' ? 'weeks' : 'intervals'}. The table also lists shorter ones (${omitted.map(point => `${axisLabel(point.date, filters.grain)}: ${point.days} of ${point.span} days`).join(', ')}).` : '',
  ].filter(Boolean) : view === 'Position groups' && type === 'Bar' ? [report.bandNote ?? 'Keywords in each group of average positions. A keyword is counted once per interval.'] : view === 'Ranking movement' && type === 'Bar' ? [`Keywords compared with ${report.previousLabel ?? 'the previous period'}. Bars to the left are declines.${report.keywordChanges?.note ? ` ${report.keywordChanges.note}` : ''}${report.keywordChanges?.limited ? ' Only keywords returned for both periods can be compared.' : ''}`] : []

  return <div className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <Segmented label="Chart type" value={type} options={available} onChange={setChosen} icon={option => { const Icon = TYPE_ICON[option]; return <Icon size={15} aria-hidden="true" /> }} />
      <div className="flex flex-wrap items-center gap-2">
        {type === 'Bar' && barViews.length > 1 && <Select label="Bar chart content" value={view} options={barViews} onChange={setBarView} />}
        {!overTime && shares.length > 1 && <Select label="Breakdown" value={share.label} options={shares.map(item => item.label)} onChange={setShareLabel} />}
        {overTime && view !== 'Ranking movement' && !snapshot && isGsc && <Select label="Reporting granularity" value={filters.grain} options={shownGrains} format={grain => GRAIN_LABEL[grain]} onChange={grain => onFilters({ ...filters, grain })} />}
      </div>
    </div>

    {overTime && view === 'Trend' && (usable.length > 1 || hasPrior) && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="-ml-1 flex flex-wrap gap-0.5" role="group" aria-label="Metric">
        {usable.map(index => <button key={report.metrics[index].id} type="button" aria-pressed={combine || index === single} onClick={() => { setTogether(false); setMetricId(report.metrics[index].id) }} className="inline-flex min-h-9 items-center gap-2 rounded-md px-2.5 text-[13px] font-medium text-muted hover:bg-[#f2f6f3] hover:text-ink aria-pressed:bg-[#eaf3ee] aria-pressed:font-semibold aria-pressed:text-ink"><span className="size-2 rounded-full" style={{ background: report.metrics[index].color }} />{report.metrics[index].label}</button>)}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {hasPrior && <Toggle label={`Compare with ${report.previousLabel ?? 'previous period'}`} on={showPrior} onChange={setShowPrior} swatch={type === 'Bar' ? 'solid' : 'dashed'} />}
        {usable.length > 1 && (sameScale || points.length > 1) && <Toggle label={sameScale ? 'Show all groups' : 'Compare all (indexed)'} on={combine} onChange={setTogether} />}
      </div>
    </div>}

    {!overTime ? <ShareChart share={share} type={type} />
      : view === 'Position groups' ? <PositionGroups intervals={report.timelineBands!} grain={filters.grain} />
        : view === 'Ranking movement' ? <Movement changes={report.keywordChanges!} />
          : <TimeChart metrics={report.metrics} selected={selected} points={points} grain={filters.grain} type={type} indexed={indexed} priorLabel={hasPrior && showPrior ? report.previousLabel ?? 'Previous period' : null} />}
    {!overTime && report.bandNote && share.bands === report.bands && <p className="text-[12.5px] leading-5 text-muted">{report.bandNote}</p>}
    {notes.length > 0 && <p className="text-[12.5px] leading-5 text-muted">{notes.join(' ')}</p>}
  </div>
}

/** `swatch` shows how the series is drawn, so the control is also its legend. */
function Toggle({ label, on, onChange, swatch }: { label: string; on: boolean; onChange: (value: boolean) => void; swatch?: 'dashed' | 'solid' }) {
  return <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-[13px] text-muted hover:text-ink"><input type="checkbox" checked={on} onChange={event => onChange(event.target.checked)} className="size-4 accent-[#176655]" />{swatch && <span aria-hidden="true" className={swatch === 'dashed' ? 'w-4 border-t-2 border-dashed border-[#93a39b]' : 'size-2.5 rounded-sm bg-[#ccd6d0]'} />}{label}</label>
}

function TimeChart({ metrics, selected, points, grain, type, indexed, priorLabel }: { metrics: Metric[]; selected: number[]; points: TimelineBucket[]; grain: Grain; type: 'Line' | 'Area' | 'Bar'; indexed: boolean; priorLabel: string | null }) {
  const gradient = useId()
  const first = metrics[selected[0]]
  const axis = (value: number) => indexed ? String(Math.round(value)) : first.unit === 'count' ? compact.format(value) : first.unit === 'percent' ? `${Number(value.toFixed(2))}%` : String(Number(value.toFixed(1)))
  const Chart = type === 'Bar' ? BarChart : type === 'Line' ? LineChart : AreaChart
  const rows = points.map(point => ({ ...point, prev: point.prior[selected[0]], ...Object.fromEntries(selected.map(index => [`metric${index}`, indexed ? point.current[index] / (points[0].current[index] || 1) * 100 : point.current[index]])) }))
  const series = [...(priorLabel ? [{ key: 'prev', name: priorLabel, color: '#93a39b', prior: true, index: selected[0] }] : []), ...selected.map(index => ({ key: `metric${index}`, name: metrics[index].label, color: metrics[index].color, prior: false, index }))]
  // Positions and rates vary within a narrow band; a zero baseline would flatten them. Bars and areas keep zero.
  const fromZero = !indexed && (type !== 'Line' || first.unit === 'count')
  // Monotone curves pass through every point and never rise above or fall below the two points they join.
  return <div data-chart={type} className="h-[280px] w-full min-w-0 sm:h-[320px]" role="img" aria-label={`${type} chart of ${selected.map(index => metrics[index].label).join(', ')}${indexed ? ', indexed to 100' : ''}`}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <Chart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>{series.map(item => <linearGradient key={item.key} id={`${gradient}-${item.key}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={item.color} stopOpacity={selected.length > 1 ? .1 : .2} /><stop offset="100%" stopColor={item.color} stopOpacity={.02} /></linearGradient>)}</defs>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis dataKey="date" tickFormatter={value => axisLabel(String(value), grain)} minTickGap={24} tickMargin={10} tick={TICK} axisLine={false} tickLine={false} padding={type === 'Bar' ? undefined : { left: 8, right: 12 }} />
          <YAxis width={52} tickFormatter={axis} tick={TICK} axisLine={false} tickLine={false} tickCount={5} domain={fromZero ? [0, 'auto'] : ['auto', 'auto']} />
          {indexed && <ReferenceLine y={100} stroke="#93a39b" strokeDasharray="4 4" />}
          <Tooltip labelFormatter={value => grain === 'Weekly' && value !== 'latest' ? `Week of ${longDate(String(value))}` : periodLabel(String(value), grain)} contentStyle={TOOLTIP} labelStyle={TOOLTIP_LABEL} itemStyle={TOOLTIP_ITEM} cursor={type === 'Bar' ? { fill: '#f2f6f3' } : { stroke: '#a9bab1', strokeDasharray: '3 3' }}
            formatter={(value, name, item) => { const entry = series.find(candidate => candidate.key === item.dataKey); const real = indexed && entry ? item.payload?.current?.[entry.index] : value; return [display(Number(real), entry ? metrics[entry.index] : first), name] }} />
          {series.map(item => type === 'Bar'
            ? <Bar key={item.key} dataKey={item.key} name={item.name} fill={item.prior ? '#ccd6d0' : item.color} radius={[3, 3, 0, 0]} maxBarSize={44} isAnimationActive={false} />
            : type === 'Line'
              ? <Line key={item.key} dataKey={item.key} name={item.name} stroke={item.color} strokeWidth={item.prior ? 1.75 : 2.5} strokeDasharray={item.prior ? '5 5' : undefined} strokeLinecap="round" dot={points.length <= 14 && !item.prior ? { r: 3, fill: '#fff', strokeWidth: 2 } : false} activeDot={{ r: item.prior ? 3.5 : 5, fill: item.color, stroke: '#fff', strokeWidth: 2 }} type="monotone" isAnimationActive={false} />
              : <Area key={item.key} dataKey={item.key} name={item.name} stroke={item.color} strokeWidth={item.prior ? 1.75 : 2.5} strokeDasharray={item.prior ? '5 5' : undefined} fill={item.prior ? 'none' : `url(#${gradient}-${item.key})`} baseValue={indexed ? 'dataMin' : 0} dot={false} activeDot={{ r: item.prior ? 3.5 : 5, fill: item.color, stroke: '#fff', strokeWidth: 2 }} type="monotone" isAnimationActive={false} />)}
        </Chart>
      </ResponsiveContainer>
    </div>
}

function Legend({ items }: { items: { name: string; color: string }[] }) {
  return <ul className="mt-1 flex flex-wrap justify-center gap-x-5 gap-y-1 text-[12.5px] text-muted" aria-label="Chart legend">{items.map(item => <li key={item.name} className="inline-flex items-center gap-2"><span className="size-2.5 rounded-sm" style={{ background: item.color }} />{item.name}</li>)}</ul>
}

function ShareChart({ share, type }: { share: Share; type: 'Pie' | 'Donut' }) {
  const total = share.bands.reduce((sum, band) => sum + band.value, 0)
  const percent = (value: number) => `${(total ? value / total * 100 : 0).toFixed(1)}%`
  return <div className="grid items-center gap-x-10 gap-y-4 py-2 md:grid-cols-[minmax(220px,300px)_minmax(0,460px)] md:justify-center" data-chart={type}>
    <div className="relative mx-auto h-[250px] w-full max-w-[280px]" role="img" aria-label={`${type} chart of ${share.unit.toLowerCase()} by ${share.label.toLowerCase()}`}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}><PieChart><Pie data={share.bands} dataKey="value" nameKey="name" outerRadius="96%" innerRadius={type === 'Donut' ? '66%' : 0} stroke="#fff" strokeWidth={2} startAngle={90} endAngle={-270} isAnimationActive={false}>{share.bands.map(band => <Cell key={band.name} fill={band.color} />)}</Pie><Tooltip contentStyle={TOOLTIP} formatter={(value, name) => [`${number.format(Number(value))} (${percent(Number(value))})`, name]} /></PieChart></ResponsiveContainer>
      {type === 'Donut' && <div className="pointer-events-none absolute inset-0 grid place-content-center text-center"><strong className="font-display text-[24px] leading-tight font-bold tabular-nums">{total >= 1_000_000 ? compact.format(total) : number.format(total)}</strong><span className="text-[13px] text-muted">{share.unit}</span></div>}
    </div>
    <ul className="grid">{share.bands.map(band => <li key={band.name} className="grid grid-cols-[minmax(0,1fr)_auto_56px] items-center gap-3 border-b border-[#edf1ee] py-2 text-[13.5px] last:border-0"><span className="flex min-w-0 items-center gap-2.5"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: band.color }} /><span className="truncate">{band.name}</span></span><span className="tabular-nums text-muted">{number.format(band.value)}</span><strong className="text-right font-semibold tabular-nums">{percent(band.value)}</strong></li>)}</ul>
  </div>
}

function PositionGroups({ intervals, grain }: { intervals: TimelineBand[]; grain: Grain }) {
  const bands = new Map(intervals.flatMap(interval => interval.bands.map(band => [band.name, band.color] as const)))
  const names = [...bands.keys()]
  const data = intervals.map(interval => ({ date: interval.date, ...Object.fromEntries(names.map(name => [name, interval.bands.find(band => band.name === name)?.value ?? 0])) }))
  return <div>
    <div className="h-[280px] w-full min-w-0 sm:h-[320px]" data-chart="Bar"><ResponsiveContainer width="100%" height="100%" minWidth={0}><BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}><CartesianGrid vertical={false} stroke={GRID} /><XAxis dataKey="date" tickFormatter={value => axisLabel(String(value), grain)} tickMargin={10} minTickGap={16} tick={TICK} axisLine={false} tickLine={false} /><YAxis width={52} tickFormatter={value => compact.format(Number(value))} tick={TICK} axisLine={false} tickLine={false} /><Tooltip contentStyle={TOOLTIP} labelStyle={TOOLTIP_LABEL} itemStyle={TOOLTIP_ITEM} cursor={{ fill: '#f2f6f3' }} labelFormatter={value => periodLabel(String(value), grain)} formatter={(value, name, item) => { const total = names.reduce((sum, key) => sum + Number(item.payload?.[key] ?? 0), 0); return [`${number.format(Number(value))} (${total ? (Number(value) / total * 100).toFixed(1) : '0.0'}%)`, name] }} />{names.map(name => <Bar key={name} dataKey={name} stackId="positions" fill={bands.get(name)} stroke="#fff" strokeWidth={1} maxBarSize={56} isAnimationActive={false} />)}</BarChart></ResponsiveContainer></div>
    <Legend items={names.map(name => ({ name, color: bands.get(name)! }))} />
  </div>
}

function Movement({ changes }: { changes: KeywordChangeSummary }) {
  return <div className="h-[260px] min-w-0" data-chart="Bar"><ResponsiveContainer width="100%" height="100%" minWidth={0}><BarChart data={changes.categories} layout="vertical" margin={{ top: 8, right: 16, bottom: 0, left: 0 }}><CartesianGrid horizontal={false} stroke={GRID} /><XAxis type="number" tickFormatter={value => number.format(Math.abs(Number(value)))} tick={TICK} axisLine={false} tickLine={false} /><YAxis type="category" dataKey="name" width={132} tick={TICK} axisLine={false} tickLine={false} /><ReferenceLine x={0} stroke="#93a39b" /><Tooltip contentStyle={TOOLTIP} cursor={{ fill: '#f2f6f3' }} formatter={value => [number.format(Math.abs(Number(value))), 'Keywords']} /><Bar dataKey="value" radius={3} maxBarSize={26} isAnimationActive={false}>{changes.categories.map(category => <Cell key={category.name} fill={category.color} />)}</Bar></BarChart></ResponsiveContainer></div>
}
