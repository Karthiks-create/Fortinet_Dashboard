import { ChartNoAxesCombined, ClipboardList, Search, Sparkles, Target } from 'lucide-react'
import type { AhrefsReportId } from '@/lib/ahrefs/reports'
import type { Ga4ReportId } from '@/lib/ga4/reports'
import type { GscScopeId } from '@/lib/gsc-scope'
import type { ProviderAvailability } from '@/lib/provider-access'
import type { LlmTab } from './reportData'

export type Source = 'GSC' | 'GA4' | 'Semrush' | 'Ahrefs'
type PageBase = { id: string; title: string; /** The providers that have a report for this page, in the order of the menu. */ sources?: readonly Source[]; defaultSource?: Source; /** Reports of the server-side providers for this page. */ ga4?: Ga4ReportId; ahrefs?: AhrefsReportId; /** The part of the website or of the keywords this page covers in Search Console; all of it when left out. */ gsc?: GscScopeId }
export type ReportPage = PageBase & (
  | { view: 'keywords' | 'gsc' }
  | { view: 'traffic'; channel: 'organic' | 'direct' }
  | { view: 'llm'; report: LlmTab }
  | { view: 'coming-soon'; message?: string }
)

export type ReportGroup = {
  id: string
  label: string
  icon: typeof Search
} & ({ pages: readonly ReportPage[]; page?: never } | { page: ReportPage; pages?: never })

export const reportNavigation: readonly ReportGroup[] = [
  {
    id: 'keywords', label: 'Keywords', icon: Search,
    pages: [
      { id: 'overall-keywords', title: 'Overall Keywords', sources: ['GSC', 'Ahrefs', 'Semrush'], defaultSource: 'GSC', ahrefs: 'overall', view: 'keywords' },
      { id: 'primary-keywords', title: 'Primary Keywords', gsc: 'primary', ahrefs: 'primary', sources: ['GSC', 'Ahrefs'], defaultSource: 'GSC', view: 'keywords' },
      { id: 'cyberglossary-keywords', title: 'Cyberglossary Keywords', gsc: 'cyber', ahrefs: 'cyber', sources: ['GSC', 'Ahrefs'], defaultSource: 'GSC', view: 'keywords' },
      { id: 'cyberglossary-primary', title: 'Cyberglossary (Primary)', gsc: 'cyber-primary', ahrefs: 'cyber-primary', sources: ['GSC', 'Ahrefs'], defaultSource: 'GSC', view: 'keywords' },
      { id: 'cyberglossary-category', title: 'Cyberglossary (Category)', gsc: 'cyber-category', ahrefs: 'cyber-category', sources: ['GSC', 'Ahrefs'], defaultSource: 'GSC', view: 'keywords' },
      { id: 'keyword-ranking-insights', title: 'Keyword Ranking Insights', ahrefs: 'insights', sources: ['GSC', 'Ahrefs', 'Semrush'], defaultSource: 'GSC', view: 'keywords' },
      { id: 'articles-primary', title: 'Articles (Primary)', gsc: 'articles-primary', sources: ['GSC'], defaultSource: 'GSC', view: 'keywords' },
    ],
  },
  {
    id: 'traffic', label: 'Traffic', icon: ChartNoAxesCombined,
    pages: [
      { id: 'organic-traffic', title: 'Organic Traffic', ga4: 'organic', ahrefs: 'organic-estimate', sources: ['GA4', 'GSC', 'Ahrefs', 'Semrush'], defaultSource: 'GA4', view: 'traffic', channel: 'organic' },
      { id: 'direct-traffic', title: 'Direct Traffic', ga4: 'direct', sources: ['GA4'], defaultSource: 'GA4', view: 'traffic', channel: 'direct' },
      { id: 'search-metrics', title: 'Search Metrics', ga4: 'all', ahrefs: 'search', sources: ['GSC', 'GA4', 'Ahrefs', 'Semrush'], defaultSource: 'GSC', view: 'gsc' },
    ],
  },
  {
    id: 'llm', label: 'LLM & Visibility', icon: Sparkles,
    pages: [
      { id: 'google-aio', title: 'Google AIO', ahrefs: 'aio', sources: ['Ahrefs'], defaultSource: 'Ahrefs', view: 'llm', report: 'Google AIO' },
      { id: 'google-aio-competitions', title: 'Google AIO – Competitions', ahrefs: 'aio-competitions', sources: ['Ahrefs'], defaultSource: 'Ahrefs', view: 'llm', report: 'Google AIO – Competitions' },
      { id: 'bing-ai-citations', title: 'Bing AI Citations', view: 'llm', report: 'Bing AI Citations' },
      { id: 'llm-traffic', title: 'LLM Traffic', ga4: 'llm', sources: ['GA4'], defaultSource: 'GA4', view: 'llm', report: 'LLM Traffic' },
      { id: 'mentions-visibility', title: 'Mentions / Visibility', view: 'coming-soon' },
      { id: 'citation', title: 'Citation', ahrefs: 'citation', sources: ['Ahrefs'], defaultSource: 'Ahrefs', view: 'coming-soon' },
      { id: 'share-of-voice', title: 'Share of Voice', ahrefs: 'share-of-voice', sources: ['Ahrefs'], defaultSource: 'Ahrefs', view: 'coming-soon' },
    ],
  },
  {
    id: 'conversion', label: 'Conversion', icon: Target,
    page: { id: 'conversion', title: 'Conversion', ga4: 'conversion', sources: ['GA4'], defaultSource: 'GA4', view: 'coming-soon', message: 'Conversion reporting will be available once requirements are finalized and a data source is connected.' },
  },
  {
    id: 'operational-metrics', label: 'Operational Metrics', icon: ClipboardList,
    pages: [
      { id: 'new-content', title: 'New Content', ahrefs: 'new-content', sources: ['Ahrefs'], defaultSource: 'Ahrefs', view: 'coming-soon' },
      { id: 'content-refresh', title: 'Content Refresh', view: 'coming-soon' },
      { id: 'internal-linking', title: 'Internal Linking', view: 'coming-soon' },
      { id: 'infographics', title: 'Infographics', view: 'coming-soon' },
      { id: 'backlinks', title: 'Backlinks', ahrefs: 'backlinks', sources: ['Ahrefs'], defaultSource: 'Ahrefs', view: 'coming-soon' },
    ],
  },
]

