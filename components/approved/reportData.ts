import type { DataStatus } from '@/lib/data-status'
import { formatRange, mondayOf, previousCompleteMonth as completeMonth, wholeMonths } from '@/lib/reporting-periods'
import { Eye, MousePointer2, Percent, Search, Target } from 'lucide-react'

export const grains = ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly'] as const
export type Grain = typeof grains[number]
export type SampleCategory = 'Keywords' | 'Traffic' | 'Search Metrics'
type Range = { start: string; end: string }
/** Filters of the GA4 and Ahrefs reports. */
export type ProviderOptions = { compare?: 'previous' | 'year'; country?: string; device?: 'desktop' | 'mobile' | 'tablet'; sourceMedium?: string; channel?: string; event?: string; page?: string; category?: string; excludeChat?: boolean; excludePortal?: boolean }
export type Filters = Range & { grain: Grain; semrushSnapshot?: 'historical' | 'current'; options?: ProviderOptions }
export type Metric = { id: string; label: string; color: string; tint: string; icon: typeof Eye; unit: 'count' | 'percent' | 'rank' | /** Milliseconds since 1970. */ 'date'; lower?: boolean; description?: string; /** No key figure: only in the chart and the table over time, or in the table alone. */ shownIn?: 'chart' | 'table'; /** Neither more nor less is better. */ neutral?: boolean }
export type Entry = { date: string; values: number[] }
export type ReportRow = { name: string; url: string; urls?: string[]; category?: 'Cyberglossary' | 'Articles'; note?: string; values: number[] }
export type Insight = { title: string; text: string }
export type Band = { name: string; value: number; color: string }
export type TimelineBand = { date: string; bands: Band[] }
export type KeywordChange = { name: string; value: number; color: string }
export type KeywordChangeSummary = { categories: KeywordChange[]; positionDelta: number; clicksDelta: number; impressionsDelta: number; limited: boolean; note?: string }
export type Report = {
  /** Provider and age of the figures; the same for every source. */
  status?: DataStatus;
  kind: SampleCategory | 'LLM Visibility'; metrics: Metric[]; now: Entry[]; before: Entry[];
  totals: number[]; previous: (number | null)[]; /** The comparison period, e.g. "October 2026". */ previousLabel?: string; rows: ReportRow[]; keywordRows?: ReportRow[]; insights: Insight[];
  supplementalTables?: Array<{ title: string; rows: ReportRow[]; metrics: Metric[]; /** What the table covers, when it does not hold every record. */ note?: string; tab?: string; nameLabel?: string; noteLabel?: string; showUrl?: boolean }>;
  disclaimer: string; tableTitle: string; tableNote?: string; tableMetrics?: Metric[]; bands?: Band[];
  timelineBands?: TimelineBand[];
  keywordChanges?: KeywordChangeSummary;
  rowLabel?: string; distributionTitle?: string; distributionDescription?: string; timelineTitle?: string;
  /** Set for reports prepared on the server (GA4, Ahrefs); see lib/provider-report.ts. */
  source?: 'GA4' | 'Ahrefs'; subject?: string; context?: string; asOf?: string; notices?: string[]; hasGrains?: boolean; snapshots?: boolean; shareUnit?: string; bandNote?: string; bandLabel?: string; bandUnit?: string; categories?: { id: string; name: string }[];
}
/** The metrics that have a card, with their place in the report. The others stay in the chart, the tables and Ask AI. */
export const keyMetrics = (report: Report) => report.metrics.map((metric, index) => ({ metric, index })).filter(({ metric }) => !metric.shownIn)
/** Whether the report can be shown by day, week, month and so on. Stored snapshots are monthly. */
export const hasGrains = (report: Report) => report.hasGrains ?? report.disclaimer.startsWith('Google Search Console')

