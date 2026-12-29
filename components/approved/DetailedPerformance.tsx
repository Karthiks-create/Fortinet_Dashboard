'use client'
import React, { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, FileSpreadsheet, FileText, Search } from 'lucide-react'
import { createCsv, createWorkbook, saveFile, XLSX_TYPE, type Sheet, type SheetCell } from '@/lib/xlsx'
import { statusLines } from '@/lib/data-status'
import { display, hasGrains, rangeLabel, type Filters, type Metric, type Report, type ReportRow } from './reportData'
import { aggregateReport, periodLabel } from './reportTimeline'
import { Select } from './controls'

type Row = ReportRow & { /** Sorting value for dates. */ order?: string }
/** One table of the report: `tab` is its short name, `title` the full one used in files. */
export type ReportDataset = { tab: string; title: string; nameLabel: string; metrics: Metric[]; rows: Row[]; byDate?: boolean; showUrl?: boolean; showCategory?: boolean; /** Heading for the row notes in files. */ noteLabel?: string; /** What the table covers, when it does not hold every record. */ note?: string }

const TAB: [RegExp, string, string][] = [
  [/gaining clicks/i, 'Pages gaining', 'Page'], [/losing clicks/i, 'Pages losing', 'Page'], [/by device/i, 'Devices', 'Device'], [/by country/i, 'Countries', 'Country'],
  [/subdomain/i, 'Subdomains', 'Subdomain'], [/competitor/i, 'Competitors', 'Domain'], [/page/i, 'Pages', 'Page'], [/keyword|query|queries/i, 'Keywords', 'Keyword'], [/semrush estimates/i, 'Months', 'Month'],
]
const named = (title: string) => { const match = TAB.find(([pattern]) => pattern.test(title)); return { tab: match?.[1] ?? title, nameLabel: match?.[2] ?? 'Name' } }

/** Every table the report has, the main subject first. Tables that repeat another one are left out. */
export function reportDatasets(report: Report, applied: Filters): ReportDataset[] {
  const filters: Filters = hasGrains(report) ? applied : { ...applied, grain: 'Monthly' }
  const datasets: ReportDataset[] = []
  const add = (dataset: ReportDataset) => { if (dataset.rows.length && !datasets.some(item => item.tab === dataset.tab)) datasets.push(dataset) }
  const metrics = report.metrics.map((metric, index) => ({ metric, index })).filter(({ index }) => report.now.some(entry => Number.isFinite(entry.values[index])))
  add({ tab: 'Performance', title: 'Performance over time', nameLabel: 'Period', byDate: true, metrics: metrics.map(item => item.metric), rows: aggregateReport(report, filters.grain, filters).map(bucket => ({ name: periodLabel(bucket.date, filters.grain), order: bucket.date, url: '', note: bucket.days < bucket.span ? `${bucket.days} of ${bucket.span} days` : undefined, values: metrics.map(item => bucket.current[item.index]) })) })
  if (report.tableMetrics?.length) {
    const main = report.kind === 'Keywords' && report.keywordRows ? { tab: 'Keywords', nameLabel: 'Keyword' } : named(report.tableTitle)
    add({ ...main, title: report.tableTitle, metrics: report.tableMetrics, rows: report.rows, note: report.tableNote, showUrl: main.tab === 'Keywords', showCategory: report.rows.some(row => row.category) })
  }
  for (const table of report.supplementalTables ?? []) add({ ...named(table.title), ...(table.tab ? { tab: table.tab, nameLabel: table.nameLabel ?? 'Name', noteLabel: table.noteLabel, showUrl: table.showUrl } : {}), title: table.title, metrics: table.metrics, rows: table.rows, note: table.note })
  return datasets
}

/** The rows as they are saved: exact values, with the page addresses in their own column. */
export function datasetSheet(dataset: ReportDataset, intro: string[] = []): Sheet {
  const withUrl = dataset.showUrl && dataset.rows.some(row => row.url)
  const noteLabel = dataset.byDate ? undefined : dataset.noteLabel
  const header = [dataset.nameLabel, ...(dataset.byDate ? ['Coverage'] : []), ...(noteLabel ? [noteLabel] : []), ...(dataset.showCategory ? ['Content type'] : []), ...dataset.metrics.map(metric => metric.unit === 'percent' && !/%/.test(metric.label) ? `${metric.label} (%)` : metric.label), ...(withUrl ? ['Page'] : [])]
  const rows: SheetCell[][] = dataset.rows.map(row => [row.name, ...(dataset.byDate ? [row.note ?? 'Complete'] : []), ...(noteLabel ? [row.note ?? ''] : []), ...(dataset.showCategory ? [row.category ?? 'Other'] : []), ...row.values.map((value, index) => dataset.metrics[index]?.unit === 'date' && Number.isFinite(value) ? new Date(value).toISOString().slice(0, 10) : value), ...(withUrl ? [(row.urls?.length ? row.urls : [row.url]).join('\n')] : [])])
  return { name: dataset.tab, intro: [...intro, ...(dataset.note ? [`Note: ${dataset.note}`] : [])], rows: [header, ...rows] }
}

