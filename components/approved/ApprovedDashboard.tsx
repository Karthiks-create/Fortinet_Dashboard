'use client';
import dynamic from 'next/dynamic';
import React, { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { useLiveReport, useSemrushReport } from './liveBindings';
import { SemrushRefresh } from './SemrushRefresh';
import { useProviderReport, type Problem } from './providerBindings';
import { AhrefsRefresh } from './AhrefsRefresh';
import { CollapsibleSection } from './CollapsibleSection';
import {
  ArrowRight, CalendarDays, ChartNoAxesCombined, Check, ChevronDown, Database, Download, Eye, EyeOff,
  CircleDollarSign, FileSpreadsheet, Info, Link2, MessageCircle, SlidersHorizontal, FileText, Globe2, Hash, ListOrdered, LockKeyhole, LogOut, Medal, Menu, MousePointerClick, PanelLeftClose, PanelLeftOpen, Percent, RefreshCw, Search, Sparkles, Target, TrendingUp, Trophy,
} from 'lucide-react'
import {
  comparisonName, daysIn, display, finalizedThrough, keyMetrics, lastCalendarWeek, lastDays, llmReports, previousCompleteMonth, rangeLabel, toDate,
  type Filters, type Grain, type Insight, type Metric, type ProviderOptions, type Report,
} from './reportData'
import { reportNavigation, reportPages, selectSource, sourceOptions, type ReportGroup, type ReportPage, type Source, type SourceOption } from './reportNavigation'
import { activeOptions, adaptFilters, shortenedNote, supportedOptions, withinSource } from './sourceFilters'
import { refreshChoices, type RefreshChoice } from './refreshChoices'
import { DataStatusControl, SOURCE_MEASURES, SOURCE_NAME, SyntheticBanner } from './DataStatusControl'
import { statusLines } from '@/lib/data-status'
import { clearCachedJson } from '@/lib/client-response-cache'
import { forgetRows } from '@/lib/dataset-rows'
import { describeChange } from '@/lib/format'
import type { ProviderAvailability } from '@/lib/provider-access'
import { SECTION } from '@/lib/visibility'
import { createCsv, createWorkbook, saveFile, XLSX_TYPE } from '@/lib/xlsx'
import { PerformanceOverview } from './PerformanceOverview'
import { DetailedPerformance, datasetSheet, fileIntro, filePeriod, reportDatasets } from './DetailedPerformance'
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

/** `checking`: it is not known yet whether someone is signed in. The page is readable meanwhile, for visitors without scripts too. */
function Login({ checking, onEnter }: { checking: boolean; onEnter: () => Promise<boolean> }) {
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  return <main data-checking={checking || undefined} className="grid min-h-screen place-items-center px-4 py-8 sm:px-8">
    <div className={`${card} grid w-full max-w-[900px] overflow-hidden lg:grid-cols-[1fr_.97fr]`}>
      <section className="p-6 sm:p-10 lg:p-12">
        <LeadWalnutLogo />
        <p className="mt-6 font-semibold text-[#176655]">LeadWalnut Reporting Dashboard</p>
        <h1 className="mt-2 font-display text-[32px] leading-tight font-extrabold tracking-tight">Sign in</h1>
        <p className="mt-2 leading-6 text-muted">Open your client reporting workspace.</p>
        <form className="mt-5 grid gap-3" onSubmit={async e => { e.preventDefault(); if (loading) return; setLoading(true); setError(''); const form = new FormData(e.currentTarget); try { const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: form.get('password') }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Unable to sign in.'); if (!await onEnter()) throw new Error('The dashboard could not be opened. Please try again in a moment.') } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to sign in.'); } finally { setLoading(false) } }}>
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
        <p className="mt-3 leading-6 text-muted">It uses read-only access to Google Search Console and Google Analytics 4. Client reports are available only after sign-in.</p>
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
  return <aside id="report-navigation" data-print-hide className={`${mobileOpen ? 'block' : 'hidden'} fixed inset-x-0 top-[60px] bottom-0 z-[25] shrink-0 overflow-y-auto border-edge bg-white p-3 lg:sticky lg:inset-x-auto lg:bottom-auto lg:block lg:h-[calc(100vh-60px)] lg:overflow-y-auto lg:border-r lg:border-b-0 ${rail ? 'lg:w-[64px]' : 'lg:w-[240px]'}`}>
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

const monthRange = (month: string) => ({ start: `${month}-01`, end: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) })
const SOURCE_STATE: Record<SourceOption['state'], string> = { ready: '', preview: 'Synthetic preview', permission: 'Permission required', off: 'Not connected', list: 'Approved list needed' }

