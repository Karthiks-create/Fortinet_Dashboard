'use client';
import dynamic from 'next/dynamic';
import React from 'react';
import { useLiveReport, useSemrushReport, type SemrushLiveStatus } from './liveBindings';
import { reconcileMetricSelection } from '@/lib/metric-selection';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowDown, ArrowDownRight, ArrowRight, ArrowUp, ArrowUpRight, CalendarDays,
  ChartNoAxesCombined, Check, ChevronDown, CircleHelp, Database, Download, Eye, FileSpreadsheet,
  EyeOff, FileText, Globe2, LayoutGrid, Lightbulb, LockKeyhole, LogOut, Mic,
  RefreshCw, Search, Send, Sparkles, TrendingUp, X,
} from 'lucide-react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart,
  ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import {
  daysIn, display, grains, lastDays, llmReports, longDate, number, compact, previousCompleteMonth,
  rangeLabel,  shortDate, summarize, today, toDate,
  type Band, type Entry, type Filters, type Grain, type Insight, type Metric, type TimelineBand, type KeywordChangeSummary,
  type Report, type SampleCategory,
} from './reportData'
import { reportNavigation, reportPages, type ReportGroup, type ReportPage, type Source } from './reportNavigation'
import {
  isEverythingSelected,
  selectEverything,
  selectedDistributionCharts,
  selectedTimelineCharts,
  toggleVisibility,
  visibilityOptions,
  type DistributionChart,
  type TimelineChart,
  type VisibilityOption,
} from '@/lib/visibility'

const LiveAssistant = dynamic(() => import('./LiveAssistant').then(module => module.LiveAssistant), {
  ssr: false,
  loading: () => <AssistantLoading />,
})

const sources = ['Google Search Console', 'Semrush', 'Google Analytics 4', 'Ahrefs', 'Bing Webmaster Tools'] as const
const clients = [{ id: 'fortinet', name: 'Fortinet', mark: 'fortinet' }] as const
type Client = typeof clients[number]
const formats = ['Graph', 'Chart', 'Summary', 'Table', 'Insights'] as const
type Format = typeof formats[number]
const card = 'min-w-0 rounded-xl border border-edge bg-white shadow-[0_1px_2px_#102b2208]'
const field = 'min-h-11 rounded-lg border border-[#dce4dc] bg-white px-3 text-sm font-medium text-ink hover:border-[#9eb9ad]'
const light = `${field} inline-flex items-center justify-center gap-2 whitespace-nowrap`
const dark = 'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-pine px-4 font-semibold text-white hover:bg-[#205648] disabled:bg-[#52685f]'
const compactControl = 'inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#dce4dc] bg-white px-2.5 text-[13px] font-semibold text-ink hover:border-[#9eb9ad] hover:bg-[#f8faf7]'
const subtle = 'text-muted'

let activeDropdown: HTMLDetailsElement | null = null

function useDropdown() {
  const menu = useRef<HTMLDetailsElement>(null)
  const [dropUp, setDropUp] = useState(false)
  function close(focus = true) {
    const node = menu.current
    if (!node) return
    node.open = false
    if (activeDropdown === node) activeDropdown = null
    if (focus) node.querySelector<HTMLElement>('summary')?.focus()
  }
  useEffect(() => {
    const node = menu.current
    if (!node) return
    const updatePlacement = () => {
      if (!node.open) return
      const panel = node.querySelector<HTMLElement>('[data-dropdown-panel]')
      const rect = node.getBoundingClientRect()
      const panelHeight = panel?.getBoundingClientRect().height ?? 220
      setDropUp(window.innerHeight - rect.bottom < panelHeight + 12 && rect.top > panelHeight + 12)
    }
    const onToggle = () => {
      if (node.open) {
        if (activeDropdown && activeDropdown !== node) activeDropdown.open = false
        activeDropdown = node
        window.requestAnimationFrame(updatePlacement)
      } else if (activeDropdown === node) activeDropdown = null
    }
    const onPointerDown = (event: PointerEvent) => {
      if (node.open && !node.contains(event.target as Node)) close(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && node.open) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }
    node.addEventListener('toggle', onToggle)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', updatePlacement)
    window.addEventListener('scroll', updatePlacement, true)
    return () => {
      node.removeEventListener('toggle', onToggle)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', updatePlacement, true)
      if (activeDropdown === node) activeDropdown = null
    }
  }, [])
  return { menu, close, panelPosition: dropUp ? 'bottom-full mb-2' : 'top-full mt-2' }
}

function LeadWalnutLogo() {
  const [failed, setFailed] = useState(false)
  return failed
    ? <span className="font-display text-2xl font-extrabold tracking-tight text-[#176655]">LeadWalnut</span>
    : <img src="/leadwalnut.png" width={201} height={41} alt="LeadWalnut" onError={() => setFailed(true)} className="h-auto w-[167px] shrink-0" />
}

function ClientMark({ client }: { client: Client }) {
  return client.mark === 'fortinet' ? <svg width="22" height="18" viewBox="0 0 26 22" fill="#e52b25" aria-hidden="true"><path d="M0 5a5 5 0 0 1 5-5h2v6H0zm9-5h8v6H9zm10 0h2a5 5 0 0 1 5 5v1h-7zM0 8h7v6H0zm19 0h7v6h-7zM0 16h7v6H5a5 5 0 0 1-5-5zm9 0h8v6H9zm10 0h7v1a5 5 0 0 1-5 5h-2z"/></svg> : <Globe2 size={18} aria-hidden="true" />
}

