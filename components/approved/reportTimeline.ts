import { mondayOf } from '@/lib/reporting-periods'
import { longDate, shortDate, summarize, toDate, weeklyBucketIndex, type Entry, type Filters, type Grain, type Report } from './reportData'

/** `days` of `span` days: a week or month cut by the reporting period is partial. */
export type TimelineBucket = { date: string; current: number[]; prior: number[]; days: number; span: number }

const dayMs = 86_400_000
const key = (date: Date) => date.toISOString().slice(0, 10)
const between = (start: string, end: string) => Math.round((toDate(end).getTime() - toDate(start).getTime()) / dayMs) + 1

/** Calendar limits of the interval a date falls in. Weeks run Monday to Sunday, as in Ask AI. */
function calendarInterval(date: string, grain: Grain) {
  const at = toDate(date); const year = at.getUTCFullYear(); const month = at.getUTCMonth()
  const range = (from: number, months: number) => ({ start: key(new Date(Date.UTC(year, from, 1))), end: key(new Date(Date.UTC(year, from + months, 0))) })
  if (grain === 'Weekly') { const start = mondayOf(date); return { start, end: key(new Date(toDate(start).getTime() + 6 * dayMs)) } }
  if (grain === 'Monthly') return range(month, 1)
  if (grain === 'Quarterly') return range(month - (month % 3), 3)
  if (grain === 'Yearly') return range(0, 12)
  return { start: date, end: date }
}

export function aggregateReport(report: Report, grain: Grain, range: Pick<Filters, 'start' | 'end'>): TimelineBucket[] {
  const groups: { id: string; current: Entry[]; prior: Entry[] }[] = []
  report.now.forEach((row, index) => {
    const id = row.date === 'latest' ? 'latest' : grain === 'Weekly' ? String(weeklyBucketIndex(range.start, row.date)) : calendarInterval(row.date, grain).start
    if (groups.at(-1)?.id !== id) groups.push({ id, current: [], prior: [] })
    groups.at(-1)!.current.push(row)
    if (report.before[index]) groups.at(-1)!.prior.push(report.before[index])
  })
  // A longer previous month (Oct 31 vs Nov 30 days) stays complete in month and longer groupings.
  if (grain !== 'Daily' && grain !== 'Weekly' && !report.source) groups.at(-1)?.prior.push(...report.before.slice(report.now.length))
  return groups.map(group => {
    const date = group.current[0].date
    const summary = { current: summarize(group.current, report.kind, report.metrics), prior: group.prior.length ? summarize(group.prior, report.kind, report.metrics) : [] }
    if (date === 'latest' || report.snapshots) return { date, ...summary, days: 1, span: 1 }
    const interval = calendarInterval(date, grain)
    const start = interval.start < range.start ? range.start : interval.start; const end = interval.end > range.end ? range.end : interval.end
    return { date, ...summary, days: Math.max(between(start, end), 1), span: between(interval.start, interval.end) }
  })
}

/**
 * A week or month cut short by the reporting period would read as a collapse on a chart, so charts show
 * complete intervals when at least two remain. Tables keep every interval, labelled as partial.
 */
export function chartBuckets(points: TimelineBucket[]) {
  const complete = points.filter(point => point.days >= point.span)
  return complete.length >= 2 && complete.length < points.length ? { points: complete, omitted: points.filter(point => point.days < point.span) } : { points, omitted: [] }
}

export function periodLabel(value: string, grain: Grain) {
  if (value === 'latest') return 'Latest'
  if (grain === 'Yearly') return value.slice(0, 4)
  if (grain === 'Quarterly') return `Q${Math.ceil(Number(value.slice(5, 7)) / 3)} ${value.slice(0, 4)}`
  if (grain === 'Monthly') return toDate(value).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
  return grain === 'Weekly' ? `Week of ${longDate(value)}` : longDate(value)
}

export function axisLabel(value: string, grain: Grain) {
  if (value === 'latest') return 'Latest'
  if (grain === 'Monthly') return toDate(value).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })
  return grain === 'Yearly' || grain === 'Quarterly' ? periodLabel(value, grain) : shortDate(value)
}
