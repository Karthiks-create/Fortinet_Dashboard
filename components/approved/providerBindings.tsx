'use client'
import { useEffect, useRef, useState } from 'react'
import { ChartNoAxesCombined } from 'lucide-react'
import { fetchJsonCached, invalidateCachedJson, ReportRequestError } from '@/lib/client-response-cache'
import { formatRange } from '@/lib/reporting-periods'
import type { PayloadMetric, ReportPayload, ReportUnavailable, Value } from '@/lib/provider-report'
import { supportedOptions } from './sourceFilters'
import { daysIn, type Filters, type Grain, type Metric, type ProviderOptions, type Report, type ReportRow } from './reportData'
import type { ReportPage, Source } from './reportNavigation'

const numbers = (values: Value[]) => values.map(value => value ?? Number.NaN)
const toMetric = (metric: PayloadMetric): Metric => ({ ...metric, tint: '#eef5f1', icon: ChartNoAxesCombined })

/** A report prepared on the server, in the form every section and export of the dashboard uses. */
export function toReport(payload: ReportPayload): Report {
  const rows = (list: ReportPayload['tables'][number]['rows']): ReportRow[] => list.map(row => ({ name: row.name, url: row.url ?? '', note: row.note, values: numbers(row.values) }))
  return {
    kind: payload.kind, source: payload.source, subject: payload.subject, context: `${payload.asOf ? `${payload.asOf}${payload.provisional && payload.source === 'Ahrefs' ? ' (to date)' : ''}, ` : ''}${payload.context}`, asOf: payload.asOf, notices: payload.notices, hasGrains: payload.source === 'GA4', snapshots: payload.snapshots, shareUnit: payload.shareUnit, categories: payload.categories,
    metrics: payload.metrics.map(toMetric), totals: numbers(payload.totals), previous: payload.previous, previousLabel: payload.previousLabel, now: payload.now.map(point => ({ date: point.date, values: numbers(point.values) })), before: payload.before.map(point => ({ date: point.date, values: numbers(point.values) })),
    rows: [], tableTitle: '', supplementalTables: payload.tables.map(table => ({ title: table.title, tab: table.tab, nameLabel: table.nameLabel, noteLabel: table.noteLabel, showUrl: table.rows.some(row => row.url), note: table.note, metrics: table.metrics.map(toMetric), rows: rows(table.rows) })),
    bands: payload.bands, timelineBands: payload.timelineBands, bandNote: payload.bandNote, bandLabel: payload.bandLabel, bandUnit: payload.bandUnit, ...(payload.movement ? { keywordChanges: { categories: payload.movement.categories, positionDelta: 0, clicksDelta: 0, impressionsDelta: 0, limited: false, note: payload.movement.note } } : {}),
    insights: payload.insights, disclaimer: payload.disclaimer,
    status: { source: payload.source, origin: payload.origin, retrievedAt: payload.fetchedAt, oldestRetrievedAt: payload.oldestFetchedAt, reportingDate: payload.asOf ?? formatRange(payload.period) },
  }
}

/** Daily and weekly points of a long period would be unreadable, so months or quarters are used instead. */
export function ga4Grain(filters: Filters): Grain { const days = daysIn(filters); return (filters.grain === 'Daily' && days > 92) || (filters.grain === 'Weekly' && days > 400) ? 'Monthly' : filters.grain }

export function providerUrl(page: ReportPage, source: Source | undefined, filters: Filters): string | null {
  const allowed = supportedOptions(page, source); const options = Object.fromEntries(Object.entries(filters.options ?? {}).filter(([name]) => (allowed as readonly string[]).includes(name))) as ProviderOptions
  if (source === 'GA4' && page.ga4) {
    const params = new URLSearchParams({ report: page.ga4, start: filters.start, end: filters.end, grain: ga4Grain(filters), compare: options.compare ?? 'previous' })
    for (const [name, value] of Object.entries({ country: options.country, device: options.device, sourceMedium: options.sourceMedium, page: options.page?.trim(), channel: options.channel, event: options.event, excludeChat: options.excludeChat ? '1' : '', excludePortal: options.excludePortal ? '1' : '' })) if (value) params.set(name, value)
    return `/api/ga4/report?${params}`
  }
  if (source === 'Ahrefs' && page.ahrefs) return `/api/ahrefs/report?${new URLSearchParams({ report: page.ahrefs, start: filters.start, end: filters.end, device: options.device === 'mobile' ? 'mobile' : 'desktop', ...(options.category ? { category: options.category } : {}) })}`
  return null
}

/** What stopped a report: a permission somebody has to give, or a provider that did not answer. */
export type Problem = { kind: 'permission' | 'unavailable' | 'selection'; message: string }
export function toProblem(cause: unknown, fallback: string): Problem {
  const known = cause instanceof ReportRequestError ? cause : null
  return { kind: known && (known.status === 403 || known.kind === 'authorization' || known.kind === 'permission') ? 'permission' : known?.status === 400 ? 'selection' : 'unavailable', message: known?.message || fallback }
}

/** Loads a GA4 or Ahrefs report. The previous one of the same source stays until the new one has arrived. */
export function useProviderReport(page: ReportPage, source: Source | undefined, filters: Filters) {
  const url = providerUrl(page, source, filters)
  const [state, setState] = useState<{ url: string | null; report: Report | null; unavailable: string; problem: Problem | null; loading: boolean; loadedFilters: Filters | null }>({ url, report: null, unavailable: '', problem: null, loading: Boolean(url), loadedFilters: null })
  const [revision, setRevision] = useState(0); const renew = useRef<'stored' | 'fresh' | null>(null); const latest = useRef(filters); latest.current = filters
  useEffect(() => {
    if (!url) { setState({ url, report: null, unavailable: '', problem: null, loading: false, loadedFilters: null }); return }
    const controller = new AbortController(); const wanted = latest.current; const refresh = renew.current === 'fresh' ? '&refresh=1' : renew.current === 'stored' && url.startsWith('/api/ahrefs/') ? '&reload=1' : ''; renew.current = null
    setState(current => ({ ...current, url, loading: true, unavailable: '', problem: null }))
    fetchJsonCached<ReportPayload | ReportUnavailable>(`${url}${refresh}`, controller.signal, 'The report could not be loaded.').then(body => {
      if (controller.signal.aborted) return
      if ('unavailable' in body) setState({ url, report: null, unavailable: body.unavailable, problem: null, loading: false, loadedFilters: wanted })
      else setState({ url, report: toReport(body), unavailable: '', problem: null, loading: false, loadedFilters: body.source === 'GA4' ? { ...wanted, grain: ga4Grain(wanted) } : wanted })
    }).catch(cause => { if (!controller.signal.aborted) setState(current => ({ ...current, loading: false, problem: toProblem(cause, 'The report could not be loaded. Please try again in a moment.') })) })
    return () => controller.abort()
  }, [url, revision])
  // Until the effect has run, the state still belongs to the previous source or selection.
  const settled = state.url === url
  return { ...state, ...(settled ? {} : { loading: Boolean(url), unavailable: '', problem: null }), /** `fresh` asks the provider again, never at a cost; otherwise only what is stored is read again. */ refresh: (fresh = false) => { invalidateCachedJson('/api/ga4/report?'); invalidateCachedJson('/api/ahrefs/report?'); renew.current = fresh ? 'fresh' : 'stored'; setRevision(value => value + 1) } }
}