const dayMs = 86_400_000
export const toDate = (value: string) => new Date(`${value}T00:00:00Z`)
const dateKey = (date: Date) => date.toISOString().slice(0, 10)
export const today = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const shift = (date: string, days: number) => dateKey(new Date(toDate(date).getTime() + days * dayMs))
export const daysIn = ({ start, end }: Range) => Math.round((toDate(end).getTime() - toDate(start).getTime()) / dayMs) + 1
/** Weeks run Monday to Sunday, so a period that starts midweek begins with a partial week. */
export const weeklyBucketIndex = (rangeStart: string, date: string) => Math.max(0, Math.round((toDate(mondayOf(date)).getTime() - toDate(mondayOf(rangeStart)).getTime()) / dayMs / 7))
/** Search Console figures are final about three days after the day ends. */
export const finalizedThrough = () => new Date(Date.now() - 3 * dayMs).toISOString().slice(0, 10)
export const lastDays = (days: number, end = today()): Range => ({ start: shift(end, 1 - days), end })
export const previousCompleteMonth = (): Range => completeMonth(finalizedThrough())
/** The last Monday-to-Sunday week, up to the latest day with final data (the same week Ask AI uses). */
export const lastCalendarWeek = (): Range => {
  const start = shift(mondayOf(new Date().toISOString().slice(0, 10)), -7); const end = shift(start, 6); const through = finalizedThrough()
  return { start, end: end > through ? through : end }
}
export const shortDate = (date: string) => toDate(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
/** WoW for a full Monday-to-Sunday week, MoM for a calendar month, YoY for the year before; other periods have no short name. */
export function comparisonName(report: Report, filters: Filters): 'WoW' | 'MoM' | 'YoY' | null {
  const month = (label?: string) => (/^[A-Z][a-z]+ \d{4}$/.test(label ?? '') ? Date.parse(`1 ${label} UTC`) : NaN)
  if (!hasGrains(report)) { const now = new Date(month(report.asOf ?? report.status?.reportingDate)); const before = new Date(month(report.previousLabel)); return (now.getUTCFullYear() - before.getUTCFullYear()) * 12 + now.getUTCMonth() - before.getUTCMonth() === 1 ? 'MoM' : null }
  if (report.source === 'GA4' && filters.options?.compare === 'year') return 'YoY'
  return daysIn(filters) === 7 && mondayOf(filters.start) === filters.start ? 'WoW' : wholeMonths(filters) === 1 ? 'MoM' : null
}
export const longDate = (date: string) => toDate(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
export const rangeLabel = (range: Range) => formatRange(range)
export const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
export const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
export const display = (value: number | null | undefined, metric: Metric | undefined, abbreviated = false) => !metric || value === null || value === undefined || !Number.isFinite(value) ? '—' : metric.unit === 'date' ? longDate(new Date(value).toISOString().slice(0, 10)) : metric.unit === 'count'
  ? (abbreviated && value >= 1000 && !(metric.lower && value < 100_000) ? compact.format(value) : number.format(value))
  : `${value.toFixed(2)}${metric.unit === 'percent' ? '%' : ''}`
const colors = ['#176655', '#2f6fb0', '#b9722a', '#7953bd', '#247950']
const metric = (id: string, label: string, index: number, unit: Metric['unit'] = 'count', lower = false): Metric => ({
  id, label, unit, lower, color: colors[index],
  tint: ['#fff0ef', '#e6f8f6', '#fff4dd', '#f2edfc', '#e7f6ed'][index],
  icon: [MousePointer2, Eye, Percent, Target, Search][index],
})
export const searchMetrics = [metric('clicks', 'Clicks', 0), metric('impressions', 'Impressions', 1), metric('ctr', 'CTR', 2, 'percent'), metric('average-position', 'Average Position', 3, 'rank', true)]
export function summarize(entries: Entry[], kind: Report['kind'], metrics: Metric[]) {
  if (kind === 'Keywords') return entries.at(-1)?.values ?? metrics.map(() => 0)
  return metrics.map((m, i) => {
    if (!entries.length) return 0
    if (kind === 'Search Metrics' && (i === 2 || i === 3)) {
      const impressions = entries.reduce((sum, row) => sum + row.values[1], 0)
      const numerator = entries.reduce((sum, row) => sum + (i === 2 ? row.values[0] : row.values[3] * row.values[1]), 0)
      return impressions ? numerator / impressions * (i === 2 ? 100 : 1) : 0
    }
    const sum = entries.reduce((s, e) => s + e.values[i], 0)
    return m.unit !== 'count' ? sum / entries.length : sum
  })
}


export type LlmTab = 'Google AIO' | 'Google AIO – Competitions' | 'Bing AI Citations' | 'LLM Traffic';
export const llmReports: Record<string, {all:string; description:string; filterLabel:string; segments:string[]}> = {};