export function fileIntro(report: Report, filters: Filters, title: string) {
  return [title, ...(report.status ? statusLines(report.status) : []), `Reporting period: ${report.now[0]?.date === 'latest' ? 'latest available data' : rangeLabel(filters)}`, ...(report.asOf ? [`Figures for: ${report.asOf}`] : []), report.disclaimer, ...(report.notices ?? []).map(text => `Note: ${text}`)]
}

/** The period in a file name. The latest data is not of the selected month. */
export const filePeriod = (report: Report, filters: Filters) => report.now[0]?.date === 'latest' ? ['latest', report.status?.retrievedAt?.slice(0, 10)].filter(Boolean).join('-') : `${filters.start}-to-${filters.end}`

const PAGE_SIZES = ['10', '25', '50', '100'] as const
const action = 'inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-muted hover:bg-[#f2f6f3] hover:text-ink'

export function DetailedPerformance({ report, filters, fileName }: { report: Report; filters: Filters; fileName: string }) {
  const datasets = useMemo(() => reportDatasets(report, filters), [report, filters])
  const [tab, setTab] = useState<string | null>(null)
  const active = datasets.find(dataset => dataset.tab === tab) ?? datasets.find(dataset => !dataset.byDate) ?? datasets[0]
  if (!active) return <p className="py-6 text-muted">There are no rows for this period.</p>
  const save = (kind: 'csv' | 'xlsx') => {
    const name = `${fileName}-${active.tab.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${filePeriod(report, filters)}`
    const sheet = datasetSheet(active, fileIntro(report, filters, active.title))
    if (kind === 'csv') saveFile(createCsv([...sheet.intro!.map(text => [text]), [], ...sheet.rows]), 'text/csv;charset=utf-8', `${name}.csv`)
    else saveFile(createWorkbook([sheet]), XLSX_TYPE, `${name}.xlsx`)
  }
  function move(event: React.KeyboardEvent) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = (datasets.indexOf(active) + step + datasets.length) % datasets.length
    setTab(datasets[next].tab); event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
  }
  return <div data-detailed-performance>
    <div className="flex flex-wrap items-end justify-between gap-x-4 border-b border-edge">
      <div role="tablist" aria-label="Table" onKeyDown={move} className="-mb-px flex max-w-full gap-1 overflow-x-auto">
        {datasets.map(dataset => <button key={dataset.tab} type="button" role="tab" aria-selected={dataset === active} onClick={() => setTab(dataset.tab)} className="min-h-10 shrink-0 border-b-2 border-transparent px-2.5 text-[13.5px] font-medium whitespace-nowrap text-muted hover:text-ink aria-selected:border-[#176655] aria-selected:font-semibold aria-selected:text-ink">{dataset.tab}</button>)}
      </div>
      <div className="flex py-0.5"><button type="button" className={action} onClick={() => save('xlsx')}><FileSpreadsheet size={15} aria-hidden="true" /> Excel</button><button type="button" className={action} onClick={() => save('csv')}><FileText size={15} aria-hidden="true" /> CSV</button></div>
    </div>
    <ReportTable key={active.tab} dataset={active} />
  </div>
}

