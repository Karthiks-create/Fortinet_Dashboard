import type { DeckSpec } from './deck-spec';
import type { Section } from './metrics';

export interface MetricTotal { key: string; current: number | null; previous: number | null; pctChange: number | null; goal?: number; perPeriod: number | null; goalProgress: number | null }
export interface SeriesPoint { period: string; [metricKey: string]: string | number | null }
export interface PageDelta { page: string; first: number; last: number; change: number; changePct: number | null }
export interface Insight { tone: 'positive' | 'negative' | 'neutral'; label: string; body: string }
export interface DataStatus { sources: { source: string; lastSync: string }[]; sampleMetrics: string[] }
export type ResolvedSlide = { section: Section; sectionLabel: string; sectionIndex: string } & ({ type: 'insights'; title: string; subtitle?: string; insights: Insight[] } | { type: 'kpi_tiles'; title: string; subtitle?: string; totals: MetricTotal[] } | { type: 'trend_chart'; title: string; subtitle?: string; chart: 'line' | 'area' | 'bar'; indexed: boolean; metrics: string[]; series: SeriesPoint[] } | { type: 'page_table'; title: string; subtitle?: string; metric: string; direction: 'loss' | 'gain'; rows: PageDelta[]; total: PageDelta | null; firstPeriod: string; lastPeriod: string } | { type: 'compare_bars'; title: string; subtitle?: string; totals: MetricTotal[] });
export interface ResolvedDeck { title: string; subtitle?: string; range: { from: string; to: string }; comparisonRange: { from: string; to: string } | null; rangeLabel: string; granularity: 'day' | 'week' | 'month'; compare: 'none' | 'prev_period' | 'prev_year'; slides: ResolvedSlide[]; sections: { key: Section; index: string; label: string; slides: number[] }[]; spec: DeckSpec; notice?: string; dataStatus: DataStatus; liveReport?: unknown }
