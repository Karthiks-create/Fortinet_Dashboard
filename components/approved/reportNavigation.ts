import { ChartNoAxesCombined, ClipboardList, Search, Sparkles, Target } from 'lucide-react'
import type { LlmTab } from './reportData'

export type Source = 'GSC' | 'GA4' | 'Bing' | 'Semrush' | 'Ahrefs'
type PageBase = { id: string; title: string; sources?: readonly Source[]; defaultSource?: Source }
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
      { id: 'overall-keywords', title: 'Overall Keywords', sources: ['GSC', 'Semrush'], defaultSource: 'GSC', view: 'keywords' },
      { id: 'primary-keywords', title: 'Primary Keywords', sources: ['Semrush'], defaultSource: 'Semrush', view: 'coming-soon' },
      { id: 'cyberglossary-keywords', title: 'Cyberglossary Keywords', sources: ['Semrush'], defaultSource: 'Semrush', view: 'coming-soon' },
      { id: 'cyberglossary-primary', title: 'Cyberglossary (Primary)', sources: ['Semrush'], defaultSource: 'Semrush', view: 'coming-soon' },
      { id: 'cyberglossary-category', title: 'Cyberglossary (Category)', sources: ['Semrush'], defaultSource: 'Semrush', view: 'coming-soon' },
      { id: 'keyword-ranking-insights', title: 'Keyword Ranking Insights', sources: ['GSC', 'Semrush'], defaultSource: 'GSC', view: 'keywords' },
      { id: 'articles-primary', title: 'Articles (Primary)', sources: ['Semrush'], defaultSource: 'Semrush', view: 'coming-soon' },
    ],
  },
  {
    id: 'traffic', label: 'Traffic', icon: ChartNoAxesCombined,
    pages: [
      { id: 'organic-traffic', title: 'Organic Traffic', sources: ['GSC', 'Semrush'], defaultSource: 'GSC', view: 'traffic', channel: 'organic' },
      { id: 'direct-traffic', title: 'Direct Traffic', sources: ['GA4'], defaultSource: 'GA4', view: 'traffic', channel: 'direct' },
      { id: 'search-metrics', title: 'Search Metrics', sources: ['GSC', 'Bing'], defaultSource: 'GSC', view: 'gsc' },
    ],
  },
  {
    id: 'llm', label: 'LLM & Visibility', icon: Sparkles,
    pages: [
      { id: 'google-aio', title: 'Google AIO', sources: ['Semrush'], defaultSource: 'Semrush', view: 'llm', report: 'Google AIO' },
      { id: 'google-aio-competitions', title: 'Google AIO – Competitions', sources: ['Semrush'], defaultSource: 'Semrush', view: 'llm', report: 'Google AIO – Competitions' },
      { id: 'bing-ai-citations', title: 'Bing AI Citations', sources: ['Bing'], defaultSource: 'Bing', view: 'llm', report: 'Bing AI Citations' },
      { id: 'llm-traffic', title: 'LLM Traffic', sources: ['GA4'], defaultSource: 'GA4', view: 'llm', report: 'LLM Traffic' },
      { id: 'mentions-visibility', title: 'Mentions / Visibility', view: 'coming-soon' },
      { id: 'citation', title: 'Citation', view: 'coming-soon' },
      { id: 'share-of-voice', title: 'Share of Voice', view: 'coming-soon' },
    ],
  },
  {
    id: 'conversion', label: 'Conversion', icon: Target,
    page: { id: 'conversion', title: 'Conversion', view: 'coming-soon', message: 'Conversion reporting will be available once requirements are finalized and a data source is connected.' },
  },
  {
    id: 'operational-metrics', label: 'Operational Metrics', icon: ClipboardList,
    pages: [
      { id: 'new-content', title: 'New Content', view: 'coming-soon' },
      { id: 'content-refresh', title: 'Content Refresh', view: 'coming-soon' },
      { id: 'internal-linking', title: 'Internal Linking', view: 'coming-soon' },
      { id: 'infographics', title: 'Infographics', view: 'coming-soon' },
      { id: 'backlinks', title: 'Backlinks', sources: ['Ahrefs'], defaultSource: 'Ahrefs', view: 'coming-soon' },
    ],
  },
]

export const reportPages = reportNavigation.flatMap(group =>
  (group.page ? [group.page] : group.pages).map(page => ({ group, page })),
)
