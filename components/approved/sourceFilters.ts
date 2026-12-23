import { rangeLabel, daysIn, finalizedThrough, lastDays, type Filters, type ProviderOptions } from './reportData'
import type { ReportPage, Source } from './reportNavigation'

type Option = keyof ProviderOptions
const NAME: Record<Option, string> = { compare: 'Comparison with last year', country: 'Country', device: 'Device', sourceMedium: 'Source / medium', channel: 'Channel', event: 'Event', page: 'Page address', category: 'Category', excludeChat: 'Leave out the chat window', excludePortal: 'Leave out the partner portal' }

/** The filters a source can apply on this page. Anything else would be shown as active without having an effect. */
export function supportedOptions(page: ReportPage, source: Source | undefined): readonly Option[] {
  if (source === 'GA4') return ['compare', 'country', 'device', 'page', 'excludeChat', 'excludePortal', ...(page.ga4 === 'direct' ? [] : ['sourceMedium' as const]), ...(page.ga4 === 'all' || page.ga4 === 'conversion' ? ['channel' as const] : []), ...(page.ga4 === 'conversion' ? ['event' as const] : [])]
  if (source === 'Ahrefs') return ['device', ...(page.ahrefs === 'cyber-category' ? ['category' as const] : [])]
  if (source === 'GSC') return page.gsc === 'cyber-category' ? ['category'] : []
  return []
}
const active = (options: ProviderOptions, name: Option) => Boolean(options[name]) && !(name === 'compare' && options.compare === 'previous')
const fits = (options: ProviderOptions, name: Option, page: ReportPage, source: Source) => supportedOptions(page, source).includes(name) && !(name === 'device' && source === 'Ahrefs' && options.device === 'tablet')
export const activeOptions = (options: ProviderOptions | undefined, page: ReportPage, source: Source) => (Object.keys(options ?? {}) as Option[]).filter(name => active(options!, name) && supportedOptions(page, source).includes(name))

/**
 * The filters for another source or page. The period always stays. What the new report cannot apply is
 * removed and named, so that no figure looks filtered when it is not. Choices that belong to one report
 * (a source, an event) are not carried to another page, where they would leave nothing.
 */
export function adaptFilters(filters: Filters, page: ReportPage, source: Source, samePage: boolean): { filters: Filters; removed: string[] } {
  const options = filters.options ?? {}; const own: Option[] = ['sourceMedium', 'channel', 'event', 'category']
  const removed = (Object.keys(options) as Option[]).filter(name => active(options, name) && (!fits(options, name, page, source) || (!samePage && own.includes(name))))
  if (!removed.length) return { filters, removed: [] }
  const kept = Object.fromEntries(Object.entries(options).filter(([name]) => !removed.includes(name as Option))) as ProviderOptions
  const described = removed.map(name => typeof options[name] === 'string' && name !== 'compare' ? `${NAME[name]} (${options[name]})` : NAME[name])
  return { filters: { ...filters, options: Object.keys(kept).length ? kept : undefined }, removed: described }
}

/** Search Console and Semrush reports cover up to a year; Search Console data ends about three days ago. */
export function withinSource(filters: Filters, source?: Source): Filters {
  if (source === 'GA4' || source === 'Ahrefs') return filters
  const end = source === 'GSC' && filters.end > finalizedThrough() ? finalizedThrough() : filters.end
  const start = filters.start > end ? end : daysIn({ start: filters.start, end }) > 365 ? lastDays(365, end).start : filters.start
  return start === filters.start && end === filters.end ? filters : { ...filters, start, end }
}
/** Says when a source shows fewer days than were selected. The selection itself is kept for the other sources. */
export function shortenedNote(selected: Filters, shown: Filters, source: Source | undefined) {
  if (selected.start === shown.start && selected.end === shown.end) return ''
  return `${source === 'Semrush' ? 'Semrush' : 'Search Console'} covers ${rangeLabel(shown)} of the selected period (${rangeLabel(selected)}). ${source === 'GSC' ? 'Its data is final about three days later and goes back one year here.' : 'One year at most is shown.'}`
}