function ReportTable({ dataset }: { dataset: ReportDataset }) {
  // Rows arrive in a meaningful order (by date, or most relevant first); that order stays until a column is chosen.
  const [sort, setSort] = useState<{ key: number; desc: boolean } | null>(null)
  const [query, setQuery] = useState('')
  const [size, setSize] = useState<typeof PAGE_SIZES[number]>('10')
  const [page, setPage] = useState(0)
  const { metrics, byDate } = dataset
  const rows = useMemo(() => {
    const text = query.trim().toLowerCase()
    const found = text ? dataset.rows.filter(row => `${row.name} ${row.url}`.toLowerCase().includes(text)) : [...dataset.rows]
    if (!sort) return found
    return found.sort((a, b) => {
      if (sort.key === -1) { const result = (a.order ?? a.name).localeCompare(b.order ?? b.name); return sort.desc ? -result : result }
      const x = a.values[sort.key]; const y = b.values[sort.key]
      // Missing values stay last in either direction.
      if (!Number.isFinite(x) || !Number.isFinite(y)) return Number(Number.isFinite(y)) - Number(Number.isFinite(x))
      return sort.desc ? y - x : x - y
    })
  }, [dataset.rows, query, sort])
  const perPage = Number(size); const pages = Math.max(1, Math.ceil(rows.length / perPage)); const current = Math.min(page, pages - 1)
  const visible = rows.slice(current * perPage, (current + 1) * perPage)
  const searchable = dataset.rows.length > 10 && !byDate
  function sortBy(key: number) {
    setPage(0)
    setSort(value => value?.key === key ? { key, desc: !value.desc } : { key, desc: key === -1 ? false : !metrics[key].lower })
  }
  const head = (label: string, key: number, title?: string) => {
    const on = sort?.key === key; const Icon = sort?.desc ? ArrowDown : ArrowUp
    return <th key={label} scope="col" title={title} aria-sort={on ? sort!.desc ? 'descending' : 'ascending' : 'none'} className={key === -1 ? 'text-left' : 'text-right'}><button type="button" onClick={() => sortBy(key)} className={`inline-flex min-h-10 items-center gap-1 px-2.5 text-[12.5px] whitespace-nowrap hover:text-ink ${on ? 'font-semibold text-ink' : 'font-medium text-muted'}`}>{label}{on && <Icon size={13} aria-hidden="true" />}</button></th>
  }
  return <div data-visualization="table">
    {searchable && <label className="relative mt-3 block w-full max-w-[280px]"><Search size={15} aria-hidden="true" className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" /><input type="search" aria-label={`Search ${dataset.tab.toLowerCase()}`} placeholder={`Search ${dataset.tab.toLowerCase()}`} value={query} onChange={event => { setQuery(event.target.value); setPage(0) }} className="min-h-9 w-full rounded-md border border-[#d5ddd7] bg-white pr-2 pl-8 text-[13px] hover:border-[#9eb9ad]" /></label>}
    <div className="mt-1 overflow-x-auto" role="region" aria-label={dataset.title} tabIndex={0}>
      <table className="w-full border-collapse text-[13.5px]" style={{ minWidth: 190 + metrics.length * 88 }}>
        <thead className="border-b border-edge"><tr>{head(dataset.nameLabel, -1)}{dataset.showCategory && <th scope="col" className="px-2.5 text-left text-[12.5px] font-medium text-muted">Content type</th>}{metrics.map((metric, index) => head(metric.label.replace('Average', 'Avg'), index, metric.description))}</tr></thead>
        <tbody>{visible.map((row, rowIndex) => <tr key={`${row.name}-${rowIndex}`} className="border-b border-[#edf1ee] last:border-0 hover:bg-[#f8faf8]">
          <th scope="row" className="max-w-[190px] px-2.5 py-2 text-left font-medium sm:max-w-[440px]"><span className="block truncate" title={row.name}>{row.name.replace(/^https?:\/\/(?:www\.)?/, '')}{row.note && !(dataset.noteLabel && dataset.showUrl) && <span className="ml-2 font-normal text-muted">{row.note}</span>}</span>{dataset.showUrl && (row.url || (dataset.noteLabel && row.note)) && <span className="block truncate text-[12px] font-normal text-muted" title={(row.urls?.length ? row.urls : [row.url]).join('\n')}>{dataset.noteLabel && row.note && <span className="font-medium text-[#3c5048]">{row.note}{row.url && ', '}</span>}{row.url.replace(/^https?:\/\/(?:www\.)?/, '')}{(row.urls?.length ?? 0) > 1 ? ` and ${row.urls!.length - 1} more` : ''}</span>}</th>
          {dataset.showCategory && <td className="px-2.5 py-2 text-muted">{row.category ?? 'Other'}</td>}
          {metrics.map((metric, index) => <td key={metric.id} className={`px-2.5 py-2 text-right whitespace-nowrap tabular-nums ${sort?.key === index ? 'font-medium text-ink' : 'text-[#3c5048]'}`}>{display(row.values[index], metric)}</td>)}
        </tr>)}
        {!rows.length && <tr><td colSpan={metrics.length + 2} className="px-3 py-8 text-center text-muted">Nothing matches “{query}”. Try a shorter word.</td></tr>}</tbody>
      </table>
    </div>
    {dataset.note && <p data-table-note className="py-2 text-[12.5px] leading-5 text-muted">{dataset.note}</p>}
    {dataset.rows.length > 10 && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge pt-2.5 text-[13px] text-muted">
      <span>{rows.length ? `${(current * perPage + 1).toLocaleString('en-US')}–${Math.min((current + 1) * perPage, rows.length).toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')}` : '0 rows'}</span>
      <div className="flex items-center gap-2">
        <Select label="Rows per page" value={size} options={PAGE_SIZES} format={option => `${option} rows`} onChange={value => { setSize(value); setPage(0) }} />
        <button type="button" aria-label="Previous page" disabled={current === 0} onClick={() => setPage(current - 1)} className="grid size-9 place-items-center rounded-md border border-[#d5ddd7] text-ink hover:border-[#9eb9ad] disabled:opacity-40"><ChevronLeft size={16} /></button>
        <button type="button" aria-label="Next page" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)} className="grid size-9 place-items-center rounded-md border border-[#d5ddd7] text-ink hover:border-[#9eb9ad] disabled:opacity-40"><ChevronRight size={16} /></button>
      </div>
    </div>}
  </div>
}