function Login({ onEnter }: { onEnter: () => void }) {
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return <main className="grid min-h-screen place-items-center px-4 py-8 sm:px-8">
    <div className={`${card} grid w-full max-w-[900px] overflow-hidden lg:grid-cols-[1fr_.97fr]`}>
      <section className="p-6 sm:p-10 lg:p-12">
        <LeadWalnutLogo />
        <p className="mt-6 font-semibold text-[#176655]">SEO &amp; Marketing Intelligence</p>
        <h1 ref={heading} tabIndex={-1} className="mt-2 font-display text-[32px] leading-tight font-extrabold tracking-tight">Sign in</h1>
        <p className="mt-2 leading-6 text-muted">Open your client reporting workspace.</p>
        <form className="mt-5 grid gap-3" onSubmit={async e => { e.preventDefault(); if (loading) return; setLoading(true); setError(''); const form = new FormData(e.currentTarget); try { const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: form.get('password') }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Unable to sign in.'); onEnter() } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to sign in.'); } finally { setLoading(false) } }}>
          <div className="grid gap-1.5">
            <label htmlFor="demo-password" className="font-semibold">Password</label>
            <div className="relative">
              <LockKeyhole size={16} aria-hidden="true" className="pointer-events-none absolute top-3.5 left-3 text-muted" />
              <input id="demo-password" name="password" type={visible ? 'text' : 'password'} required autoComplete="current-password" placeholder="Enter the shared password" className={`${field} w-full pr-12 pl-9 font-normal`} />
              <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} aria-controls="demo-password" onClick={() => setVisible(v => !v)} className="absolute inset-y-0 right-0 grid min-w-11 place-items-center rounded-lg text-muted hover:text-ink">{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
            </div>
          </div>
          {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
          <button type="submit" disabled={loading} className={`${dark} mt-1 w-full disabled:opacity-60`}>{loading ? 'Signing in…' : 'Sign In'} <ArrowRight size={16} /></button>
        </form>
        <div className="mt-3 border-t border-edge pt-2">
          <p className="pt-2 leading-5 text-muted">Use the shared demonstration password supplied by the project administrator.</p>
        </div>
      </section>
      <aside className="hidden flex-col justify-center border-l border-[#dce8df] bg-[#edf4ed] p-10 lg:flex">
        <span className="grid size-11 place-items-center rounded-xl bg-[#d7eee4] text-[#176655]"><ChartNoAxesCombined size={23} /></span>
        <h2 className="mt-4 max-w-64 font-display text-[29px] leading-tight font-extrabold tracking-tight">Search performance, in one workspace</h2>
        <p className="mt-3 leading-6 text-muted">Review search trends, explore top queries, and build reports for your clients.</p>
        <div className="mt-6 rounded-xl border border-[#dbe7df] bg-white p-4 shadow-panel" aria-hidden="true">
          <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 font-semibold"><ClientMark client={clients[0]} /> Fortinet</span><span className="rounded-full bg-[#e8f6f0] px-2.5 py-1 text-xs font-bold text-[#176655]">Sample data</span></div>
          <svg viewBox="0 0 300 102" className="mt-3 w-full" fill="none">
            <path d="M0 24h300M0 55h300M0 86h300" stroke="#dfe9e1" strokeDasharray="4 4" />
            <path d="M0 82L20 76 42 79 63 62 84 67 107 47 129 53 152 62 174 41 196 45 219 27 240 37 263 19 283 24 300 11V102H0Z" fill="#e7f5ed" />
            <path d="M0 82L20 76 42 79 63 62 84 67 107 47 129 53 152 62 174 41 196 45 219 27 240 37 263 19 283 24 300 11" stroke="#20866f" strokeWidth="2.5" strokeLinejoin="round" />
          </svg>
        </div>
      </aside>
    </div>
  </main>
}

function Header({ client, onClient, onExit }: { client: Client; onClient: (v: Client) => void; onExit: () => void }) {
  const menu = useDropdown()
  return <header className="border-b border-[#e5e7dd] bg-white">
    <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-x-5 gap-y-2 px-4 py-2 sm:px-6 lg:px-8">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <LeadWalnutLogo />
        <span className="hidden h-6 w-px bg-[#dfe5df] lg:block" aria-hidden="true" />
        <span className="hidden font-medium text-muted xl:inline">SEO &amp; Marketing Intelligence</span>
        <details ref={menu.menu} className="relative">
          <summary className={`${light} list-none [&::-webkit-details-marker]:hidden`}><span className="text-muted">Clients</span><span className="h-4 w-px bg-edge" /><ClientMark client={client} /><span className="font-semibold">{client.name}</span><ChevronDown size={14} /></summary>
          <div data-dropdown-panel className={`absolute ${menu.panelPosition} left-0 z-50 grid w-48 gap-1 rounded-xl border border-edge bg-white p-1.5 shadow-lg`}>
            {clients.map(option => <button key={option.id} aria-pressed={option.id === client.id} onClick={() => { onClient(option); menu.close() }} className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-left font-semibold text-ink hover:bg-[#edf7f1]"><ClientMark client={option} />{option.name}{option.id === client.id && <span className="ml-auto text-xs text-muted">Selected</span>}</button>)}
          </div>
        </details>
      </div>
      <button type="button" aria-label="Log out" title="Log out of demo" className="grid size-10 place-items-center rounded-lg text-muted hover:bg-[#f1f4ef] hover:text-ink" onClick={onExit}><LogOut size={17} /></button>
    </div>
  </header>
}

function ReportNavigation({ group, pageId, onSelect }: { group: ReportGroup; pageId: string; onSelect: (page: ReportPage) => void }) {
  return <div className="grid gap-1.5">
    <nav aria-label="Reporting categories" className="flex max-w-full gap-1 overflow-x-auto rounded-lg border border-[#dfe5dc] bg-[#e9ede4] p-1">
      {reportNavigation.map(item => {
        const Icon = item.icon
        const active = group.id === item.id
        const target = item.page ?? item.pages[0]
        return <button key={item.id} type="button" aria-current={active ? 'true' : undefined} onClick={() => onSelect(target)}
          className={`flex min-h-9 min-w-max flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-[13px] font-semibold ${active ? 'bg-pine text-white shadow-sm' : 'text-[#43574e] hover:bg-white/70'}`}>
          <Icon size={15} aria-hidden="true" /><span>{item.label}</span>
        </button>
      })}
    </nav>
    {!group.page && <nav aria-label={`${group.label} reports`} className="flex max-w-full gap-1 overflow-x-auto border-b border-edge pb-1">
      {group.pages.map(item => <button key={item.id} type="button" aria-current={item.id === pageId ? 'page' : undefined} onClick={() => onSelect(item)}
        className="min-h-8 min-w-max rounded-md px-2.5 text-[13px] font-semibold text-muted hover:bg-white hover:text-ink aria-[current=page]:bg-white aria-[current=page]:text-[#145848] aria-[current=page]:shadow-sm">{item.title}</button>)}
    </nav>}
  </div>
}

function Select<T extends string>({ label, value, options, onChange, disabledOptions = [] }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; disabledOptions?: readonly T[] }) {
  return <div className="relative min-w-0">
    <select aria-label={label} className="min-h-9 w-full appearance-none rounded-lg border border-[#dce4dc] bg-white px-2.5 pr-7 text-[13px] font-semibold text-ink [color-scheme:light] hover:border-[#9eb9ad] focus:border-[#176655] focus:outline-none focus:ring-2 focus:ring-[#b9d9cf]" value={value} onChange={e => onChange(e.target.value as T)}>
      {options.map(v => <option key={v} disabled={disabledOptions.includes(v)}>{v}</option>)}
    </select>
    <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" />
  </div>
}

function SourceSelector({ options, selected, onChange, multiple = false }: { options: readonly Source[]; selected: Source[]; onChange: (value: Source[]) => void; multiple?: boolean }) {
  const menu = useDropdown()
  const label = selected.length === 1 ? selected[0] : `${selected.length} sources`
  function toggle(source: Source) {
    if (!multiple) {
      onChange([source])
      menu.close()
      return
    }
    const next = selected.includes(source) ? selected.filter(item => item !== source) : [...selected, source]
    if (next.length) onChange(next)
    menu.close()
  }
  return <details ref={menu.menu} className="relative">
    <summary className={`${compactControl} list-none [&::-webkit-details-marker]:hidden`}><Database size={14} className="text-muted" /><span className="text-muted">Source</span><span>{options.length ? label : 'Not set'}</span><ChevronDown size={13} /></summary>
    <div data-dropdown-panel className={`absolute ${menu.panelPosition} left-0 z-50 grid min-w-44 gap-0.5 rounded-lg border border-edge bg-white p-1.5 shadow-lg`}>
      {options.length ? options.map(source => <button key={source} type="button" role="checkbox" aria-checked={selected.includes(source)} onClick={() => { toggle(source); if (!multiple) menu.close() }}
        className="flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-[13px] font-semibold hover:bg-[#f1f6f1]">
        <span className={`grid size-4 place-items-center rounded border ${selected.includes(source) ? 'border-[#176655] bg-[#176655] text-white' : 'border-[#b9c7bf]'}`}>{selected.includes(source) && <Check size={11} />}</span>
        {source}<span className="ml-auto text-[11px] font-medium text-muted">{source === 'GSC' ? 'Live API' : source === 'Semrush' ? 'Snapshot' : 'Unavailable'}</span>
      </button>) : <p className="px-2 py-1.5 text-[13px] text-muted">No source assigned</p>}
    </div>
  </details>
}

function SemrushLiveControls({ live, loading, onRefresh }: { live: SemrushLiveStatus | null; loading: boolean; onRefresh: (report: 'domain_rank' | 'resource_organic') => Promise<void> }) {
  const [report, setReport] = useState<'domain_rank' | 'resource_organic'>('domain_rank');
  const [confirmed, setConfirmed] = useState(false);
  const estimated = report === 'domain_rank' ? 10 : 50;
  const authorized = Boolean(live?.enabled && live.authorized && live.ledgerStatus === 'enabled');
  const lastRetrieved = live?.lastRetrievedAt ? new Date(live.lastRetrievedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) : 'No live retrieval recorded';
  return <section className={`${card} mt-2 p-3`} aria-label="Semrush live data controls">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="text-[13px] font-extrabold">Semrush live data</h2><p className="text-[12px] text-muted">Last Retrieved Data: {lastRetrieved} UTC · Live requests are manual and never run on page load.</p></div>
      <span className={`rounded-full px-2 py-1 text-[11px] font-bold ${authorized ? 'bg-[#e7f6ed] text-[#1b6647]' : 'bg-[#fff7e3] text-[#765416]'}`}>{authorized ? 'Live retrieval enabled' : 'Live retrieval disabled'}</span>
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <select aria-label="Semrush live request" value={report} onChange={event => { setReport(event.target.value as 'domain_rank' | 'resource_organic'); setConfirmed(false) }} className={`${field} min-h-9 text-[12px]`}>
        <option value="domain_rank">Domain overview · 10 units</option>
        <option value="resource_organic">Five keyword rows · 50 units</option>
      </select>
      <label className="inline-flex min-h-9 items-center gap-1.5 text-[12px] font-semibold text-muted"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I confirm up to {estimated} API units</label>
      <button type="button" disabled={!authorized || !confirmed || loading} onClick={() => { setConfirmed(false); void onRefresh(report) }} className={`${dark} min-h-9 px-3 text-[12px] disabled:opacity-50`}><RefreshCw size={13} /> Refresh Live Data</button>
    </div>
    <p className="mt-1 text-[11px] text-muted">{authorized ? 'Current data only. Verify provider consumption before authorizing the next request.' : 'Enable the server-side live flags and authorize the budget ledger before making a billable request.'}</p>
  </section>
}

function VisibilitySelector({ selected, onChange }: { selected: VisibilityOption[]; onChange: (value: VisibilityOption[]) => void }) {
  const menu = useDropdown()
  const everything = isEverythingSelected(selected)
  const label = everything ? 'Everything' : selected.length ? `${selected.length} selected` : 'Nothing'
  return <details ref={menu.menu} className="relative">
    <summary className={`${compactControl} list-none [&::-webkit-details-marker]:hidden`}><Eye size={14} className="text-muted" /><span>Visibility</span><span className="text-muted">{label}</span><ChevronDown size={13} /></summary>
    <div data-dropdown-panel className={`absolute ${menu.panelPosition} left-0 z-50 grid min-w-44 gap-0.5 rounded-lg border border-edge bg-white p-1.5 shadow-lg`}>
      <button type="button" role="checkbox" aria-checked={everything} onClick={() => { onChange(selectEverything()); menu.close() }} className="flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-[13px] font-semibold hover:bg-[#f1f6f1]">
        <span className={`grid size-4 place-items-center rounded border ${everything ? 'border-[#176655] bg-[#176655] text-white' : 'border-[#b9c7bf]'}`}>{everything && <Check size={11} />}</span>Everything
      </button>
      {visibilityOptions.map(option => <button key={option} type="button" role="checkbox" aria-checked={selected.includes(option)} onClick={() => { onChange(toggleVisibility(selected, option)); menu.close() }} className="flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-[13px] font-semibold hover:bg-[#f1f6f1]">
        <span className={`grid size-4 place-items-center rounded border ${selected.includes(option) ? 'border-[#176655] bg-[#176655] text-white' : 'border-[#b9c7bf]'}`}>{selected.includes(option) && <Check size={11} />}</span>{option}
      </button>)}
    </div>
  </details>
}

function DownloadMenu({ report, fileName, filters }: { report: Report; fileName: string; filters: Filters }) {
  const menu = useDropdown()
  const [notice, setNotice] = useState('')
  const close = () => {
    menu.close()
  }
  function exportCsv() {
    close()
    const supplemental = report.supplementalTables?.flatMap(table => [['', table.title], ['Name', ...table.metrics.map(metric => metric.label)], ...table.rows.map(row => [row.name, ...row.values])]) ?? []
    const rows = [
      ['Data source', report.disclaimer],
      ['Reporting period', rangeLabel(filters)],
      ['Granularity', filters.grain],
      ['Date', ...report.metrics.map(m => m.label)],
      ...aggregateReport(report, filters.grain).map(row => [periodLabel(row.date, filters.grain), ...row.current]),
      ...(report.rows.length && report.tableMetrics ? [['', report.tableTitle], [report.rowLabel ?? 'Name', ...report.tableMetrics.map(metric => metric.label)], ...report.rows.map(row => [row.name, ...row.values])] : []),
      ...supplemental,
    ]
    const csv = rows.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${fileName}.csv`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    setNotice('CSV export downloaded.')
  }
  async function exportExcel() { setNotice('Excel export is pending.') }
  return <div className="relative">
    <details ref={menu.menu}>
      <summary className={`${compactControl} list-none [&::-webkit-details-marker]:hidden`}><Download size={14} /> Download <ChevronDown size={13} /></summary>
      <div data-dropdown-panel className={`absolute ${menu.panelPosition} right-0 z-50 w-56 rounded-xl border border-edge bg-white p-1.5 shadow-lg`}>
        {['PDF', 'Excel', 'CSV', 'PowerPoint'].map(v => {
          const enabled = v === 'CSV'
          const Icon = enabled ? FileSpreadsheet : FileText
          return <button key={v} disabled={!enabled} onClick={v === 'CSV' ? exportCsv : () => { close(); void exportExcel() }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left font-medium enabled:hover:bg-[#e8f6f0] disabled:text-muted"><Icon size={16} />{v}<span className="ml-auto text-xs text-muted">{enabled ? 'Download' : 'Pending'}</span></button>
        })}
      </div>
    </details>
    <span className="sr-only" role="status">{notice}</span>
  </div>
}

function DateRangeSelector({ value, onApply, source }: { value: Filters; onApply: (value: Filters) => void; source?: Source }) {
  const menu = useDropdown()
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState('')
  useEffect(() => { setDraft(value); setError('') }, [value])
  const todayKey = new Date(Date.now() - (source === 'GSC' ? 3 : 0) * 86400000).toISOString().slice(0, 10)
  const presets = [
    { label: 'Previous month', range: previousCompleteMonth() },
    { label: 'Last 30 days', range: lastDays(30, todayKey) },
    { label: 'Last 90 days', range: lastDays(90, todayKey) },
  ]
  function applySelection(next: Filters) {
    const applied = source === 'Semrush' ? { ...next, grain: 'Monthly' as Grain } : next
    setDraft(applied)
    setError('')
    onApply(applied)
    menu.close(false)
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    const count = daysIn(draft)
    if (!draft.start || !draft.end || draft.start > draft.end || !Number.isInteger(count) || count < 1 || count > 365 || draft.end > todayKey) {
      setError('Choose a valid date range from 1 to 365 days.'); return
    }
    setError('')
    onApply(source === 'Semrush' ? { ...draft, grain: 'Monthly' } : draft)
    menu.close()
  }
  return <details ref={menu.menu} className="relative z-10">
    <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><CalendarDays size={14} className="text-muted" /><span className="text-muted">Timeline</span><span>{source === 'Semrush' && value.semrushSnapshot === 'current' ? 'Latest Snapshot' : rangeLabel(value)}</span><ChevronDown size={13} /></summary>
    <form data-dropdown-panel onSubmit={submit} noValidate className={`absolute ${menu.panelPosition} right-0 z-50 grid w-[min(21rem,calc(100vw-2rem))] gap-3 rounded-xl border border-edge bg-white p-3 shadow-lg`}>
      <div><p className="text-xs font-bold tracking-wide text-muted uppercase">{source === 'Semrush' ? 'Snapshot selection' : 'Quick ranges'}</p>
        <div className="mt-1.5 grid grid-cols-3 gap-1">
          {source === 'Semrush' && <>
            <button type="button" onClick={() => applySelection({ ...draft, ...previousCompleteMonth(), semrushSnapshot: 'historical' })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">November 2026</button>
            <button type="button" onClick={() => applySelection({ ...draft, semrushSnapshot: 'current' })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">Latest Snapshot</button>
          </>}
          {source !== 'Semrush' && presets.map(preset => <button key={preset.label} type="button" onClick={() => applySelection({ ...draft, ...preset.range })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">{preset.label}</button>)}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {(['start', 'end'] as const).map(key => <label key={key} className="grid gap-1 text-sm font-semibold capitalize">{key} date<input aria-label={`${key} date`} className={`${field} min-w-0 w-full`} type="date" max={todayKey} value={draft[key]} onChange={e => { setDraft({ ...draft, [key]: e.target.value }); setError('') }} /></label>)}
      </div>
      {error && <p role="alert" className="text-sm font-medium text-[#a12620]">{error}</p>}
      <div className="flex justify-end gap-2"><button type="button" className={light} onClick={() => { setDraft(value); menu.close() }}>Cancel</button><button type="submit" className={`${dark} min-h-10`}><RefreshCw size={15} /> Apply</button></div>
    </form>
  </details>
}

function KpiCards({ report, sourceLabel }: { report: Report; sourceLabel: string }) {
  return <div data-visualization="kpi-cards" className={`grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 ${report.kind === 'Keywords' ? 'md:grid-cols-3 xl:grid-cols-6' : report.metrics.length === 3 ? 'md:grid-cols-3' : 'lg:grid-cols-4'}`}>
    {report.metrics.map((m, i) => {
      const previous = report.previous[i]
      const change = previous !== null && previous !== undefined && previous !== 0 ? (report.totals[i] / previous - 1) * 100 : null
      const good = m.lower ? (change ?? 0) <= 0 : (change ?? 0) >= 0
      const Arrow = (change ?? 0) < 0 ? ArrowDownRight : ArrowUpRight
      return <article key={m.label} className={`${card} px-3.5 py-3`}>
        <div className="flex items-start justify-between gap-2">
          <h3 title={m.description} className="text-[12px] leading-4 font-semibold text-muted">{m.label}</h3>
          <span className="text-[10px] font-bold tracking-wide text-[#597067] uppercase">{sourceLabel}</span>
        </div>
        <p title={display(report.totals[i], m)} className="mt-1 font-display text-[26px] leading-none font-extrabold tracking-[-.045em] tabular-nums">{display(report.totals[i], m, true)}</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px]">
          {change !== null && <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-bold ${good ? 'bg-[#e7f6ed] text-[#1b6647]' : 'bg-[#fcebea] text-[#9e2d28]'}`}><Arrow size={11} aria-hidden="true" />{change >= 0 ? '+' : '−'}{Math.abs(change).toFixed(1)}%</span>}
          {change === null ? <span className={subtle}>Previous period unavailable</span> : <span className={subtle}>Prev. {display(previous, m, true)}</span>}
        </div>
      </article>
    })}
  </div>
}