/**
 * `permission`: the report exists, but showing this provider's data has not been authorized.
 * `list`: the report needs the approved list of primary keywords, and there is none yet.
 */
export type SourceState = 'ready' | 'preview' | 'permission' | 'off' | 'list'
export type SourceOption = { source: Source; state: SourceState }

/** Every provider of a page for the source menu, including those that cannot be shown yet. */
export const sourceOptions = (page: ReportPage, providers: ProviderAvailability): SourceOption[] => (page.sources ?? []).map(source => ({
  source, state: source === 'GA4' ? (providers.ga4 ? 'ready' : 'off') : source === 'Ahrefs' ? (!providers.ahrefs ? 'permission' : providers.ahrefsPreview ? 'preview' : 'ready') : source === 'GSC' && page.gsc?.endsWith('primary') && !providers.primaryKeywords ? 'list' : 'ready',
}))
const shows = (option: SourceOption) => option.state === 'ready' || option.state === 'preview'
/** The sources that can show their report now. */
export const liveSources = (page: ReportPage, providers: ProviderAvailability): Source[] => sourceOptions(page, providers).filter(shows).map(option => option.source)
/** The chosen source, else the default one, else the first that has data. Invented data is never a default next to real data. */
export function selectSource(page: ReportPage, providers: ProviderAvailability, chosen?: Source): Source | undefined {
  const options = sourceOptions(page, providers)
  return (options.find(option => option.source === chosen) ?? options.find(option => option.source === page.defaultSource && shows(option)) ?? options.find(option => option.state === 'ready') ?? options.find(shows) ?? options[0])?.source
}

export const reportPages = reportNavigation.flatMap(group =>
  (group.page ? [group.page] : group.pages).map(page => ({ group, page })),
)
