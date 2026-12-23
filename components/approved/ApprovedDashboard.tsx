'use client';
import dynamic from 'next/dynamic';
import React, { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useLiveReport, useSemrushReport, type SemrushLiveStatus } from './liveBindings';
import { CollapsibleSection } from './CollapsibleSection';
import {
  ArrowRight, CalendarDays, ChartNoAxesCombined, Check, ChevronDown, Database, Download, Eye, EyeOff,
  CircleDollarSign, FileSpreadsheet, FileText, Globe2, Hash, ListOrdered, LockKeyhole, LogOut, Medal, Menu, MousePointerClick, PanelLeftClose, PanelLeftOpen, Percent, RefreshCw, Search, Sparkles, Target, TrendingUp, Trophy,
} from 'lucide-react'
import {
  daysIn, display, finalizedThrough, lastCalendarWeek, lastDays, llmReports, previousCompleteMonth, rangeLabel, toDate,
  type Filters, type Grain, type Insight, type Metric, type Report,
} from './reportData'
import { reportNavigation, reportPages, type ReportGroup, type ReportPage, type Source } from './reportNavigation'
import { describeChange } from '@/lib/format'
import { SECTION } from '@/lib/visibility'
import { createCsv, createWorkbook, saveFile, XLSX_TYPE } from '@/lib/xlsx'
import { PerformanceOverview } from './PerformanceOverview'
import { DetailedPerformance, datasetSheet, fileIntro, reportDatasets } from './DetailedPerformance'
import { Select } from './controls'
import { LeadWalnutLogo } from '../BrandLogo'
const AskAiPage = dynamic(() => import('./AskAiPage').then(module => module.AskAiPage), { ssr: false, loading: () => <AssistantLoading /> })

const clients = [{ id: 'fortinet', name: 'Fortinet', mark: 'fortinet' }] as const
type Client = typeof clients[number]
const card = 'min-w-0 rounded-xl border border-edge bg-white shadow-[0_1px_2px_#102b2208]'
const field = 'min-h-11 rounded-lg border border-[#dce4dc] bg-white px-3 text-sm font-medium text-ink hover:border-[#9eb9ad]'
const light = `${field} inline-flex items-center justify-center gap-2 whitespace-nowrap`
const dark = 'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-pine px-4 font-semibold text-white hover:bg-[#205648] disabled:bg-[#52685f]'
const compactControl = 'inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-[#d5ddd7] bg-white px-3 text-[13px] font-medium text-ink hover:border-[#9eb9ad]'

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

function ClientMark({ client }: { client: Client }) {
  return client.mark === 'fortinet' ? <svg width="22" height="18" viewBox="0 0 26 22" fill="#e52b25" aria-hidden="true"><path d="M0 5a5 5 0 0 1 5-5h2v6H0zm9-5h8v6H9zm10 0h2a5 5 0 0 1 5 5v1h-7zM0 8h7v6H0zm19 0h7v6h-7zM0 16h7v6H5a5 5 0 0 1-5-5zm9 0h8v6H9zm10 0h7v1a5 5 0 0 1-5 5h-2z"/></svg> : <Globe2 size={18} aria-hidden="true" />
}