function Insights({ insights }: { insights: Insight[] }) {
  const icons = [TrendingUp, Search, Lightbulb]
  return <aside data-visualization="insights" className={`${card} p-3.5`}>
    <h2 className="flex items-center gap-2 font-display text-[17px] font-extrabold tracking-tight"><span className="grid size-7 shrink-0 place-items-center rounded-md bg-[#dff5ee] text-[#176b59]"><Sparkles size={15} /></span>Key Insights</h2>
    <div className="mt-2.5 grid gap-1.5">
      {insights.map((insight, i) => {
        const Icon = icons[i % icons.length]
        return <article key={insight.title} className="flex gap-2 rounded-lg border border-[#e8ece5] bg-[#f6f8f4] px-2.5 py-2 text-[13px]">
          <Icon size={16} className="mt-0.5 shrink-0 text-[#197260]" aria-hidden="true" />
          <div><h3 className="font-semibold leading-5">{insight.title}</h3><p className="mt-0.5 leading-5 text-muted">{insight.text}</p></div>
        </article>
      })}
    </div>
  </aside>
}

const sliceColors = ['#17796a', '#20cbb9', '#8dd7b9', '#e9b359']
type TimelineBucket = { date: string; current: number[]; prior: number[] }

function aggregateReport(report: Report, grain: Grain): TimelineBucket[] {
  const groups: { current: Entry[]; prior: Entry[] }[] = []
  report.now.forEach((row, index) => {
    const month = Number(row.date.slice(5, 7));
    const key = grain === 'Yearly' ? row.date.slice(0, 4) : grain === 'Quarterly' ? `${row.date.slice(0, 4)}-Q${Math.ceil(month / 3)}` : grain === 'Monthly' ? row.date.slice(0, 7) : grain === 'Weekly' ? String(Math.floor(index / 7)) : row.date
    const previous = groups.at(-1)
    const previousDate = previous?.current[0]?.date
    const previousMonth = previousDate ? Number(previousDate.slice(5, 7)) : 0;
    const previousKey = previousDate ? grain === 'Yearly' ? previousDate.slice(0, 4) : grain === 'Quarterly' ? `${previousDate.slice(0, 4)}-Q${Math.ceil(previousMonth / 3)}` : grain === 'Monthly' ? previousDate.slice(0, 7) : grain === 'Weekly' ? String(groups.length - 1) : previousDate : null
    if (!previous || key !== previousKey) groups.push({ current: [], prior: [] })
    groups.at(-1)?.current.push(row)
    if (report.before[index]) groups.at(-1)?.prior.push(report.before[index])
  })
  return groups.map(group => ({
    date: group.current[0].date,
    current: summarize(group.current, report.kind, report.metrics),
    prior: summarize(group.prior, report.kind, report.metrics),
  }))
}

function periodLabel(value: string, grain: Grain) {
  if (value === 'latest') return 'Latest snapshot'
  if (grain === 'Yearly') return value.slice(0, 4)
  if (grain === 'Quarterly') return `${value.slice(0, 4)} Q${Math.ceil(Number(value.slice(5, 7)) / 3)}`
  if (grain === 'Monthly') return toDate(value).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
  return grain === 'Weekly' ? `Week of ${longDate(value)}` : longDate(value)
}

