import type { ReportPage, Source } from './reportNavigation'

/**
 * The ways to renew a report, kept apart so that nobody has to guess what a click does:
 *  - stored: loads the report again from what this dashboard keeps; a provider is asked only if nothing is kept
 *  - fresh:  asks the provider again now, free of charge
 *  - paid:   opens the section where paid data is requested, with its cost, the budget and a confirmation
 * No choice makes a paid request by itself. A choice that is not possible is not listed.
 */
export type RefreshChoice = { id: 'stored' | 'fresh' | 'paid'; title: string; text: string; /** Shown next to a choice that can lead to a cost. */ cost?: 'Uses units' }
/** Reports made of tracked keywords, and reports that contain estimates bought with units. */
const POSITIONS = ['overall', 'primary', 'cyber', 'cyber-primary', 'cyber-category', 'insights', 'aio', 'aio-competitions', 'share-of-voice']
const ESTIMATES = ['overall', 'organic-estimate', 'search', 'citation', 'backlinks', 'new-content']

const RELOAD: RefreshChoice = { id: 'stored', title: 'Reload report', text: 'Loads this report again.' }
const latest = (text: string): RefreshChoice => ({ id: 'fresh', title: 'Get latest data', text })
const request = (provider: string, what: string): RefreshChoice => ({ id: 'paid', title: `Request new ${provider} ${what}`, text: 'Shows the cost first. Nothing is requested until an administrator confirms it.', cost: 'Uses units' })

export function refreshChoices(source: Source, page: ReportPage, server: { ahrefsLive?: boolean; preview?: boolean }): RefreshChoice[] {
  if (source === 'GSC') return [RELOAD, latest('Asks Search Console for the newest figures. Its data is final about three days after the day.')]
  if (source === 'GA4') return [RELOAD, latest('Asks Google Analytics for the newest figures.')]
  if (source === 'Semrush') return [RELOAD, request('Semrush', 'data')]
  const id = page.ahrefs ?? ''
  if (server.preview) return [RELOAD]
  return [RELOAD, ...(POSITIONS.includes(id) && server.ahrefsLive ? [latest('Asks Ahrefs for the newest keyword positions.')] : []), ...(ESTIMATES.includes(id) ? [request('Ahrefs', 'estimates')] : [])]
}