function Login({ onEnter }: { onEnter: () => void }) {
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  return <main className="grid min-h-screen place-items-center px-4 py-8 sm:px-8">
    <div className={`${card} grid w-full max-w-[900px] overflow-hidden lg:grid-cols-[1fr_.97fr]`}>
      <section className="p-6 sm:p-10 lg:p-12">
        <LeadWalnutLogo />
        <p className="mt-6 font-semibold text-[#176655]">LeadWalnut Reporting Dashboard</p>
        <h1 className="mt-2 font-display text-[32px] leading-tight font-extrabold tracking-tight">Sign in</h1>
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
          <a href="/privacy" className="mt-1 inline-flex min-h-11 items-center font-semibold text-[#176655] underline underline-offset-2 hover:text-pine">Privacy Policy</a>
        </div>
      </section>
      {/* Public description of the application: must stay visible without signing in, on every screen size. */}
      <aside aria-labelledby="about-application" className="flex flex-col justify-center border-t border-[#dce8df] bg-[#edf4ed] p-6 sm:p-10 lg:border-t-0 lg:border-l">
        <span className="grid size-11 place-items-center rounded-xl bg-[#d7eee4] text-[#176655]"><ChartNoAxesCombined size={23} /></span>
        <h2 id="about-application" className="mt-4 max-w-64 font-display text-2xl lg:text-[29px] leading-tight font-extrabold tracking-tight">Search performance, in one workspace</h2>
        <p className="mt-3 leading-6 text-muted">LeadWalnut Reporting Dashboard helps marketing teams and their clients understand how a website performs in search. Authorized users can:</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 leading-6 text-muted marker:text-[#176655]">
          <li>review search trends, top queries and top pages;</li>
          <li>ask questions and get answers based on their data;</li>
          <li>download reports as CSV, Excel or PowerPoint files.</li>
        </ul>
        <p className="mt-3 leading-6 text-muted">It uses read-only access to Google Search Console. Read-only Google Analytics 4 reporting is planned. Client reports are available only after sign-in.</p>
        <div className="mt-6 hidden rounded-xl border border-[#dbe7df] bg-white p-4 shadow-panel lg:block" aria-hidden="true">
          <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 font-semibold"><Globe2 size={18} aria-hidden="true" className="text-[#176655]" /> Sample client</span><span className="rounded-full bg-[#e8f6f0] px-2.5 py-1 text-xs font-bold text-[#176655]">Sample data</span></div>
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

function Header({ client, onClient, onExit, onAsk, menuOpen, onMenu }: { client: Client; onClient: (v: Client) => void; onExit: () => void; onAsk: () => void; menuOpen: boolean; onMenu: () => void }) {
  const menu = useDropdown()
  return <header className="sticky top-0 z-30 border-b border-edge bg-white" data-print-hide>
    <div className="flex h-[60px] items-center justify-between gap-3 px-4 sm:px-6">
      <div className="flex min-w-0 items-center gap-3 sm:gap-4">
        <button type="button" onClick={onMenu} aria-expanded={menuOpen} aria-controls="report-navigation" aria-label={menuOpen ? 'Close report menu' : 'Open report menu'} className="-ml-2 grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-[#f2f6f3] hover:text-ink lg:hidden"><Menu size={19} /></button>
        <LeadWalnutLogo className="w-[118px] sm:w-[150px]" />
        <span className="hidden h-6 w-px bg-edge sm:block" aria-hidden="true" />
        <details ref={menu.menu} className="relative hidden sm:block">
          <summary aria-label={`Client: ${client.name}`} className="inline-flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md px-2 text-[14px] font-semibold hover:bg-[#f2f6f3] [&::-webkit-details-marker]:hidden"><ClientMark client={client} />{client.name}<ChevronDown size={14} className="text-muted" /></summary>
          <div data-dropdown-panel className={`absolute ${menu.panelPosition} left-0 z-50 grid w-52 gap-1 rounded-lg border border-edge bg-white p-1.5 shadow-lg`}>
            {clients.map(option => <button key={option.id} aria-pressed={option.id === client.id} onClick={() => { onClient(option); menu.close() }} className="flex min-h-10 items-center gap-2 rounded-md px-2.5 text-left font-medium text-ink hover:bg-[#f2f6f3]"><ClientMark client={option} />{option.name}{option.id === client.id && <Check size={15} aria-hidden="true" className="ml-auto text-[#176655]" />}</button>)}
          </div>
        </details>
      </div>
      <div className="flex shrink-0 items-center gap-1.5"><button type="button" onClick={onAsk} className="inline-flex min-h-10 items-center gap-2 rounded-md bg-[#176655] px-3.5 text-[14px] font-semibold text-white hover:bg-[#12513f]"><Sparkles size={16} aria-hidden="true" /> Ask AI</button><button type="button" aria-label="Log out" title="Log out" className="grid size-10 place-items-center rounded-md text-muted hover:bg-[#f2f6f3] hover:text-ink" onClick={onExit}><LogOut size={17} /></button></div>
    </div>
  </header>
}

function ReportSidebar({ group, pageId, onSelect, collapsed, onToggle, mobileOpen }: { group: ReportGroup; pageId: string; onSelect: (page: ReportPage) => void; collapsed: boolean; onToggle: () => void; mobileOpen: boolean }) {
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({ [group.id]: true }))
  useEffect(() => setOpenGroups(value => ({ ...value, [group.id]: true })), [group.id])
  // The narrow rail exists on large screens only; the mobile menu always shows names.
  const rail = collapsed && !mobileOpen
  return <aside id="report-navigation" data-print-hide className={`${mobileOpen ? 'block' : 'hidden'} fixed inset-x-0 top-[60px] bottom-0 z-20 shrink-0 overflow-y-auto border-edge bg-white p-3 lg:sticky lg:inset-x-auto lg:bottom-auto lg:block lg:h-[calc(100vh-60px)] lg:overflow-y-auto lg:border-r lg:border-b-0 ${rail ? 'lg:w-[64px]' : 'lg:w-[240px]'}`}>
    <div className={`mb-2 hidden min-h-9 items-center lg:flex ${rail ? 'justify-center' : 'justify-between pl-2.5'}`}>
      {!rail && <h2 className="text-[13px] font-semibold text-muted">Reports</h2>}
      <button type="button" onClick={onToggle} aria-expanded={!rail} aria-controls="report-list" aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'} title={rail ? 'Expand sidebar' : 'Collapse sidebar'} className="grid size-9 place-items-center rounded-md text-muted hover:bg-[#f2f6f3] hover:text-ink">{rail ? <PanelLeftOpen size={17} aria-hidden="true" /> : <PanelLeftClose size={17} aria-hidden="true" />}</button>
    </div>
    <nav id="report-list" className="grid gap-0.5" aria-label="Reports">
      {reportNavigation.map(item => {
        const Icon = item.icon
        const active = group.id === item.id
        const expanded = Boolean(openGroups[item.id])
        const target = item.page ?? item.pages[0]
        return <div key={item.id}>
          <button type="button" title={rail ? item.label : undefined} aria-label={item.label} aria-expanded={item.page ? undefined : expanded} aria-current={active && item.page ? 'page' : undefined} onClick={() => {
            if (rail) {
              onToggle();
              setOpenGroups(value => ({ ...value, [item.id]: true }));
              if (item.page) onSelect(target);
            } else if (item.page) onSelect(target);
            else setOpenGroups(value => ({ ...value, [item.id]: !expanded }));
          }}
            className={`flex min-h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13.5px] font-semibold hover:bg-[#f2f6f3] ${active ? 'text-[#145848]' : 'text-[#43574e]'} ${active && (rail || item.page) ? 'bg-[#eaf3ee]' : ''} ${rail ? 'justify-center' : ''}`}>
            <Icon size={17} aria-hidden="true" className="shrink-0" />{!rail && <><span className="min-w-0 flex-1 truncate">{item.label}</span>{!item.page && <ChevronDown size={14} aria-hidden="true" className={`text-muted transition-transform ${expanded ? 'rotate-180' : ''}`} />}</>}
          </button>
          {!rail && !item.page && expanded && <div className="mb-1.5 grid gap-0.5 pl-[27px]">{item.pages.map(page => <button key={page.id} type="button" aria-current={page.id === pageId ? 'page' : undefined} onClick={() => onSelect(page)} className="min-h-9 rounded-md px-2.5 text-left text-[13px] text-muted hover:bg-[#f2f6f3] hover:text-ink aria-[current=page]:bg-[#eaf3ee] aria-[current=page]:font-semibold aria-[current=page]:text-[#145848]">{page.title}</button>)}</div>}
        </div>
      })}
    </nav>
  </aside>
}

function SourceSelector({ options, selected, onChange, multiple = false }: { options: readonly Source[]; selected: Source[]; onChange: (value: Source[]) => void; multiple?: boolean }) {
  const menu = useDropdown()
  const label = selected.length === 1 ? (selected[0] === 'GSC' ? 'Search Console' : selected[0]) : `${selected.length} sources`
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
    <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><Database size={15} aria-hidden="true" className="text-muted" /><span className="sr-only">Data source</span><span>{options.length ? label : 'Not set'}</span><ChevronDown size={13} /></summary>
    <div data-dropdown-panel className={`absolute ${menu.panelPosition} left-0 z-50 grid min-w-44 gap-0.5 rounded-lg border border-edge bg-white p-1.5 shadow-lg`}>
      {options.length ? options.map(source => <button key={source} type="button" role="checkbox" aria-checked={selected.includes(source)} onClick={() => { toggle(source); if (!multiple) menu.close() }}
        className="flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-[13px] font-semibold hover:bg-[#f1f6f1]">
        <span className={`grid size-4 place-items-center rounded border ${selected.includes(source) ? 'border-[#176655] bg-[#176655] text-white' : 'border-[#b9c7bf]'}`}>{selected.includes(source) && <Check size={11} />}</span>
        {source === 'GSC' ? 'Search Console' : source}<span className="ml-auto text-[11px] font-medium text-muted">{source === 'GSC' ? 'Connected' : source === 'Semrush' ? 'Stored snapshot' : 'Not connected'}</span>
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
  return <section aria-label="Semrush live data controls">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-[13px] text-muted">Last retrieved: {lastRetrieved}{live?.lastRetrievedAt ? ' UTC' : ''}. Live requests are manual and never run on page load.</p>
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

function DownloadMenu({ report, fileName, filters, title }: { report: Report; fileName: string; filters: Filters; title: string }) {
  const menu = useDropdown()
  const [notice, setNotice] = useState('')
  /** The whole report: key metrics and every table. */
  function download(kind: 'csv' | 'xlsx') {
    menu.close()
    const intro = fileIntro(report, filters, title)
    const metrics = { name: SECTION.metrics, intro, rows: [['Metric', 'Selected period', report.previousLabel ?? 'Previous period'], ...report.metrics.map((metric, index) => [`${metric.label}${metric.unit === 'percent' ? ' (%)' : ''}`, report.totals[index], report.previous[index]])] }
    const tables = reportDatasets(report, filters)
    const name = `${fileName}-${filters.start}-to-${filters.end}`
    if (kind === 'xlsx') saveFile(createWorkbook([metrics, ...tables.map(table => datasetSheet(table))]), XLSX_TYPE, `${name}.xlsx`)
    else saveFile(createCsv([...intro.map(text => [text]), [], [SECTION.metrics], ...metrics.rows, ...tables.flatMap(table => [[], [table.title], ...datasetSheet(table).rows])]), 'text/csv;charset=utf-8', `${name}.csv`)
    setNotice(`${kind === 'xlsx' ? 'Excel' : 'CSV'} file downloaded.`)
  }
  return <div className="relative">
    <details ref={menu.menu}>
      <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><Download size={15} aria-hidden="true" className="text-muted" /> Download <ChevronDown size={13} className="text-muted" /></summary>
      <div data-dropdown-panel className={`absolute ${menu.panelPosition} right-0 z-50 grid w-60 rounded-lg border border-edge bg-white p-1.5 shadow-lg`}>
        {([['xlsx', 'Excel', 'One sheet per table', FileSpreadsheet], ['csv', 'CSV', 'All tables in one file', FileText]] as const).map(([kind, label, detail, Icon]) => <button key={kind} type="button" onClick={() => download(kind)} className="flex min-h-12 w-full items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-[#f2f6f3]"><Icon size={17} aria-hidden="true" className="text-[#176655]" /><span><span className="block text-[13.5px] font-medium">{label}</span><span className="block text-[12px] text-muted">{detail}</span></span></button>)}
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
  const todayKey = source === 'GSC' ? finalizedThrough() : new Date().toISOString().slice(0, 10)
  const presets = [
    { label: 'Last week', range: lastCalendarWeek() },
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
      setError(draft.start > draft.end ? 'The start date is after the end date.' : draft.end > todayKey ? `Data is available through ${rangeLabel({ start: todayKey, end: todayKey })}.` : 'Choose a period of 1 to 365 days.'); return
    }
    setError('')
    onApply(source === 'Semrush' ? { ...draft, grain: 'Monthly' } : draft)
    menu.close()
  }
  return <details ref={menu.menu} className="relative z-10">
    <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><CalendarDays size={15} aria-hidden="true" className="text-muted" /><span className="sr-only">Reporting period</span><span>{source === 'Semrush' && value.semrushSnapshot === 'current' ? 'Latest Snapshot' : rangeLabel(value)}</span><ChevronDown size={13} /></summary>
    <form data-dropdown-panel onSubmit={submit} noValidate className={`absolute ${menu.panelPosition} left-0 z-50 grid w-[min(21rem,calc(100vw-2rem))] sm:right-0 sm:left-auto gap-3 rounded-xl border border-edge bg-white p-3 shadow-lg`}>
      <div><p className="text-[13px] font-semibold">{source === 'Semrush' ? 'Snapshot selection' : 'Quick ranges'}</p>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          {source === 'Semrush' && <>
            <button type="button" onClick={() => applySelection({ ...draft, ...previousCompleteMonth(), semrushSnapshot: 'historical' })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">{toDate(previousCompleteMonth().start).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</button>
            <button type="button" onClick={() => applySelection({ ...draft, semrushSnapshot: 'current' })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">Latest Snapshot</button>
          </>}
          {source !== 'Semrush' && presets.map(preset => <button key={preset.label} type="button" onClick={() => applySelection({ ...draft, ...preset.range })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">{preset.label}</button>)}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {(['start', 'end'] as const).map(key => <label key={key} className="grid gap-1 text-sm font-semibold ">{key === 'start' ? 'Start date' : 'End date'}<input aria-label={`${key} date`} className={`${field} min-w-0 w-full`} type="date" max={todayKey} value={draft[key]} onChange={e => { setDraft({ ...draft, [key]: e.target.value }); setError('') }} /></label>)}
      </div>
      {error && <p role="alert" className="text-sm font-medium text-[#a12620]">{error}</p>}
      <div className="flex justify-end gap-2"><button type="button" className={light} onClick={() => { setDraft(value); menu.close() }}>Cancel</button><button type="submit" className={`${dark} min-h-10`}><RefreshCw size={15} /> Apply</button></div>
    </form>
  </details>
}

const unitOf = (metric: Metric) => metric.unit === 'rank' ? 'position' as const : metric.unit

/** Key figures side by side on one surface, each with its change in the metric's own terms (as in Ask AI). */
/** An icon for what the metric measures, chosen by its name so every report uses the same one. */
function metricIcon(label: string) {
  if (/cost/i.test(label)) return CircleDollarSign
  if (/click/i.test(label)) return MousePointerClick
  if (/impression|visib/i.test(label)) return Eye
  if (/ctr|share|rate/i.test(label)) return Percent
  if (/^position 1/i.test(label)) return Trophy
  if (/^top 3$/i.test(label)) return Medal
  if (/^top \d/i.test(label)) return ListOrdered
  if (/position/i.test(label)) return Target
  if (/traffic|session|user/i.test(label)) return TrendingUp
  if (/keyword/i.test(label)) return Search
  if (/rank/i.test(label)) return Hash
  return ChartNoAxesCombined
}

function KeyMetrics({ report }: { report: Report }) {
  return <dl data-visualization="key-metrics" className={`grid gap-3 sm:gap-4 ${report.metrics.length === 1 ? 'sm:grid-cols-2' : 'grid-cols-2'} lg:grid-cols-4`}>
    {report.metrics.map((metric, index) => {
      const previous = report.previous[index]
      const Icon = metricIcon(metric.label)
      const change = Number.isFinite(report.totals[index]) && previous !== null && previous !== undefined ? describeChange(unitOf(metric), !metric.lower, report.totals[index], previous) : null
      return <div key={metric.id} data-metric-card className="flex min-w-0 flex-col rounded-lg border border-[#e1e8e3] bg-white p-3 shadow-[0_1px_2px_#102b220a] sm:p-4">
        <dt title={metric.description} className="flex min-h-7 items-center justify-between gap-2 text-[13px] leading-[1.3] font-medium text-muted"><span className="min-w-0">{metric.label}</span><span aria-hidden="true" className="hidden size-7 shrink-0 place-items-center rounded-md bg-[#eef5f1] text-[#176655] min-[360px]:grid"><Icon size={15} /></span></dt>
        <dd title={display(report.totals[index], metric)} className="mt-2.5 font-display text-[26px] leading-none font-bold tracking-[-.02em] text-ink tabular-nums sm:text-[30px]">{display(report.totals[index], metric, true)}</dd>
        <dd className="mt-3 text-[12.5px] leading-5 text-muted">
          {change ? <><span title={change.title} className={`font-semibold ${change.good === null ? '' : change.good ? 'text-[#17714f]' : 'text-[#b3362f]'}`}>{change.text}</span><span className="block">from {display(previous, metric, true)}{report.metrics.length === 1 && report.previousLabel ? ` in ${report.previousLabel}` : ''}</span></> : 'No earlier period to compare'}
        </dd>
      </div>
    })}
  </dl>
}

function Insights({ insights }: { insights: Insight[] }) {
  return <ul data-visualization="insights" className="grid max-w-[820px] gap-4">{insights.map(insight => <li key={insight.title}><h3 className="text-[14px] font-semibold">{insight.title}</h3><p className="mt-0.5 text-[14px] leading-6 text-muted">{insight.text}</p></li>)}</ul>
}

/** Main subject of a report, for its section titles. */
const subjectOf = (report: Report) => report.kind === 'Keywords' ? 'Keyword' : report.kind === 'Traffic' ? 'Organic Traffic' : 'Search'

export function ReportContents({ report, filters, onFilters, fileName }: { report: Report; filters: Filters; onFilters: (v: Filters) => void; fileName: string }) {
  const subject = subjectOf(report)
  const compared = report.previousLabel && report.previous.some(value => value !== null) ? `compared with ${report.previousLabel}` : undefined
  return <div className="grid gap-4">
    <CollapsibleSection title={SECTION.metrics} meta={compared} defaultOpen><KeyMetrics report={report} /></CollapsibleSection>
    <CollapsibleSection title={`${subject} ${SECTION.overview}`} defaultOpen><PerformanceOverview report={report} filters={filters} onFilters={onFilters} /></CollapsibleSection>
    <CollapsibleSection title={SECTION.details} defaultOpen><DetailedPerformance report={report} filters={filters} fileName={fileName} /></CollapsibleSection>
    {report.insights.length > 0 && <CollapsibleSection title={SECTION.insights}><Insights insights={report.insights} /></CollapsibleSection>}
  </div>
}

function Toolbar({ page, report, filters, onFilters, selectedSources, onSources, fileName, loading, onRefresh }: { page: ReportPage; report: Report | null; filters: Filters; onFilters: (value: Filters) => void; selectedSources: Source[]; onSources: (value: Source[]) => void; fileName: string; loading: boolean; onRefresh: () => void }) {
  const options = (page.sources ?? []).filter(source => source === 'GSC' || source === 'Semrush')
  if (!options.length) return null
  return <div className="relative z-20 flex flex-wrap items-center gap-2" role="group" aria-label="Report options" data-print-hide>
    <DateRangeSelector value={filters} source={selectedSources[0]} onApply={onFilters} />
    {options.length > 1 && <SourceSelector options={options} selected={selectedSources} onChange={onSources} multiple={false} />}
    {report && <DownloadMenu report={report} title={page.title} fileName={fileName} filters={filters} />}
    {report && <button type="button" aria-label="Refresh data" title="Refresh data" className="grid size-9 place-items-center rounded-md border border-[#d5ddd7] bg-white text-muted hover:border-[#9eb9ad] hover:text-ink disabled:opacity-50" disabled={loading} onClick={onRefresh}><RefreshCw size={15} aria-hidden="true" className={loading ? 'animate-spin' : ''} /></button>}
  </div>
}

function StandardReportPage({ page, group, client, filters, onApply, selectedSources, onSources }: { page: ReportPage; group: ReportGroup; client: Client; filters: Filters; onApply: (v: Filters) => void; selectedSources: Source[]; onSources: (value: Source[]) => void }) {
  const llmDef = page.view === 'llm' ? llmReports[page.report] : undefined
  const [segment, setSegment] = useState(llmDef?.all ?? '')
  const activeSource = selectedSources[0] ?? page.defaultSource
  const id = useId()
  const gsc = useLiveReport(filters, activeSource === 'GSC' && (page.view === 'gsc' || page.view === 'keywords' || page.view === 'traffic'), page.view === 'keywords' ? 'keywords' : page.view === 'traffic' ? 'traffic' : 'search')
  const semrush = useSemrushReport(filters, (page.view === 'keywords' || (page.view === 'traffic' && activeSource === 'Semrush')) && activeSource === 'Semrush', page.view === 'traffic' ? 'traffic' : 'keywords')
  const report = activeSource === 'Semrush' ? semrush.report : gsc.report
  const error = activeSource === 'Semrush' ? semrush.error : gsc.error
  const loading = activeSource === 'Semrush' ? semrush.loading : gsc.loading
  const loadedFilters = activeSource === 'Semrush' ? semrush.loadedFilters : gsc.loadedFilters
  const refresh = activeSource === 'Semrush' ? semrush.refresh : gsc.refresh
  const reportFilters = loadedFilters ?? filters
  const unavailableMessage = page.view === 'llm' && activeSource === 'Semrush'
    ? 'AI Visibility data is unavailable from the verified Semrush snapshot. No ChatGPT mentions, AI citations or LLM referral traffic are being inferred.'
    : page.view === 'gsc' && activeSource === 'Bing'
    ? 'Bing search metrics will be available when that integration is connected. Select Search Console to view this report.'
    : page.view === 'coming-soon'
      ? page.message ?? (activeSource ? `This report will be available when the ${activeSource} integration and reporting requirements are finalized.` : `The reporting requirements and data source for ${page.title} have not been finalized.`)
      : 'Data not available. This report requires an integration that is not connected.'

  const semrushReport = activeSource === 'Semrush' && (page.view === 'keywords' || page.view === 'traffic')
  const context = report ? `${activeSource === 'Semrush' && reportFilters.semrushSnapshot === 'current' ? 'Latest snapshot' : rangeLabel(reportFilters)}, ${activeSource === 'Semrush' ? 'from stored Semrush estimates' : 'from Google Search Console'}` : null
  return <section aria-labelledby={`${id}-title`}>
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted"><span>{client.name}</span>{!group.page && <><span aria-hidden="true">/</span><span>{group.label}</span></>}</nav>
        <h1 id={`${id}-title`} className="mt-0.5 font-display text-[26px] leading-tight font-bold tracking-[-.02em] sm:text-[30px]">{page.title}</h1>
        {context && <p className="mt-1 text-[14px] text-muted">{context}</p>}
        {llmDef && <p className="mt-1 text-[14px] text-muted">{llmDef.description} Showing: {segment}.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {llmDef && <Select label={llmDef.filterLabel} value={segment} options={[llmDef.all, ...llmDef.segments]} onChange={setSegment} />}
        <Toolbar page={page} report={report} filters={filters} onFilters={onApply} selectedSources={selectedSources} onSources={onSources} fileName={`${client.id}-${page.id}`} loading={loading} onRefresh={refresh} />
      </div>
    </div>
    {loading && report && <p role="status" className="mb-3 flex items-center gap-2 text-[13px] text-muted"><RefreshCw size={13} aria-hidden="true" className="animate-spin" /> Updating. The previous result stays visible until the new data arrives.</p>}
    {error && report && <p role="alert" className="mb-3 rounded-md bg-[#fdf4e3] px-3 py-2.5 text-[13.5px] text-[#6b4a10]">The new selection could not be loaded, so the previous result is shown. Try refreshing in a moment.</p>}
    {report
      ? <ReportContents report={report} filters={reportFilters} onFilters={onApply} fileName={`${client.id}-${page.id}`} />
      : page.view === 'coming-soon'
        ? <ComingSoon icon={group.icon} message={unavailableMessage} />
        : loading
          ? <ReportSkeleton />
          : error
            ? <ReportState title={semrushReport ? 'No snapshot for this period' : 'This report could not be loaded'} message={semrushReport ? 'Choose another month or the latest snapshot, or switch the source to Search Console.' : 'The data source did not answer. Your selection is kept, so you can try again in a moment.'} onRetry={refresh} />
            : <ReportState title="No data for this selection" message={unavailableMessage} />}
    {semrushReport && <CollapsibleSection title="Semrush data refresh" className="mt-4"><SemrushLiveControls live={semrush.live} loading={semrush.loading} onRefresh={semrush.refreshLive} /></CollapsibleSection>}
    {report && <p className="mt-4 text-[12.5px] leading-5 text-muted">{report.disclaimer.split(' · ').map(part => part.replace(/^./, c => c.toUpperCase())).join('. ')}.</p>}
  </section>
}

function ComingSoon({ icon: Icon, message }: { icon: ReportGroup['icon']; message: string }) {
  return <div className={`${card} flex items-start gap-3 p-4 sm:p-5`}>
    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#e8f6f0] text-[#176655]"><Icon size={20} aria-hidden="true" /></span>
    <div><h2 className="font-display text-lg font-extrabold tracking-tight">Coming Soon</h2><p className="mt-1 leading-6 text-muted">{message}</p></div>
  </div>
}

function ReportState({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  return <div className={`${card} p-6`} role={onRetry ? 'alert' : undefined}>
    <h2 className="font-display text-lg font-bold">{title}</h2>
    <p className="mt-1 max-w-[640px] leading-6 text-muted">{message}</p>
    {onRetry && <button type="button" onClick={onRetry} className={`${compactControl} mt-4`}><RefreshCw size={14} aria-hidden="true" /> Try again</button>}
  </div>
}

function SkeletonBlock({ className }: { className: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-lg bg-[#e8eee8] ${className}`} />
}

function ReportSkeleton() {
  return <div className="grid gap-4" aria-label="Loading report" role="status">
    <div className={`${card} grid grid-cols-2 gap-3 p-4 sm:gap-4 sm:p-5 lg:grid-cols-4`}>{[0, 1, 2, 3].map(index => <div key={index} className="rounded-lg border border-[#e1e8e3] p-3 sm:p-4"><SkeletonBlock className="h-3 w-24" /><SkeletonBlock className="mt-3 h-8 w-28" /><SkeletonBlock className="mt-3 h-3 w-20" /></div>)}</div>
    <div className={`${card} p-5`}><SkeletonBlock className="h-4 w-56" /><SkeletonBlock className="mt-5 h-[280px] w-full" /></div>
  </div>
}

function AssistantLoading() {
  return <div className="grid gap-3" role="status" aria-label="Loading assistant"><SkeletonBlock className="h-5 w-48" /><SkeletonBlock className="h-11 w-full" /><SkeletonBlock className="h-24 w-full" /></div>
}

function Workspace({ onExit }: { onExit: () => void }) {
  const [client, setClient] = useState<Client>(clients[0])
  const [pageId, setPageId] = useState('search-metrics')
  const [filters, setFilters] = useState<Filters>(() => ({ ...previousCompleteMonth(), grain: 'Weekly', semrushSnapshot: 'historical' }))
  const [sourceSelections, setSourceSelections] = useState<Record<string, Source[]>>({})
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const { group, page } = reportPages.find(item => item.page.id === pageId) ?? reportPages[0]
  const selectedSources = sourceSelections[page.id] ?? (page.defaultSource ? [page.defaultSource] : [])
  const selectPage = (item: ReportPage) => { setMenuOpen(false); setPageId(item.id); if (item.id === 'organic-traffic') setFilters(current => ({ ...current, ...previousCompleteMonth(), grain: 'Weekly', semrushSnapshot: 'historical' })) }
  if (askOpen) return <AskAiPage onBack={() => setAskOpen(false)} />
  return <div className="min-h-screen bg-[#f5f7f5]">
    <Header client={client} onClient={setClient} onExit={onExit} onAsk={() => setAskOpen(true)} menuOpen={menuOpen} onMenu={() => setMenuOpen(value => !value)} />
    <div className="lg:flex lg:items-start">
      <ReportSidebar group={group} pageId={page.id} onSelect={selectPage} collapsed={sidebarCollapsed} onToggle={() => setSidebarCollapsed(value => !value)} mobileOpen={menuOpen} />
      <main className="min-w-0 flex-1 px-4 pt-5 pb-10 sm:px-6 lg:px-8 lg:pt-6"><div className="mx-auto max-w-[1280px]">
        <StandardReportPage key={page.id} page={page} group={group} client={client} filters={filters} onApply={setFilters}
          selectedSources={selectedSources} onSources={value => setSourceSelections(current => ({ ...current, [page.id]: value }))} />
      </div></main>
    </div>
  </div>
}

export default function App({ initialAuthenticated = false }: { initialAuthenticated?: boolean }) {
  const [entered, setEntered] = useState(initialAuthenticated)
  // The client is named in the tab only while someone is signed in.
  useEffect(() => { document.title = entered ? 'Fortinet SEO & Marketing Intelligence' : 'LeadWalnut Reporting Dashboard' }, [entered])
  async function logout() { await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined); setEntered(false) }
  return entered ? <Workspace onExit={() => void logout()} /> : <Login onEnter={() => setEntered(true)} />
}