/** The one place to choose the provider of a report. Everything below it, and every file, follows this choice. */
function SourceSelector({ options, selected, onChange }: { options: SourceOption[]; selected: Source; onChange: (value: Source) => void }) {
  const menu = useDropdown()
  return <details ref={menu.menu} className="relative">
    <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><Database size={15} aria-hidden="true" className="text-muted" /><span className="text-muted">Data source</span><span>{SOURCE_NAME[selected]}</span><ChevronDown size={13} /></summary>
    <div data-dropdown-panel role="radiogroup" aria-label="Data source" className={`absolute ${menu.panelPosition} left-0 z-50 grid w-[min(20rem,calc(100vw-2rem))] gap-0.5 rounded-lg border border-edge bg-white p-1.5 shadow-lg`}>
      {options.map(({ source, state }) => <button key={source} type="button" role="radio" aria-checked={source === selected} onClick={() => { if (source !== selected) onChange(source); menu.close() }} className="flex min-h-12 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left hover:bg-[#f1f6f1]">
        <Check size={15} aria-hidden="true" className={`shrink-0 text-[#176655] ${source === selected ? '' : 'invisible'}`} />
        <span className="min-w-0 flex-1"><span className="block text-[13.5px] font-semibold">{SOURCE_NAME[source]}</span><span className="block text-[12px] leading-4 text-muted">{SOURCE_MEASURES[source]}</span></span>
        {SOURCE_STATE[state] && <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium ${state === 'preview' ? 'bg-[#ece7f8] text-[#4a3485]' : 'bg-[#eef2ef] text-[#43574e]'}`}>{SOURCE_STATE[state]}</span>}
      </button>)}
    </div>
  </details>
}

function DownloadMenu({ report, fileName, filters, title }: { report: Report; fileName: string; filters: Filters; title: string }) {
  const menu = useDropdown()
  const [notice, setNotice] = useState('')
  /** The whole report: key metrics and every table. */
  function download(kind: 'csv' | 'xlsx') {
    menu.close()
    const intro = fileIntro(report, filters, title)
    const metrics = { name: SECTION.metrics, intro, rows: [['Metric', 'Selected period', report.previousLabel ?? 'Previous period'], ...keyMetrics(report).map(({ metric, index }) => [`${metric.label}${metric.unit === 'percent' ? ' (%)' : ''}`, report.totals[index], report.previous[index]])] }
    const tables = reportDatasets(report, filters)
    const name = `${fileName}-${filePeriod(report, filters)}`
    if (kind === 'xlsx') saveFile(createWorkbook([metrics, ...tables.map(table => datasetSheet(table, report.status?.origin === 'synthetic' ? statusLines(report.status).slice(0, 1) : []))]), XLSX_TYPE, `${name}.xlsx`)
    else saveFile(createCsv([...intro.map(text => [text]), [], [SECTION.metrics], ...metrics.rows, ...tables.flatMap(table => [[], [table.title], ...(table.note ? [[`Note: ${table.note}`]] : []), ...datasetSheet(table).rows])]), 'text/csv;charset=utf-8', `${name}.csv`)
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
  const provider = source === 'GA4' || source === 'Ahrefs'
  // GA4 days follow the time zone of the property.
  const todayKey = source === 'GSC' ? finalizedThrough() : source === 'GA4' ? new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }) : new Date().toISOString().slice(0, 10)
  const lastDay = source === 'GA4' ? lastDays(2, todayKey).start : todayKey
  const maxDays = provider ? 1096 : 365
  const presets = [
    { label: 'Last week', range: lastCalendarWeek() },
    { label: 'Previous month', range: previousCompleteMonth() },
    { label: 'Last 30 days', range: lastDays(30, lastDay) },
    { label: 'Last 90 days', range: lastDays(90, lastDay) },
  ]
  function applySelection(next: Filters) {
    setDraft(next)
    setError('')
    onApply(next)
    menu.close(false)
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    const count = daysIn(draft)
    if (!draft.start || !draft.end || draft.start > draft.end || !Number.isInteger(count) || count < 1 || count > maxDays || draft.end > todayKey) {
      setError(draft.start > draft.end ? 'The start date is after the end date.' : draft.end > todayKey ? `Data is available through ${rangeLabel({ start: todayKey, end: todayKey })}.` : `Choose a period of ${provider ? 'up to three years' : '1 to 365 days'}.`); return
    }
    setError('')
    onApply(source === 'Semrush' ? { ...draft, semrushSnapshot: 'historical' } : draft)
    menu.close()
  }
  return <details ref={menu.menu} className="relative z-10">
    <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><CalendarDays size={15} aria-hidden="true" className="text-muted" /><span className="sr-only">Reporting period</span><span>{source === 'Semrush' && value.semrushSnapshot === 'current' ? 'Latest data' : rangeLabel(value)}</span><ChevronDown size={13} /></summary>
    <form data-dropdown-panel onSubmit={submit} noValidate className={`absolute ${menu.panelPosition} left-0 z-50 grid w-[min(21rem,calc(100vw-2rem))] sm:right-0 sm:left-auto gap-3 rounded-xl border border-edge bg-white p-3 shadow-lg`}>
      <div><p className="text-[13px] font-semibold">Quick ranges</p>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          {source === 'Semrush' && <>
            <button type="button" onClick={() => applySelection({ ...draft, ...previousCompleteMonth(), semrushSnapshot: 'historical' })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">{toDate(previousCompleteMonth().start).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</button>
            <button type="button" onClick={() => applySelection({ ...draft, semrushSnapshot: 'current' })} className="min-h-10 rounded-lg border border-edge px-2 text-xs font-semibold text-muted hover:bg-[#f2f8f4]">Latest data</button>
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

const unitOf = (metric: Metric) => metric.unit === 'rank' ? 'position' as const : metric.unit === 'date' ? 'count' as const : metric.unit

/** Key figures side by side on one surface, each with its change in the metric's own terms (as in Ask AI). */
/** An icon for what the metric measures, chosen by its name so every report uses the same one. */
function metricIcon(label: string) {
  if (/cost/i.test(label)) return CircleDollarSign
  if (/chat/i.test(label)) return MessageCircle
  if (/download/i.test(label)) return Download
  if (/backlink|domains/i.test(label)) return Link2
  if (/visits/i.test(label)) return TrendingUp
  if (/page views/i.test(label)) return Eye
  if (/click/i.test(label)) return MousePointerClick
  if (/impression|visib/i.test(label)) return Eye
  if (/ctr|share|rate/i.test(label)) return Percent
  if (/^position 1/i.test(label)) return Trophy
  if (/^positions [12]–3$/i.test(label)) return Medal
  if (/^positions \d/i.test(label)) return ListOrdered
  if (/position/i.test(label)) return Target
  if (/traffic|session|user/i.test(label)) return TrendingUp
  if (/keyword/i.test(label)) return Search
  if (/rank/i.test(label)) return Hash
  return ChartNoAxesCombined
}

function KeyMetrics({ report, filters }: { report: Report; filters: Filters }) {
  const cards = keyMetrics(report); const name = comparisonName(report, filters)
  return <dl data-visualization="key-metrics" className={`grid gap-3 sm:gap-4 ${cards.length === 1 ? 'sm:grid-cols-2' : 'grid-cols-2'} ${cards.length === 5 ? 'lg:grid-cols-5' : cards.length === 6 ? 'lg:grid-cols-3 xl:grid-cols-6' : 'lg:grid-cols-4'}`}>
    {cards.map(({ metric, index }) => {
      const previous = report.previous[index]
      // A percentage from zero does not exist, but the reader should still see that the earlier value was zero.
      const fromZero = report.source && previous === 0 && Number.isFinite(report.totals[index])
      const Icon = metricIcon(metric.label)
      const change = Number.isFinite(report.totals[index]) && previous !== null && previous !== undefined ? describeChange(unitOf(metric), !metric.lower, report.totals[index], previous) : null
      return <div key={metric.id} data-metric-card className="flex min-w-0 flex-col rounded-lg border border-[#e1e8e3] bg-white p-3 shadow-[0_1px_2px_#102b220a] sm:p-4">
        <dt title={metric.description} className="flex min-h-7 items-center justify-between gap-2 text-[13px] leading-[1.3] font-medium text-muted"><span className="min-w-0">{metric.label}</span><span aria-hidden="true" className="hidden size-7 shrink-0 place-items-center rounded-md bg-[#eef5f1] text-[#176655] min-[360px]:grid"><Icon size={15} /></span></dt>
        <dd title={display(report.totals[index], metric)} className="mt-2.5 font-display text-[26px] leading-none font-bold tracking-[-.02em] text-ink tabular-nums sm:text-[30px]">{display(report.totals[index], metric, true)}</dd>
        <dd className="mt-3 text-[12.5px] leading-5 text-muted">
          {change ? <><span title={change.title} className={`font-semibold ${change.good === null || metric.neutral ? '' : change.good ? 'text-[#17714f]' : 'text-[#b3362f]'}`}>{change.text}{name && /[▲▼+-]/.test(change.text) ? ` ${name}` : ''}</span><span className="block">from {display(previous, metric, true)}{cards.length === 1 && report.previousLabel ? ` in ${report.previousLabel}` : ''}</span></> : fromZero ? `${report.totals[index] === 0 ? 'Unchanged from' : 'From'} 0` : report.source && report.previousLabel && report.previous.every(value => value === null) ? `since ${report.previousLabel}` : 'No earlier period to compare'}
        </dd>
      </div>
    })}
  </dl>
}

function Insights({ insights }: { insights: Insight[] }) {
  return <ul data-visualization="insights" className="grid max-w-[820px] gap-4">{insights.map(insight => <li key={insight.title}><h3 className="text-[14px] font-semibold">{insight.title}</h3><p className="mt-0.5 text-[14px] leading-6 text-muted">{insight.text}</p></li>)}</ul>
}

/** Main subject of a report, for its section titles. */
const subjectOf = (report: Report) => report.subject ?? (report.kind === 'Keywords' ? 'Keyword' : report.kind === 'Traffic' ? 'Organic Traffic' : 'Search')

export function ReportContents({ report, filters, onFilters, fileName }: { report: Report; filters: Filters; onFilters: (v: Filters) => void; fileName: string }) {
  const subject = subjectOf(report)
  const compared = report.previousLabel && report.previous.some(value => value !== null) ? `compared with ${report.previousLabel}` : undefined
  return <div className="grid gap-4">
    <CollapsibleSection title={SECTION.metrics} meta={compared} defaultOpen><KeyMetrics report={report} filters={filters} /></CollapsibleSection>
    <CollapsibleSection title={`${subject} ${SECTION.overview}`} defaultOpen><PerformanceOverview report={report} filters={filters} onFilters={onFilters} /></CollapsibleSection>
    <CollapsibleSection title={SECTION.details} defaultOpen><DetailedPerformance report={report} filters={filters} fileName={fileName} /></CollapsibleSection>
    {report.insights.length > 0 && <CollapsibleSection title={SECTION.insights}><Insights insights={report.insights} /></CollapsibleSection>}
  </div>
}

/** Comparison and filters of the GA4 and Ahrefs reports. Choices come from the tables of the report. */
function ReportFilters({ page, source, report, value, onApply }: { page: ReportPage; source: Source; report: Report | null; value: Filters; onApply: (value: Filters) => void }) {
  const menu = useDropdown()
  const applied = value.options ?? {}
  const [draft, setDraft] = useState<ProviderOptions>(applied)
  useEffect(() => setDraft(value.options ?? {}), [value.options])
  // A filtered report lists only what it was limited to, so the choices of earlier results are kept.
  const [known, setKnown] = useState<Record<string, string[]>>({})
  useEffect(() => {
    if (!report) return
    setKnown(current => { const next = { ...current }; for (const tab of ['Countries', 'Sources', 'Channels', 'Events']) { const names = report.supplementalTables?.find(table => table.tab === tab)?.rows.slice(0, 300).map(row => row.name) ?? []; if (names.length) next[tab] = [...new Set([...(current[tab] ?? []), ...names])] } return next })
  }, [report])
  const count = activeOptions(applied, page, source).length
  const set = (patch: ProviderOptions) => setDraft(current => ({ ...current, ...patch }))
  const choice = (label: string, key: 'country' | 'sourceMedium' | 'channel' | 'event', tab: string) => {
    const names = [...new Set([...(draft[key] ? [draft[key]!] : []), ...(known[tab] ?? [])])]
    return names.length > 0 && <label className="grid gap-1 text-[13px] font-semibold">{label}<select value={draft[key] ?? ''} onChange={event => set({ [key]: event.target.value || undefined })} className={`${field} min-h-10 w-full min-w-0 font-normal`}><option value="">All</option>{names.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
  }
  const tick = (label: string, key: 'excludeChat' | 'excludePortal') => <label className="flex min-h-8 items-center gap-2 text-[13px]"><input type="checkbox" checked={Boolean(draft[key])} onChange={event => set({ [key]: event.target.checked || undefined })} className="size-4 accent-[#176655]" />{label}</label>
  const devices = source === 'Ahrefs' ? [['', 'Desktop'], ['mobile', 'Mobile']] : [['', 'All'], ['desktop', 'Desktop'], ['mobile', 'Mobile'], ['tablet', 'Tablet']]
  return <details ref={menu.menu} className="relative z-10">
    <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><SlidersHorizontal size={15} aria-hidden="true" className="text-muted" /> Filters{count > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-[#176655] px-1.5 text-[11.5px] font-semibold text-white">{count}</span>}<ChevronDown size={13} /></summary>
    <form data-dropdown-panel onSubmit={event => { event.preventDefault(); onApply({ ...value, options: draft }); menu.close() }} className={`absolute ${menu.panelPosition} left-0 z-50 grid max-h-[70vh] w-[min(19rem,calc(100vw-2rem))] gap-3 overflow-y-auto rounded-xl border border-edge bg-white p-3 shadow-lg sm:right-0 sm:left-auto`}>
      {source === 'GA4' && <label className="grid gap-1 text-[13px] font-semibold">Compare with<select value={draft.compare ?? 'previous'} onChange={event => set({ compare: event.target.value === 'year' ? 'year' : undefined })} className={`${field} min-h-10 w-full font-normal`}><option value="previous">Previous period</option><option value="year">Same period last year</option></select></label>}
      {supportedOptions(page, source).includes('device') && <label className="grid gap-1 text-[13px] font-semibold">Device<select value={source === 'Ahrefs' && draft.device !== 'mobile' ? '' : draft.device ?? ''} onChange={event => set({ device: (event.target.value || undefined) as ProviderOptions['device'] })} className={`${field} min-h-10 w-full font-normal`}>{devices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
      {supportedOptions(page, source).includes('category') && <label className="grid gap-1 text-[13px] font-semibold">Category<select value={draft.category ?? ''} onChange={event => set({ category: event.target.value || undefined })} className={`${field} min-h-10 w-full font-normal`}><option value="">All</option>{report?.categories?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      {source === 'GA4' && <>
        {choice('Country', 'country', 'Countries')}
        {page.ga4 !== 'direct' && choice('Source / medium', 'sourceMedium', 'Sources')}
        {(page.ga4 === 'all' || page.ga4 === 'conversion') && choice('Channel', 'channel', 'Channels')}
        {page.ga4 === 'conversion' && choice('Event', 'event', 'Events')}
        <label className="grid gap-1 text-[13px] font-semibold">Page address contains<input value={draft.page ?? ''} maxLength={200} placeholder="/products" onChange={event => set({ page: event.target.value || undefined })} className={`${field} min-h-10 w-full min-w-0 font-normal`} /></label>
        <div>{tick('Leave out the chat window', 'excludeChat')}{tick('Leave out the partner portal', 'excludePortal')}</div>
      </>}
      <div className="flex justify-end gap-2"><button type="button" className={`${light} min-h-10`} onClick={() => { onApply({ ...value, options: undefined }); menu.close() }}>Reset</button><button type="submit" className={`${dark} min-h-10`}>Apply</button></div>
    </form>
  </details>
}

/** Reloading, asking the provider again and requesting paid data are separate choices; one that can cost units says so. */
function RefreshMenu({ choices, loading, onChoose }: { choices: RefreshChoice[]; loading: boolean; onChoose: (id: RefreshChoice['id']) => void }) {
  const menu = useDropdown()
  return <details ref={menu.menu} className="relative">
    <summary className={`${compactControl} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}><RefreshCw size={15} aria-hidden="true" className={`text-muted ${loading ? 'animate-spin' : ''}`} /> Refresh<ChevronDown size={13} /></summary>
    <div data-dropdown-panel role="group" aria-label="Refresh" className={`absolute ${menu.panelPosition} left-0 z-50 grid w-[min(21rem,calc(100vw-2rem))] gap-0.5 rounded-lg border border-edge bg-white p-1.5 shadow-lg sm:right-0 sm:left-auto`}>
      {choices.map(choice => <button key={choice.id} type="button" disabled={loading && choice.id !== 'paid'} onClick={() => { menu.close(choice.id !== 'paid'); onChoose(choice.id) }} className="flex items-start gap-3 rounded-md px-2.5 py-2 text-left hover:bg-[#f1f6f1] disabled:cursor-not-allowed disabled:hover:bg-transparent">
        <span className="min-w-0 flex-1"><span className="block text-[13.5px] font-semibold">{choice.title}</span><span className="mt-0.5 block text-[12.5px] leading-[1.4] text-muted">{choice.text}</span></span>
        {choice.cost && <span className="mt-px shrink-0 rounded-md bg-[#eef2ef] px-1.5 py-0.5 text-[11.5px] font-medium text-[#43574e]">{choice.cost}</span>}
      </button>)}
    </div>
  </details>
}

function Toolbar({ page, options, source, ready, report, reportFilters, filters, onFilters, onSource, fileName, loading, choices, onRefresh }: { page: ReportPage; options: SourceOption[]; source: Source; ready: boolean; report: Report | null; /** The selection the figures on the screen belong to; a new one may still be loading. */ reportFilters: Filters; filters: Filters; onFilters: (value: Filters) => void; onSource: (value: Source) => void; fileName: string; loading: boolean; choices: RefreshChoice[]; onRefresh: (id: RefreshChoice['id']) => void }) {
  return <div className="relative z-20 flex flex-wrap items-center gap-2" role="group" aria-label="Report options" data-print-hide>
    <SourceSelector options={options} selected={source} onChange={onSource} />
    {ready && <DateRangeSelector value={filters} source={source} onApply={onFilters} />}
    {ready && supportedOptions(page, source).length > 0 && <ReportFilters page={page} source={source} report={report} value={filters} onApply={onFilters} />}
    {report && <DownloadMenu report={report} title={page.title} fileName={fileName} filters={reportFilters} />}
    {ready && <RefreshMenu choices={choices} loading={loading} onChoose={onRefresh} />}
  </div>
}

const NO_DATA = 'No data available for the selected period'
const PROBLEM_TITLE: Record<Problem['kind'], string> = { permission: 'Permission required', unavailable: 'The report could not be loaded', selection: 'This selection cannot be shown' }

function StandardReportPage({ page, group, client, filters: requested, onApply, source: activeSource, onSource, options, ahrefsLive, removedFilters, onDismiss }: { page: ReportPage; group: ReportGroup; client: Client; filters: Filters; onApply: (v: Filters) => void; source: Source | undefined; onSource: (value: Source) => void; options: SourceOption[]; ahrefsLive?: boolean; removedFilters: string[]; onDismiss: () => void }) {
  const llmDef = page.view === 'llm' ? llmReports[page.report] : undefined
  const [segment, setSegment] = useState(llmDef?.all ?? '')
  const state = options.find(option => option.source === activeSource)?.state
  const ready = state === 'ready' || state === 'preview'
  const filters = useMemo(() => withinSource(requested, activeSource), [requested, activeSource])
  const id = useId()
  const providerSource = ready && (activeSource === 'GA4' || activeSource === 'Ahrefs') ? activeSource : undefined
  const provider = useProviderReport(page, providerSource, filters)
  const gsc = useLiveReport(filters, ready && activeSource === 'GSC', page.view === 'keywords' ? 'keywords' : page.view === 'traffic' ? 'traffic' : 'search', page.gsc)
  const semrush = useSemrushReport(filters, ready && activeSource === 'Semrush', page.view === 'traffic' ? 'traffic' : page.view === 'gsc' ? 'search' : 'keywords')
  const { problem, loading, loadedFilters, refresh, report: loaded } = providerSource ? provider : activeSource === 'Semrush' ? semrush : gsc
  const [paidRequest, setPaidRequest] = useState(0)
  const choices = activeSource ? refreshChoices(activeSource, page, { ahrefsLive, preview: state === 'preview' }) : []
  // While the source changes, the report of the other source must not appear under the new name.
  const report = ready && loaded?.status?.source === activeSource ? loaded : null
  const reportFilters = loadedFilters ?? filters
  const fileName = [client.id, page.id, activeSource?.toLowerCase(), ...(report?.status?.origin === 'synthetic' ? ['synthetic-preview'] : [])].filter(Boolean).join('-')
  const shortened = ready ? shortenedNote(requested, filters, activeSource) : ''
  const unavailableMessage = page.view === 'coming-soon'
    ? page.message ?? `The reporting requirements and data source for ${page.title} have not been finalized.`
    : 'This report is not available yet.'

  const context = report?.context ? `${report.asOf ? '' : `${rangeLabel(reportFilters)}, `}${report.context}` : report ? `${activeSource === 'Semrush' && reportFilters.semrushSnapshot === 'current' ? 'Latest data' : rangeLabel(reportFilters)}, ${activeSource === 'Semrush' ? 'estimated by Semrush' : 'from Google Search Console'}` : null
  return <section aria-labelledby={`${id}-title`}>
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted"><span>{client.name}</span>{!group.page && <><span aria-hidden="true">/</span><span>{group.label}</span></>}</nav>
        <h1 id={`${id}-title`} className="mt-0.5 font-display text-[26px] leading-tight font-bold tracking-[-.02em] sm:text-[30px]">{page.title}{state === 'preview' && <span className="ml-2.5 inline-block rounded-md bg-[#4a3485] px-2 py-1 align-middle font-sans text-[12.5px] leading-4 font-semibold tracking-normal text-white">Synthetic Preview</span>}</h1>
        {context && <p className="mt-1 text-[14px] text-muted">{context}</p>}
        {llmDef && <p className="mt-1 text-[14px] text-muted">{llmDef.description} Showing: {segment}.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {llmDef && <Select label={llmDef.filterLabel} value={segment} options={[llmDef.all, ...llmDef.segments]} onChange={setSegment} />}
        {activeSource && <Toolbar page={page} options={options} source={activeSource} ready={ready} report={report} reportFilters={reportFilters} filters={filters} onFilters={onApply} onSource={onSource} fileName={fileName} loading={loading} choices={choices} onRefresh={id => { if (id === 'paid') setPaidRequest(value => value + 1); else refresh(id === 'fresh') }} />}
      </div>
    </div>
    {loading && report && <p role="status" className="mb-3 flex items-center gap-2 text-[13px] text-muted"><RefreshCw size={13} aria-hidden="true" className="animate-spin" /> Updating. The previous result stays visible until the new data arrives.</p>}
    {removedFilters.length > 0 && <p role="status" className="mb-3 flex items-start justify-between gap-3 rounded-md border border-[#dfe6df] bg-white px-3 py-2 text-[13px] leading-5 text-[#3c5048]"><span>{activeSource && SOURCE_NAME[activeSource]} cannot apply every filter on this page. Removed: {removedFilters.join(', ')}. The reporting period is unchanged.</span><button type="button" onClick={onDismiss} className="shrink-0 font-semibold underline underline-offset-2 hover:text-ink">Dismiss</button></p>}
    {shortened && <p role="status" className="mb-3 text-[13px] leading-5 text-muted">{shortened}</p>}
    {problem && report && <p role="alert" data-report-problem className="mb-3 rounded-md border border-[#dfe6df] bg-white px-3 py-2 text-[13px] leading-5 text-[#3c5048]">{problem.kind === 'unavailable' ? 'The latest data could not be loaded.' : `${PROBLEM_TITLE[problem.kind]}. ${problem.message}`} The previous report is still shown.</p>}
    {report?.status?.origin === 'synthetic' && <SyntheticBanner />}
    {report?.status && <DataStatusControl key={`${page.id}-${activeSource}`} status={report.status} notices={report.notices ?? []} />}
    {report
      ? <ReportContents key={activeSource} report={report} filters={reportFilters} onFilters={onApply} fileName={fileName} />
      : state === 'permission'
        ? <ReportState title="Permission required" message="Ahrefs data can be shown here once its use has been confirmed. An administrator can then switch it on." />
      : state === 'list'
        ? <ReportState title="Approved keyword list needed" message={`Search Console can supply this report, but it needs the list of primary keywords that ${client.name} has approved. None has been added yet, and no keyword is treated as primary without it.`} />
      : state === 'off'
        ? <ReportState title="Google Analytics is not connected" message="This report will show measured visits once the Google Analytics connection is switched on for this dashboard." />
      : !activeSource
        ? <ComingSoon icon={group.icon} message={unavailableMessage} />
      : loading
        ? <ReportSkeleton />
      : problem
        ? <ReportState title={PROBLEM_TITLE[problem.kind]} message={problem.kind === 'unavailable' ? 'Your selection is kept. Please try again in a moment.' : `${problem.message} Your selection is kept.`} onRetry={() => refresh()} />
      : providerSource && provider.unavailable
        ? <ReportState title={NO_DATA} message={provider.unavailable} />
      : activeSource === 'GSC' && gsc.missing
        ? <ReportState title={NO_DATA} message="Search Console keeps about 16 months of data. Choose another period or switch the source." />
      : activeSource === 'Semrush' && semrush.missing
        ? <ReportState title={NO_DATA} message="Choose another month or the latest data, or switch the source." />
        : <ReportSkeleton />}
    {ready && activeSource === 'Semrush' && <CollapsibleSection title="Semrush data refresh" className="mt-4" openRequest={paidRequest}><SemrushRefresh live={semrush.live} onDone={(period, retrievedAt) => { semrush.updated(retrievedAt); onApply(period ? { ...requested, ...monthRange(period), semrushSnapshot: 'historical' } : { ...requested, semrushSnapshot: 'current' }) }} /></CollapsibleSection>}
    {providerSource === 'Ahrefs' && choices.some(choice => choice.id === 'paid') && <CollapsibleSection title="Ahrefs data refresh" className="mt-4" openRequest={paidRequest}><AhrefsRefresh onDone={() => refresh()} /></CollapsibleSection>}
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

function Workspace({ onExit, providers }: { onExit: () => void; providers: ProviderAvailability }) {
  const [client, setClient] = useState<Client>(clients[0])
  const [pageId, setPageId] = useState('search-metrics')
  const [filters, setFilters] = useState<Filters>(() => ({ ...previousCompleteMonth(), grain: 'Weekly', semrushSnapshot: 'historical' }))
  const [sources, setSources] = useState<Record<string, Source>>({})
  const [removedFilters, setRemovedFilters] = useState<string[]>([])
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const { group, page } = reportPages.find(item => item.page.id === pageId) ?? reportPages[0]
  const options = useMemo(() => sourceOptions(page, providers), [page, providers])
  const source = selectSource(page, providers, sources[page.id])
  /** Another source or page keeps the period and every filter it can apply; the others are removed and named. */
  function show(next: ReportPage, chosen?: Source) {
    const target = selectSource(next, providers, chosen ?? sources[next.id])
    if (chosen) setSources(current => ({ ...current, [next.id]: chosen }))
    const usable = sourceOptions(next, providers).some(option => option.source === target && (option.state === 'ready' || option.state === 'preview'))
    const adapted = target && usable ? adaptFilters(filters, next, target, next.id === page.id) : { filters, removed: [] }
    setFilters(adapted.filters); setRemovedFilters(adapted.removed)
  }
  const selectPage = (item: ReportPage) => { setMenuOpen(false); setPageId(item.id); show(item) }
  if (askOpen) return <AskAiPage onBack={() => setAskOpen(false)} sources={providers} />
  return <div className="min-h-screen bg-[#f5f7f5]">
    <Header client={client} onClient={setClient} onExit={onExit} onAsk={() => setAskOpen(true)} menuOpen={menuOpen} onMenu={() => setMenuOpen(value => !value)} />
    <div className="lg:flex lg:items-start">
      <ReportSidebar group={group} pageId={page.id} onSelect={selectPage} collapsed={sidebarCollapsed} onToggle={() => setSidebarCollapsed(value => !value)} mobileOpen={menuOpen} />
      <main className="min-w-0 flex-1 px-4 pt-5 pb-10 sm:px-6 lg:px-8 lg:pt-6"><div className="mx-auto max-w-[1280px]">
        <StandardReportPage key={page.id} options={options} ahrefsLive={providers.ahrefsLive} page={page} group={group} client={client} filters={filters} onApply={value => { setRemovedFilters([]); setFilters(value) }}
          source={source} onSource={value => show(page, value)} removedFilters={removedFilters} onDismiss={() => setRemovedFilters([])} />
      </div></main>
    </div>
  </div>
}

const NO_PROVIDERS: ProviderAvailability = { ga4: false, ahrefs: false }

type Session = { authenticated: boolean; providers?: ProviderAvailability }
/** The page itself is the same for everyone; who is signed in is asked afterwards. */
async function readSession(): Promise<Session> {
  for (let attempt = 0; ; attempt += 1) {
    try { const response = await fetch('/api/auth/session', { cache: 'no-store' }); if (response.ok) return await response.json() as Session } catch { /* asked again below */ }
    if (attempt === 2) return { authenticated: false }
    await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)))
  }
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const entered = session?.authenticated ?? false; const providers = session?.providers ?? NO_PROVIDERS
  useEffect(() => { let shown = true; void readSession().then(value => { if (shown) setSession(current => current ?? value) }); return () => { shown = false } }, [])
  // Remembered so that the sign-in form does not appear for a moment when a signed-in page is opened again (app/page.tsx).
  useEffect(() => { if (session) try { if (session.authenticated) localStorage.setItem('signed-in', '1'); else localStorage.removeItem('signed-in') } catch { /* storage is off */ } }, [session])
  // The client is named in the tab only while someone is signed in.
  useEffect(() => { document.title = entered ? 'Fortinet SEO & Marketing Intelligence' : 'LeadWalnut Reporting Dashboard' }, [entered])
  async function logout() { await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined); clearCachedJson(); forgetRows(); setSession({ authenticated: false }) }
  return entered ? <Workspace onExit={() => void logout()} providers={providers} /> : <Login checking={!session} onEnter={async () => { const value = await readSession(); setSession(value); return value.authenticated }} />
}