function CompactExportControls({ rows, metrics, selected, filters, fileName }: { rows: TimelineBucket[]; metrics: Metric[]; selected: number[]; filters: Filters; fileName: string }) {
  const [notice, setNotice] = useState('')
  const safeSelected = selected.filter(index => index >= 0 && index < metrics.length && metrics[index])
  const data = rows.map(row => [periodLabel(row.date, filters.grain), ...safeSelected.map(index => row.current[index])])
  const header = ['Date or reporting period', ...safeSelected.map(index => metrics[index].label)]
  function downloadCsv() {
    const values = [
      ['Reporting period', rangeLabel(filters)],
      ['Granularity', filters.grain],
      [],
      header,
      ...data,
    ]
    const csv = values.map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${fileName}-${filters.grain.toLowerCase()}.csv`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    setNotice('Complete CSV dataset downloaded.')
  }
  async function downloadExcel() { setNotice('Excel export is pending.') }
  return <div className="flex flex-wrap items-center justify-between gap-2">
    <p className="text-[12px] text-muted">Exports include all {rows.length} periods in the selected range.</p>
    <div className="flex gap-1.5">
      <button type="button" disabled title="Excel export pending" onClick={downloadExcel} className={`${light} min-h-9 px-3 text-sm`}><FileSpreadsheet size={15} /> Excel</button>
      <button type="button" onClick={downloadCsv} className={`${light} min-h-9 px-3 text-sm`}><FileText size={15} /> CSV</button>
    </div>
    <span className="sr-only" role="status">{notice}</span>
  </div>
}

function PerformanceTable({ rows, metrics, selected, filters, fileName }: { rows: TimelineBucket[]; metrics: Metric[]; selected: number[]; filters: Filters; fileName: string }) {
  const [sort, setSort] = useState({ key: -1, desc: false })
  const [page, setPage] = useState(0)
  const pageSize = 10
  useEffect(() => setPage(0), [rows, selected, sort])
  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const result = sort.key === -1 ? a.date.localeCompare(b.date) : a.current[sort.key] - b.current[sort.key]
    return sort.desc ? -result : result
  }), [rows, sort])
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const visible = sorted.slice(page * pageSize, (page + 1) * pageSize)
  const safeSelected = selected.filter(key => key >= 0 && key < metrics.length && metrics[key])
  const columns = [{ label: 'Date or reporting period', key: -1 }, ...safeSelected.map(key => ({ label: metrics[key].label, key }))]
  return <div data-visualization="table" className="mt-3 grid gap-2">
    <CompactExportControls rows={rows} metrics={metrics} selected={selected} filters={filters} fileName={fileName} />
    <div className="overflow-x-auto rounded-xl border border-edge" role="region" aria-label="Performance timeline table" tabIndex={0}>
      <table className="w-full min-w-[620px] text-[13px]">
        <thead className="bg-[#f4f7f3]"><tr>{columns.map((column, index) => {
          const active = sort.key === column.key
          const Icon = sort.desc ? ArrowDown : ArrowUp
          return <th key={column.label} scope="col" aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'} className={index ? 'text-right' : 'text-left'}>
            <button type="button" onClick={() => setSort({ key: column.key, desc: active ? !sort.desc : column.key !== -1 })} className={`inline-flex min-h-10 items-center gap-1 px-3 font-semibold ${active ? 'text-[#155f50]' : 'text-muted'}`}>{column.label}{active && <Icon size={13} />}</button>
          </th>
        })}</tr></thead>
        <tbody>{visible.map(row => <tr key={row.date} className="border-t border-edge hover:bg-[#f8faf7]">
          <th scope="row" className="px-3 py-2 text-left font-semibold whitespace-nowrap">{periodLabel(row.date, filters.grain)}</th>
          {safeSelected.map(index => <td key={index} className="px-3 py-2 text-right whitespace-nowrap text-muted tabular-nums">{display(row.current[index], metrics[index])}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {pages > 1 && <div className="flex items-center justify-end gap-2 text-[12px]">
      <span className="text-muted">Page {page + 1} of {pages}</span>
      <button type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)} className={`${light} min-h-9 px-3 disabled:opacity-45`}>Previous</button>
      <button type="button" disabled={page + 1 === pages} onClick={() => setPage(value => value + 1)} className={`${light} min-h-9 px-3 disabled:opacity-45`}>Next</button>
    </div>}
  </div>
}

function KeywordRecords({ rows, metrics }: { rows: NonNullable<Report['keywordRows']>; metrics: NonNullable<Report['tableMetrics']> }) {
  const [page, setPage] = useState(0)
  const pageSize = 25
  const pages = Math.max(1, Math.ceil(rows.length / pageSize))
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize)
  useEffect(() => setPage(0), [rows])
  return <section className={`${card} mt-3 p-3`} aria-label="Retrieved keyword records">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="font-display text-[17px] font-extrabold tracking-tight">Keyword Ranking Insights</h2><span className="text-[12px] font-semibold text-muted">{rows.length ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, rows.length)} of ${rows.length}` : '0'} retrieved keyword records · limited coverage</span></div>
    <div className="mt-2 overflow-x-auto rounded-xl border border-edge">
      <table className="w-full min-w-[900px] text-[13px]"><thead className="bg-[#f4f7f3]"><tr><th className="px-3 py-2 text-left">Keyword</th><th className="px-3 py-2 text-left">Content type</th>{metrics.map(metric => <th key={metric.id} className="px-3 py-2 text-right">{metric.label}</th>)}<th className="px-3 py-2 text-left">Primary ranking URL</th></tr></thead><tbody>{visible.map(row => <tr key={`${row.name}-${row.url}`} className="border-t border-edge"><th scope="row" className="max-w-[250px] px-3 py-2 text-left font-semibold">{row.name}</th><td className="px-3 py-2 text-left text-muted">{row.category ?? 'Unclassified'}</td>{row.values.map((value, index) => <td key={index} className="px-3 py-2 text-right tabular-nums">{display(value, metrics[index])}</td>)}<td className="max-w-[360px] truncate px-3 py-2 text-left text-muted" title={(row.urls ?? [row.url]).join('\n')}>{row.url || 'Unavailable'}{(row.urls?.length ?? 0) > 1 ? ` (+${row.urls!.length - 1} more)` : ''}</td></tr>)}</tbody></table>
    </div>
    {pages > 1 && <div className="mt-2 flex items-center justify-end gap-2 text-[12px]"><span className="text-muted">Page {page + 1} of {pages}</span><button type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)} className={`${light} min-h-9 px-3 disabled:opacity-45`}>Previous</button><button type="button" disabled={page + 1 === pages} onClick={() => setPage(value => value + 1)} className={`${light} min-h-9 px-3 disabled:opacity-45`}>Next</button></div>}
  </section>
}

function SupplementalTables({ tables }: { tables: NonNullable<Report['supplementalTables']> }) {
  return <div className="grid gap-3">{tables.map(table => <section key={table.title} className={`${card} p-3.5`}><div className="flex items-baseline justify-between gap-2"><h2 className="font-display text-[17px] font-extrabold tracking-tight">{table.title}</h2><span className="text-[12px] text-muted">{table.rows.length} retrieved rows - limited coverage</span></div><div className="mt-3 overflow-x-auto rounded-lg border border-edge"><table className="w-full min-w-[640px] text-[13px]"><thead className="bg-[#f4f7f3]"><tr><th className="px-3 py-2 text-left">Name</th>{table.metrics.map(metric => <th key={metric.id} className="px-3 py-2 text-right">{metric.label}</th>)}</tr></thead><tbody>{table.rows.map(row => <tr key={`${table.title}-${row.name}`} className="border-t border-edge"><th className="max-w-[360px] truncate px-3 py-2 text-left" title={row.url}>{row.name}</th>{row.values.map((value, index) => <td key={index} className="px-3 py-2 text-right tabular-nums">{display(value, table.metrics[index])}</td>)}</tr>)}</tbody></table></div></section>)}</div>
}

function Timeline({ report, filters, onFilters, chartTypes, showTables, extraControl, compare = false, initialMetric = null, fileName }: { report: Report; filters: Filters; onFilters: (v: Filters) => void; chartTypes: TimelineChart[]; showTables: boolean; extraControl?: ReactNode; compare?: boolean; initialMetric?: number | null; fileName: string }) {
  const metricIds = report.metrics.map(metric => metric.id)
  const metricKey = metricIds.join('|')
  const initialId = initialMetric !== null && report.metrics[initialMetric] ? report.metrics[initialMetric].id : compare ? report.metrics[0]?.id ?? null : null
  const [selectedId, setSelectedId] = useState<string | null>(initialId)
  const [showPrior, setShowPrior] = useState(compare)
  const [hiddenIds, setHiddenIds] = useState<string[]>([])
  useEffect(() => {
    setSelectedId(current => reconcileMetricSelection(metricIds, current, []).selectedId ?? initialId)
    setHiddenIds(current => reconcileMetricSelection(metricIds, selectedId, current).hiddenIds)
    setShowPrior(compare)
  }, [metricKey, compare, initialId])
  const index = selectedId === null ? null : metricIds.indexOf(selectedId)
  const overall = index === null || index < 0
  const normalized = overall && report.kind === 'Search Metrics'
  const currentSnapshot = report.timelineTitle === 'Latest Semrush Snapshot'
  const isGsc = report.disclaimer.startsWith('Google Search Console')
  const days = daysIn(filters)
  const disabledGrains = isGsc ? grains.filter(grain => grain === 'Daily' ? days > 31 : grain === 'Weekly' ? days > 182 : grain === 'Monthly' ? days > 730 : grain === 'Quarterly' ? days > 1460 : days > 1825) : grains.filter(grain => grain !== 'Monthly')
  const granularityOptions = isGsc ? grains : (['Monthly'] as const)
  const choices = report.kind === 'Traffic' ? [1, 2].filter(i => i < report.metrics.length) : report.metrics.map((_, i) => i)
  const defaultKeywordIds = (report.metrics.length > 4 ? report.metrics.slice(3, 5) : report.metrics).map(metric => metric.id)
  const selected = index !== null && index >= 0 ? [index] : report.kind === 'Keywords' ? defaultKeywordIds.map(id => metricIds.indexOf(id)).filter(i => i >= 0) : choices
  const visible = selected.filter(i => report.metrics[i] && !hiddenIds.includes(report.metrics[i].id))
  function choose(i: number | null) { setSelectedId(i === null ? null : report.metrics[i]?.id ?? null); setHiddenIds([]) }
  const points = useMemo(() => aggregateReport(report, filters.grain), [report, filters.grain])
  const renderableCharts = chartTypes
  const subtitle = normalized ? `${filters.grain} normalized trend · First interval = 100 for each metric. Hover for actual values.` :
    report.kind === 'Traffic' ? `${filters.grain} website sessions · Sample data` : report.kind === 'Keywords' ? `${filters.grain} ranking snapshots · End of each interval` : `${filters.grain} trend${index === null || !report.metrics[index] ? ' · Sample data' : ` · ${report.metrics[index].label}`}`
  const displayedSubtitle = currentSnapshot
    ? 'Latest snapshot only - No historical trend supplied'
    : `${subtitle}${points.length === 1 ? ' · One aggregated interval; switch to Daily or Weekly for a multi-point trend.' : ''}${isGsc && disabledGrains.length ? ' · Longer intervals are enabled only when the selected range is sufficient.' : !isGsc ? ' · Stored snapshot intervals only.' : ''}`
  const metricButton = 'flex min-h-9 items-center gap-1.5 rounded-lg border border-edge px-2.5 text-[13px] font-semibold text-muted hover:bg-[#f7faf7] aria-pressed:border-[#b9d9cf] aria-pressed:bg-[#eef8f4] aria-pressed:text-[#145848]'
  return <section className={`${card} p-3`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="font-display text-[17px] font-extrabold tracking-tight">{report.timelineTitle ?? (report.kind === 'Keywords' ? 'Keyword Performance Timeline' : 'Performance Timeline')}</h2><p className="text-[12px] text-muted">{displayedSubtitle}</p></div>
      <div className="flex flex-wrap gap-2">{currentSnapshot ? <span className="inline-flex min-h-9 items-center rounded-lg border border-edge bg-[#f7faf7] px-2.5 text-[13px] font-semibold text-muted">Latest Snapshot</span> : <Select label="Reporting granularity" value={filters.grain} options={granularityOptions} disabledOptions={disabledGrains} onChange={grain => onFilters({ ...filters, grain })} />} {extraControl}</div>
    </div>
    <div className="my-2 flex flex-wrap gap-1.5" role="group" aria-label="Timeline metric">
      <button type="button" onClick={() => choose(null)} aria-pressed={overall} className={metricButton}><LayoutGrid size={15} />{report.kind === 'LLM Visibility' ? 'All metrics' : 'Overall'}</button>
      {choices.map(i => report.metrics[i] ? <button type="button" key={report.metrics[i].id} onClick={() => choose(i)} aria-pressed={i === index} className={metricButton}><span className="size-2 rounded-full" style={{ background: report.metrics[i].color }} />{report.metrics[i].label}</button> : null)}
    </div>
    {renderableCharts.length
      ? renderableCharts.map(chartType => <MetricTimeline key={chartType} metrics={report.metrics} selected={visible} points={points} grain={filters.grain} type={chartType} normalized={normalized} showPrior={!overall && report.kind !== 'Traffic' && showPrior} />)
      : !showTables && <div className="mt-2 rounded-lg border border-edge px-4 py-10 text-center text-muted">No chart type is selected. Open Visibility and choose a chart format.</div>}
    {showTables && <PerformanceTable rows={points} metrics={report.metrics} selected={visible} filters={filters} fileName={fileName} />}
    {showTables && report.keywordRows?.length && report.tableMetrics ? <KeywordRecords rows={report.keywordRows} metrics={report.tableMetrics} /> : null}
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1" role="group" aria-label="Chart legend">
      {selected.map(i => report.metrics[i] ? selected.length === 1
        ? <span key={i} className="inline-flex items-center gap-2 px-2 py-1 text-muted"><span className="h-[3px] w-4 rounded-full" style={{ background: report.metrics[i].color }} />{report.metrics[i].label}</span>
        : <button key={i} type="button" aria-pressed={!hiddenIds.includes(report.metrics[i].id)} aria-disabled={visible.length === 1 && visible[0] === i} onClick={() => {
          const id = report.metrics[i].id
          if (hiddenIds.includes(id)) setHiddenIds(hiddenIds.filter(item => item !== id))
          else if (visible.length > 1) setHiddenIds([...hiddenIds, id])
        }} className="inline-flex min-h-9 items-center gap-2 rounded-lg px-2 text-[13px] text-muted hover:bg-[#f7faf7] aria-[pressed=false]:line-through">
          <span className="h-[3px] w-4 rounded-full" style={{ background: report.metrics[i].color }} />{report.metrics[i].label}
        </button> : null)}
      {!overall && report.kind !== 'Traffic' && <button aria-pressed={showPrior} onClick={() => setShowPrior(!showPrior)} className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-[13px] font-medium text-muted hover:bg-[#f7faf7] aria-pressed:bg-[#e8f6f0]"><span className="w-5 border-t-2 border-dashed border-[#82958b]" />Previous period</button>}
    </div>
  </section>
}

function MetricTimeline({ metrics, selected, points, grain, type, normalized, showPrior }: { metrics: Metric[]; selected: number[]; points: TimelineBucket[]; grain: Grain; type: TimelineChart; normalized: boolean; showPrior: boolean }) {
  const gradient = useId()
  const activeSelected = selected.filter(index => index >= 0 && index < metrics.length && metrics[index])
  if (!activeSelected.length) return <div className="mt-2 rounded-lg border border-edge px-4 py-10 text-center text-muted">No compatible metrics are available for this report.</div>
  if (!points.length) return <div data-visualization-type={type} className="mt-2 rounded-lg border border-edge px-4 py-10 text-center text-muted">No observations are available for the selected reporting period.</div>
  const m = metrics[activeSelected[0]]
  const axis = (v: number) => normalized ? String(Math.round(v)) : m.unit === 'count' ? compact.format(v) : m.unit === 'percent' ? `${Number(v.toFixed(1))}%` : String(Number(v.toFixed(1)))
  const tickDate = (v: string) => v === 'latest' ? 'Latest' : grain === 'Yearly' ? v.slice(0, 4) : grain === 'Quarterly' ? `${v.slice(0, 4)} Q${Math.ceil(Number(v.slice(5, 7)) / 3)}` : grain === 'Monthly' ? toDate(v).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }) : shortDate(v)
  const Chart = type === 'Bar Chart' ? BarChart : type === 'Line Chart' ? LineChart : AreaChart
  const rows = points.map(p => ({
    ...p, prev: p.prior[activeSelected[0]],
    ...Object.fromEntries(activeSelected.map(i => [`metric${i}`, normalized ? p.current[i] / (points[0]?.current[i] || 1) * 100 : p.current[i]])),
  }))
  const series = [
    ...(showPrior ? [{ key: 'prev', name: 'Previous period', color: '#82958b', prior: true, index: activeSelected[0] }] : []),
    ...activeSelected.map(i => ({ key: `metric${i}`, name: metrics[i].label, color: metrics[i].color, prior: false, index: i })),
  ]
  return <div data-visualization-type={type} className="mt-2 h-[220px] w-full min-w-0" aria-label={normalized ? 'Normalized search metrics chart' : `${activeSelected.map(i => metrics[i].label).join(' and ')} chart`}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <Chart data={rows} margin={{ top: 8, right: 13, bottom: 0, left: 0 }}>
          <defs>{series.map(s => <linearGradient key={s.key} id={`${gradient}-${s.key}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={s.color} stopOpacity={selected.length > 1 ? .10 : .18} /><stop offset="100%" stopColor={s.color} stopOpacity={.015} /></linearGradient>)}</defs>
          <CartesianGrid vertical={false} stroke="#e6ebe6" strokeDasharray="4 4" />
          <XAxis dataKey="date" tickFormatter={tickDate} minTickGap={24} tickMargin={9} tick={{ fill: '#566578', fontSize: 12 }} axisLine={false} tickLine={false} padding={{ left: 4, right: 9 }} />
          <YAxis width={normalized ? 70 : 49} tickFormatter={axis} tick={{ fill: '#566578', fontSize: 12 }} axisLine={false} tickLine={false} tickCount={5} domain={normalized && type !== 'Bar Chart' ? ['auto', 'auto'] : [0, 'auto']} label={normalized ? { value: 'Index (100 = baseline)', angle: -90, position: 'insideLeft', offset: 8, fill: '#566578', fontSize: 12, style: { textAnchor: 'middle' } } : undefined} />
          {normalized && <ReferenceLine y={100} stroke="#7a8d83" strokeDasharray="4 4" />}
          <Tooltip labelFormatter={v => String(v) === 'latest' || grain === 'Yearly' || grain === 'Quarterly' || grain === 'Monthly' ? tickDate(String(v)) : longDate(String(v))}
            formatter={(value, name, item) => {
              const s = series.find(entry => entry.key === item.dataKey)
              const actual = normalized && s ? item.payload?.current?.[s.index] : value
              const metricForValue = s ? metrics[s.index] : m
              return [display(Number(actual ?? value), metricForValue), name]
            }} contentStyle={{ borderRadius: 12, borderColor: '#e0e8e0', boxShadow: '0 6px 14px #102b2214' }} />
          {series.map(s => type === 'Bar Chart'
            ? <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[3, 3, 0, 0]} isAnimationActive={false} />
            : type === 'Line Chart'
              ? <Line key={s.key} dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={s.prior ? 2 : 2.5} strokeDasharray={s.prior ? '5 5' : undefined} dot={points.length === 1} type="monotone" isAnimationActive={false} />
              : <Area key={s.key} dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={s.prior ? 2 : 2.5} strokeDasharray={s.prior ? '5 5' : undefined} fill={s.prior ? 'none' : `url(#${gradient}-${s.key})`} baseValue={normalized ? 'dataMin' : 0} dot={points.length === 1} type="monotone" isAnimationActive={false} />)}
        </Chart>
      </ResponsiveContainer>
    </div>
}

function Distribution({ report, type }: { report: Report; type: DistributionChart }) {
  const keywords = report.kind === 'Keywords'
  const traffic = report.kind === 'Traffic'
  const groups = [report.rows.slice(0, 1), report.rows.slice(1, 3), report.rows.slice(3, 5), report.rows.slice(5)]
  const values: Band[] = report.bands ?? ['Top result', 'Results 2–3', 'Results 4–5', 'Results 6–8'].map((name, i) => ({
    name, color: sliceColors[i], value: groups[i].reduce((sum, row) => sum + row.values[0], 0),
  }))
  const total = values.reduce((sum, b) => sum + b.value, 0)
  return <section data-visualization-type={type} className={`${card} p-3.5`}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h2 className="font-display text-[17px] font-extrabold tracking-tight">{report.distributionTitle ?? (keywords ? 'Where Fortinet Ranks on Google' : traffic ? 'Session Distribution' : 'Performance Distribution')} <span className="text-[12px] font-semibold text-muted">· {type}</span></h2>
      <p className="mt-0.5 text-[12px] text-muted">{report.distributionDescription ?? (keywords ? 'Ranking distribution at the end of the selected period · Positions 1–100' : traffic ? 'Sample sessions by channel' : 'Click share across the eight featured queries')}</p></div>
    </div>
    <div className={`mt-2 grid items-center gap-4 min-[500px]:grid-cols-[minmax(145px,.8fr)_1fr] ${keywords ? 'lg:grid-cols-[minmax(195px,.65fr)_minmax(0,1fr)]' : ''}`}>
      <div className={`relative min-w-0 ${keywords ? 'h-48' : 'h-36'}`}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          {type === 'Horizontal Bar Chart' ? <BarChart data={values} layout="vertical" margin={{ left: 12, right: 12 }}><CartesianGrid horizontal={false} stroke="#e6ebe6" strokeDasharray="4 4" /><XAxis type="number" tickFormatter={value => compact.format(Number(value))} tick={{ fill: '#566578', fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis type="category" dataKey="name" width={90} tick={{ fill: '#566578', fontSize: 10 }} axisLine={false} tickLine={false} /><Tooltip formatter={(value, name) => [`${number.format(Number(value))} (${total ? (Number(value) / total * 100).toFixed(1) : '0.0'}%)`, name]} /><Bar dataKey="value" radius={[0, 3, 3, 0]} isAnimationActive={false}>{values.map(b => <Cell key={b.name} fill={b.color} />)}</Bar></BarChart> : type === 'Vertical Bar Chart' ? <BarChart data={values} margin={{ left: 0, right: 8 }}><CartesianGrid vertical={false} stroke="#e6ebe6" strokeDasharray="4 4" /><XAxis dataKey="name" tick={{ fill: '#566578', fontSize: 10 }} axisLine={false} tickLine={false} /><YAxis tickFormatter={value => compact.format(Number(value))} tick={{ fill: '#566578', fontSize: 11 }} axisLine={false} tickLine={false} /><Tooltip formatter={(value, name) => [`${number.format(Number(value))} (${total ? (Number(value) / total * 100).toFixed(1) : '0.0'}%)`, name]} /><Bar dataKey="value" radius={[3, 3, 0, 0]} isAnimationActive={false}>{values.map(b => <Cell key={b.name} fill={b.color} />)}</Bar></BarChart> : <PieChart><Pie data={values} dataKey="value" nameKey="name" outerRadius="92%" innerRadius={type === 'Doughnut Chart' ? '68%' : 0} paddingAngle={3} stroke="none" isAnimationActive={false}>{values.map(b => <Cell key={b.name} fill={b.color} />)}</Pie><Tooltip formatter={(value, name) => [`${number.format(Number(value))} (${total ? (Number(value) / total * 100).toFixed(1) : '0.0'}%)`, name]} /></PieChart>}
        </ResponsiveContainer>
        {keywords && type === 'Doughnut Chart' && <div className="pointer-events-none absolute inset-0 grid place-content-center text-center"><strong className="font-display text-[26px] leading-tight font-extrabold tabular-nums">{number.format(total)}</strong><span className="text-muted">Total keywords</span></div>}
      </div>
      <div className="divide-y divide-edge">{values.map(({ name, value, color }) => <div key={name} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 py-1.5"><span className="flex items-center gap-2 text-muted"><span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />{name}</span><strong className="tabular-nums">{number.format(value)}</strong><span className="w-[52px] text-right text-muted tabular-nums">{(total ? value / total * 100 : 0).toFixed(1)}%</span></div>)}</div>
    </div>
  </section>
}

function RankingDistributionTimeline({ intervals, grain }: { intervals: TimelineBand[]; grain: Grain }) {
  const names = intervals.flatMap(interval => interval.bands.map(band => band.name)).filter((name, index, all) => all.indexOf(name) === index)
  const colors = new Map(intervals.flatMap(interval => interval.bands.map(band => [band.name, band.color] as const)))
  const data = intervals.map(interval => Object.fromEntries([
    ['date', interval.date],
    ...names.map(name => [name, interval.bands.find(band => band.name === name)?.value ?? 0]),
  ]))
  return <section className={`${card} p-3.5`}>
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="font-display text-[17px] font-extrabold tracking-tight">Ranking Distribution Over Time</h2><p className="mt-0.5 text-[12px] text-muted">Mutually exclusive observed-position buckets per {intervals.length > 1 ? 'interval' : 'selected period'}; values are not cumulative.</p></div><span className="inline-flex min-h-9 items-center rounded-lg border border-edge bg-[#f7faf7] px-2.5 text-[13px] font-semibold text-muted">Stacked bars</span></div>
    <div className="mt-2 h-[220px] w-full min-w-0"><ResponsiveContainer width="100%" height="100%" minWidth={0}><BarChart data={data} margin={{ top: 8, right: 13, bottom: 0, left: 0 }}><CartesianGrid vertical={false} stroke="#e6ebe6" strokeDasharray="4 4" /><XAxis dataKey="date" tickFormatter={value => periodLabel(String(value), grain)} tick={{ fill: '#566578', fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis tickFormatter={value => compact.format(Number(value))} tick={{ fill: '#566578', fontSize: 11 }} axisLine={false} tickLine={false} /><Tooltip labelFormatter={value => periodLabel(String(value), grain)} formatter={(value, name, item) => { const total = names.reduce((sum, key) => sum + Number(item.payload?.[key] ?? 0), 0); return [`${number.format(Number(value))} (${total ? (Number(value) / total * 100).toFixed(1) : '0.0'}%)`, name] }} />{names.map(name => <Bar key={name} dataKey={name} stackId="ranking" fill={colors.get(name)} isAnimationActive={false} />)}</BarChart></ResponsiveContainer></div>
  </section>
}

function KeywordMovement({ changes }: { changes: KeywordChangeSummary }) {
  const signed = (value: number) => `${value > 0 ? '+' : ''}${number.format(value)}`
  return <section className={`${card} p-3.5`} aria-label="Keyword ranking movement">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="font-display text-[17px] font-extrabold tracking-tight">Keyword Ranking Movement</h2><p className="mt-0.5 text-[12px] text-muted">Observed query changes versus the comparable finalized period. Negative bars indicate declines or queries no longer observed.</p></div>{changes.limited && <span className="inline-flex min-h-9 items-center rounded-lg border border-[#eaddb7] bg-[#fff7e3] px-2.5 text-[12px] font-semibold text-[#765416]">Coverage limited</span>}</div>
    <div className="mt-2 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(230px,.45fr)]">
      <div className="h-[220px] min-w-0"><ResponsiveContainer width="100%" height="100%" minWidth={0}><BarChart data={changes.categories} layout="vertical" margin={{ top: 8, right: 14, bottom: 0, left: 8 }}><CartesianGrid horizontal={false} stroke="#e6ebe6" strokeDasharray="4 4" /><XAxis type="number" tickFormatter={value => number.format(Math.abs(Number(value)))} tick={{ fill: '#566578', fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis type="category" dataKey="name" width={108} tick={{ fill: '#566578', fontSize: 11 }} axisLine={false} tickLine={false} /><ReferenceLine x={0} stroke="#82958b" /><Tooltip formatter={(value, name) => [`${Number(value) > 0 ? '+' : ''}${number.format(Number(value))}`, name]} /><Bar dataKey="value" radius={[0, 3, 3, 0]} isAnimationActive={false}>{changes.categories.map(category => <Cell key={category.name} fill={category.color} />)}</Bar></BarChart></ResponsiveContainer></div>
      <div className="grid content-center gap-2 text-[13px]"><div className="flex items-center justify-between gap-3 border-b border-edge pb-1.5"><span className="text-muted">Net position change</span><strong className={changes.positionDelta >= 0 ? 'text-[#176655]' : 'text-[#a12620]'}>{signed(changes.positionDelta)} <span className="font-normal text-muted">(positive is better)</span></strong></div><div className="flex items-center justify-between gap-3 border-b border-edge pb-1.5"><span className="text-muted">Clicks change</span><strong>{signed(changes.clicksDelta)}</strong></div><div className="flex items-center justify-between gap-3"><span className="text-muted">Impressions change</span><strong>{signed(changes.impressionsDelta)}</strong></div></div>
    </div>
  </section>
}

function DataTable({ report }: { report: Report }) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState({ key: 0, desc: report.kind !== 'Keywords' })
  const [page, setPage] = useState(0)
  const pageSize = 25
  const table = useMemo(() => report.rows.filter(row => `${row.name} ${row.url}`.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => {
    const result = sort.key === -1 ? a.name.localeCompare(b.name) : a.values[sort.key] - b.values[sort.key]
    return sort.desc ? -result : result
  }), [report.rows, query, sort])
  useEffect(() => setPage(0), [report.rows, query, sort])
  const pages = Math.max(1, Math.ceil(table.length / pageSize))
  const visibleRows = table.slice(page * pageSize, (page + 1) * pageSize)
  const metrics = report.tableMetrics ?? report.metrics
  const columns = [report.rowLabel ?? (report.kind === 'Keywords' ? 'Keyword / Ranking URL' : report.kind === 'Search Metrics' ? 'Search query' : 'Channel'), ...metrics.map(m => m.label.replace('Average ', 'Avg. '))]
  return <section data-visualization="table" className={`${card} p-3.5`}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="font-display text-[17px] font-extrabold tracking-tight">{report.tableTitle}</h2><p className="text-[12px] text-muted">{table.length ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, table.length)} of ${table.length}` : '0'} results · KPI totals use all retrieved rows</p></div>
      <label className="relative max-w-full"><Search size={16} aria-hidden="true" className="absolute top-3.5 left-3 text-muted" /><input type="search" aria-label="Search table" placeholder="Search results…" className={`${field} w-48 max-w-full pl-9`} value={query} onChange={e => setQuery(e.target.value)} /></label>
    </div>
    <div className="mt-3 overflow-x-auto rounded-lg border border-edge" role="region" aria-label="Scrollable performance data" tabIndex={0}>
      <table className="w-full min-w-[560px] text-[13px]">
        <thead className="bg-[#f4f7f3]">
          <tr>{columns.map((name, i) => {
            const key = i - 1
            const active = sort.key === key
            const Icon = sort.desc ? ArrowDown : ArrowUp
            return <th key={name} scope="col" aria-sort={active ? sort.desc ? 'descending' : 'ascending' : 'none'} className={i === 0 ? 'text-left' : 'text-right'}><button className={`inline-flex min-h-9 items-center gap-1 px-3 text-left font-semibold ${active ? 'text-[#155f50]' : 'text-muted'}`} onClick={() => setSort({ key, desc: active ? !sort.desc : key !== -1 })}>{name}{active && <Icon size={13} aria-hidden="true" />}</button></th>
          })}</tr>
        </thead>
        <tbody>{visibleRows.map(row => <tr key={row.name} className="border-t border-edge hover:bg-[#f8faf7]">
          <th scope="row" className="px-3 py-2.5 text-left font-semibold">{row.name}{report.kind === 'Keywords' && <span className="mt-0.5 block max-w-64 break-all font-normal text-muted">{row.url}</span>}</th>
          {row.values.map((v, i) => metrics[i] ? <td key={i} className="px-3 py-2.5 text-right whitespace-nowrap text-muted tabular-nums">{display(v, metrics[i])}</td> : null)}
        </tr>)}
        {!table.length && <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-muted">No matching results. Try another search term.</td></tr>}</tbody>
      </table>
    </div>
    {pages > 1 && <div className="flex items-center justify-end gap-2 text-[12px]"><span className="text-muted">Page {page + 1} of {pages}</span><button type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)} className={`${light} min-h-9 px-3 disabled:opacity-45`}>Previous</button><button type="button" disabled={page + 1 === pages} onClick={() => setPage(value => value + 1)} className={`${light} min-h-9 px-3 disabled:opacity-45`}>Next</button></div>}
  </section>
}

export function ReportContents({ report, filters, onFilters, format, extraControl, compare, initialMetric, fileName, visibility, sourceLabel }: { report: Report; filters: Filters; onFilters: (v: Filters) => void; format: Format; extraControl?: ReactNode; compare?: boolean; initialMetric?: number | null; fileName: string; visibility: VisibilityOption[]; sourceLabel: string }) {
  const timelineCharts = selectedTimelineCharts(visibility)
  const distributionCharts = selectedDistributionCharts(visibility, report.kind === 'Keywords')
  const showTables = visibility.includes('Tables')
  const showInsights = visibility.includes('Insights')
  const showCharts = timelineCharts.length > 0 || distributionCharts.length > 0 || visibility.includes('Bar Charts')
  const showKpis = visibility.includes('KPI Cards')
  return <div className="grid gap-3">
    {showKpis && format !== 'Table' && format !== 'Insights' && <KpiCards report={report} sourceLabel={sourceLabel} />}
    {(format === 'Graph' || format === 'Chart') && <>
      {(showCharts || showTables) && <Timeline report={report} filters={filters} onFilters={onFilters} chartTypes={timelineCharts} showTables={showTables} extraControl={extraControl} compare={compare} initialMetric={initialMetric} fileName={fileName} />}
      {showInsights && <Insights insights={report.insights} />}
      {distributionCharts.map(type => <Distribution key={type} report={report} type={type} />)}
      {visibility.includes('Bar Charts') && report.timelineBands && report.timelineBands.length > 0 && <RankingDistributionTimeline intervals={report.timelineBands} grain={filters.grain} />}
      {visibility.includes('Bar Charts') && report.keywordChanges && <KeywordMovement changes={report.keywordChanges} />}
      {showTables && <DataTable report={report} />}
      {showTables && report.supplementalTables?.length ? <SupplementalTables tables={report.supplementalTables} /> : null}
    </>}
    {format === 'Summary' && <div className="grid gap-4 lg:grid-cols-2">
      <section className={`${card} p-5`}><h2 className="font-display text-xl font-extrabold">Period Summary</h2><p className="mt-2 leading-6 text-muted">{rangeLabel(filters)}. {report.insights.map(v => v.text).join(' ')}</p></section>
      {showInsights && <Insights insights={report.insights} />}
    </div>}
    {format === 'Insights' && showInsights && <Insights insights={report.insights} />}
    {format === 'Table' && showTables && <DataTable report={report} />}
    {!showKpis && !showCharts && !showTables && !showInsights && <div className={`${card} p-5 text-center text-muted`}>No visualizations selected. Open Visibility and choose one or more options.</div>}
  </div>
}

const prompts = [
  'Show organic search performance for the last 30 days.',
  "Show Fortinet's top search queries from Google Search Console.",
  'Compare search clicks for the last two weeks.',
  'Generate a search performance report for the last six months.',
]
type ChatMessage = { prompt: string; title: string; category?: SampleCategory; filters?: Filters; compare?: boolean }
function AssistantDrawer({ open, onClose, client, page, filters, selectedSources, messages, onMessage, onRefresh }: { open: boolean; onClose: () => void; client: Client; page: ReportPage; filters: Filters; selectedSources: Source[]; messages: ChatMessage[]; onMessage: (value: ChatMessage) => void; onRefresh: (index: number, filters: Filters) => void }) {
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    if (!open) return
    function close(event: KeyboardEvent) { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [open, onClose])
  if (!open) return null
  return <div className="fixed inset-0 z-50 flex justify-end bg-[#102b2247]" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section role="dialog" aria-modal="true" aria-label="Ask and voice report assistant" className={`h-full overflow-y-auto border-l border-edge bg-[#f2f2e9] shadow-2xl transition-[width] ${expanded ? 'w-full' : 'w-full max-w-[1100px]'}`}>
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-white px-4 py-2.5">
        <div><h2 className="font-display text-[18px] font-extrabold">Ask / Voice Assistant</h2>
          <p className="text-[12px] text-muted">{client.name} · {page.title} · {rangeLabel(filters)} · {selectedSources.join(', ') || 'No source'}</p>
        </div>
        <div className="flex gap-1.5"><button type="button" onClick={() => setExpanded(value => !value)} className={compactControl}>{expanded ? 'Collapse preview' : 'Expand preview'}</button><button type="button" aria-label="Close assistant" onClick={onClose} className="grid size-9 place-items-center rounded-lg border border-edge text-muted hover:bg-[#f3f6f2] hover:text-ink"><X size={17} /></button></div>
      </header>
      <div className="p-3 sm:p-4"><LiveAssistant client={client.name} page={page.title} filters={filters} selectedSources={selectedSources} /></div>
    </section>
  </div>
}

function SampleBadge() {
  return <span className="inline-flex items-center gap-1 rounded-md border border-[#eaddb7] bg-[#fff7e3] px-2 py-1 text-[11px] font-semibold text-[#765416]" title="Illustrative values, not connected to live services"><Database size={12} aria-hidden="true" /> Sample data</span>
}

function UnifiedToolbar({ page, report, filters, onFilters, selectedSources, onSources, visibility, onVisibility, onAsk, fileName }: { page: ReportPage; report: Report | null; filters: Filters; onFilters: (value: Filters) => void; selectedSources: Source[]; onSources: (value: Source[]) => void; visibility: VisibilityOption[]; onVisibility: (value: VisibilityOption[]) => void; onAsk: () => void; fileName: string }) {
  const options = (page.sources ?? []).filter(source => source === 'GSC' || source === 'Semrush')
  return <>
    <div className="relative z-20 mt-2 flex max-w-full flex-wrap items-center gap-1.5 overflow-visible rounded-lg border border-edge bg-white p-1.5">
      <SourceSelector options={options} selected={selectedSources} onChange={onSources} multiple={false} />
      <VisibilitySelector selected={visibility} onChange={onVisibility} />
      {report ? <DownloadMenu report={report} fileName={fileName} filters={filters} /> : <button type="button" disabled className={`${compactControl} opacity-50`}><Download size={14} /> Download</button>}
      <DateRangeSelector value={filters} source={selectedSources[0]} onApply={onFilters} />
      <button type="button" onClick={onAsk} className={`${compactControl} ml-auto border-[#b9d9cf] bg-[#eef8f4] text-[#145848]`}><Sparkles size={14} /> Ask / Voice <Mic size={13} /></button>
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-edge px-1 py-1.5 text-[12px] text-muted">
      <span className="font-semibold text-ink">Source status</span>
      {selectedSources.length ? selectedSources.map(source => <span key={source} className="inline-flex items-center gap-1.5"><span className={`size-1.5 rounded-full ${source === 'GSC' ? 'bg-[#20a37e]' : 'bg-[#d39a2c]'}`} />{source === 'Semrush' && report ? report.disclaimer : source === 'GSC' ? 'GSC · Live API' : source === 'Semrush' ? 'Semrush · Snapshot source available' : `${source}: not connected`}</span>) : <span>No data source has been assigned.</span>}
    </div>
  </>
}

function ReportFooter({ client, note }: { client: Client; note: string }) {
  return <footer className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#dbe2d7] pt-3 text-muted">
    <span className="flex items-center gap-2"><CircleHelp size={16} aria-hidden="true" /> {note}</span>
    <span className="flex items-center gap-2"><Globe2 size={15} aria-hidden="true" /> LeadWalnut · {client.name}</span>
  </footer>
}

function StandardReportPage({ page, group, client, filters, onApply, selectedSources, onSources, visibility, onVisibility, onAsk }: { page: ReportPage; group: ReportGroup; client: Client; filters: Filters; onApply: (v: Filters) => void; selectedSources: Source[]; onSources: (value: Source[]) => void; visibility: VisibilityOption[]; onVisibility: (value: VisibilityOption[]) => void; onAsk: () => void }) {
  const llmDef = page.view === 'llm' ? llmReports[page.report] : undefined
  const [segment, setSegment] = useState(llmDef?.all ?? '')
  const activeSource = selectedSources[0] ?? page.defaultSource
  const headingRef = useRef<HTMLHeadingElement>(null)
  const id = useId()
  useEffect(() => { headingRef.current?.focus() }, [])
  const gsc = useLiveReport(filters, activeSource === 'GSC' && (page.view === 'gsc' || page.view === 'keywords' || page.view === 'traffic'), page.view === 'keywords' ? 'keywords' : page.view === 'traffic' ? 'traffic' : 'search')
  const semrush = useSemrushReport(filters, (page.view === 'keywords' || (page.view === 'traffic' && activeSource === 'Semrush')) && activeSource === 'Semrush', page.view === 'traffic' ? 'traffic' : 'keywords')
  const report = activeSource === 'Semrush' ? semrush.report : gsc.report
  const error = activeSource === 'Semrush' ? semrush.error : gsc.error
  const loading = activeSource === 'Semrush' ? semrush.loading : gsc.loading
  const loadedFilters = activeSource === 'Semrush' ? semrush.loadedFilters : gsc.loadedFilters
  const refresh = activeSource === 'Semrush' ? semrush.refresh : gsc.refresh
  const reportFilters = loadedFilters ?? filters
  const initialMetric = page.view === 'traffic' ? (page.channel === 'organic' ? 1 : 2) : null
  const unavailableMessage = page.view === 'llm' && activeSource === 'Semrush'
    ? 'AI Visibility data is unavailable from the verified Semrush snapshot. No ChatGPT mentions, AI citations or LLM referral traffic are being inferred.'
    : page.view === 'gsc' && activeSource === 'Bing'
    ? 'Bing search metrics will be available when that integration is connected. Select GSC to view the existing sample report structure.'
    : page.view === 'coming-soon'
      ? page.message ?? (activeSource ? `This report will be available when the ${activeSource} integration and reporting requirements are finalized.` : `The reporting requirements and data source for ${page.title} have not been finalized.`)
      : 'Data not available. This report requires an integration that is not connected.'

  return <>
    <section aria-labelledby={`${id}-title`}>
      <UnifiedToolbar page={page} report={report} filters={filters} onFilters={onApply} selectedSources={selectedSources} onSources={onSources} visibility={visibility} onVisibility={onVisibility} onAsk={onAsk} fileName={`${client.id}-${page.id}`} />
      {activeSource === 'Semrush' && (page.view === 'keywords' || page.view === 'traffic') && <SemrushLiveControls live={semrush.live} loading={semrush.loading} onRefresh={semrush.refreshLive} />}
      <div className="my-2.5 flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <nav aria-label="Breadcrumb" className="mb-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
            <span>{client.name}</span><span aria-hidden="true">/</span>
            <span aria-current={group.page ? 'page' : undefined}>{group.label}</span>
            {!group.page && <><span aria-hidden="true">/</span><span aria-current="page">{page.title}</span></>}
          </nav>
          <h1 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="font-display text-[22px] leading-tight font-extrabold tracking-[-.035em]">{page.title}</h1>
          {llmDef && <p className="mt-0.5 text-[13px] text-muted">{llmDef.description} Showing: {segment}.</p>}
        </div>
        {report && <span className="text-xs text-muted">{activeSource === 'Semrush' ? 'Imported Semrush snapshot' : 'Live Google Search Console'}</span>}
      </div>
      {loading && (report
        ? <p role="status" className="rounded-lg border border-[#dce8df] bg-[#f5faf6] px-3 py-2 text-[13px] text-muted">Updating {filters.grain.toLowerCase()} data… The previous result remains visible until the new period arrives.</p>
        : <p role="status" className="text-[13px] text-muted">Loading {activeSource ?? 'report'} data…</p>)}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {page.view === 'gsc' && <button className={compactControl} disabled={loading} onClick={refresh}>Refresh</button>}
      {report
        ? <ReportContents report={report} filters={reportFilters} onFilters={onApply} format="Graph" initialMetric={initialMetric}
          extraControl={llmDef ? <Select label={llmDef.filterLabel} value={segment} options={[llmDef.all, ...llmDef.segments]} onChange={setSegment} /> : undefined}
          fileName={`${client.id}-${page.id}`} visibility={visibility} sourceLabel={activeSource ?? 'Sample'} />
        : page.view === 'coming-soon'
          ? <ComingSoon icon={group.icon} message={unavailableMessage} />
          : loading
            ? <ReportSkeleton />
            : error
              ? <ReportState title="This report could not be loaded" message="The selected source returned an error. Try Refresh when the connection is available." tone="error" />
              : <ReportState title="No data for this selection" message={unavailableMessage} tone="neutral" />}
    </section>
    <ReportFooter client={client} note={report?.disclaimer ?? 'Prototype · no report data available'} />
  </>
}

function ComingSoon({ icon: Icon, message }: { icon: ReportGroup['icon']; message: string }) {
  return <div className={`${card} flex items-start gap-3 p-4 sm:p-5`}>
    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#e8f6f0] text-[#176655]"><Icon size={20} aria-hidden="true" /></span>
    <div><h2 className="font-display text-lg font-extrabold tracking-tight">Coming Soon</h2><p className="mt-1 leading-6 text-muted">{message}</p></div>
  </div>
}

function ReportState({ title, message, tone }: { title: string; message: string; tone: 'error' | 'neutral' }) {
  return <div className={`${card} p-4 sm:p-5 ${tone === 'error' ? 'border-red-200 bg-red-50' : ''}`} role={tone === 'error' ? 'alert' : undefined}>
    <h2 className="font-display text-lg font-extrabold tracking-tight">{title}</h2>
    <p className="mt-1 leading-6 text-muted">{message}</p>
  </div>
}

function SkeletonBlock({ className }: { className: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-lg bg-[#e8eee8] ${className}`} />
}

function ReportSkeleton() {
  return <div className="grid gap-3" aria-label="Loading report" role="status">
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map(index => <div key={index} className={`${card} p-3.5`}><SkeletonBlock className="h-3 w-24" /><SkeletonBlock className="mt-3 h-8 w-28" /><SkeletonBlock className="mt-3 h-3 w-20" /></div>)}
    </div>
    <div className={`${card} p-3.5`}><SkeletonBlock className="h-4 w-48" /><SkeletonBlock className="mt-2 h-3 w-72 max-w-full" /><SkeletonBlock className="mt-4 h-[220px] w-full" /></div>
    <div className={`${card} p-3.5`}><SkeletonBlock className="h-4 w-56" /><SkeletonBlock className="mt-4 h-40 w-full" /></div>
  </div>
}

function AssistantLoading() {
  return <div className="grid gap-3" role="status" aria-label="Loading assistant"><SkeletonBlock className="h-5 w-48" /><SkeletonBlock className="h-11 w-full" /><SkeletonBlock className="h-24 w-full" /></div>
}

function Workspace({ onExit }: { onExit: () => void }) {
  const [client, setClient] = useState<Client>(clients[0])
  const [pageId, setPageId] = useState('search-metrics')
  const [filters, setFilters] = useState<Filters>(() => ({ ...previousCompleteMonth(), grain: 'Monthly', semrushSnapshot: 'historical' }))
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [visibility, setVisibility] = useState<VisibilityOption[]>([...visibilityOptions])
  const [sourceSelections, setSourceSelections] = useState<Record<string, Source[]>>({})
  const { group, page } = reportPages.find(item => item.page.id === pageId) ?? reportPages[0]
  const selectedSources = sourceSelections[page.id] ?? (page.defaultSource ? [page.defaultSource] : [])
  return <div className="min-h-screen">
    <Header client={client} onClient={setClient} onExit={onExit} />
    <main className="mx-auto max-w-[1680px] px-4 pt-2.5 pb-6 sm:px-6 lg:px-8">
      <ReportNavigation group={group} pageId={page.id} onSelect={item => { setPageId(item.id); if (item.id === 'organic-traffic') setFilters(current => ({ ...current, ...previousCompleteMonth(), grain: 'Monthly', semrushSnapshot: 'historical' })) }} />
      <StandardReportPage key={page.id} page={page} group={group} client={client} filters={filters} onApply={setFilters}
        selectedSources={selectedSources} onSources={value => setSourceSelections(current => ({ ...current, [page.id]: value }))}
        visibility={visibility} onVisibility={setVisibility} onAsk={() => setAssistantOpen(true)} />
    </main>
    <AssistantDrawer open={assistantOpen} onClose={() => setAssistantOpen(false)} client={client} page={page} filters={filters} selectedSources={selectedSources}
      messages={messages} onMessage={value => setMessages(items => [...items, value])}
      onRefresh={(index, value) => setMessages(items => items.map((item, itemIndex) => itemIndex === index ? { ...item, filters: value } : item))} />
  </div>
}

export default function App({ initialAuthenticated = false }: { initialAuthenticated?: boolean }) {
  const [entered, setEntered] = useState(initialAuthenticated)
  async function logout() { await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined); setEntered(false) }
  return entered ? <Workspace onExit={() => void logout()} /> : <Login onEnter={() => setEntered(true)} />
}
