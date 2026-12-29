import type { DeckSpec } from './deck-spec';
import type { Section } from './metrics';
import type { DatasetCell, DatasetColumn } from './ai-dataset-store';

export interface MetricTotal { key: string; current: number | null; previous: number | null; pctChange: number | null; goal?: number; perPeriod: number | null; goalProgress: number | null }
export interface SeriesPoint { period: string; [metricKey: string]: string | number | null }
export interface ShareRow { label: string; value: number; share?: number }
export interface PageDelta { page: string; first: number; last: number; change: number; changePct: number | null }
export interface Insight { tone: 'positive' | 'negative' | 'neutral'; label: string; body: string }
/** A table column; `align: 'right'` right-aligns preformatted text values. `highlight` marks the requested sort metric. */
export type TableColumn = DatasetColumn & { align?: 'left' | 'right'; highlight?: boolean };
export interface DataStatus { sources: { source: string; lastSync: string }[]; sampleMetrics: string[] }
export type ResolvedSlide = { section: Section; sectionLabel: string; sectionIndex: string } & ({ type: 'insights'; title: string; subtitle?: string; insights: Insight[] } | { type: 'kpi_tiles'; title: string; subtitle?: string; totals: MetricTotal[] } | { type: 'trend_chart'; title: string; subtitle?: string; chart: 'line' | 'area' | 'bar'; indexed: boolean; metrics: string[]; series: SeriesPoint[] } | { type: 'page_table'; title: string; subtitle?: string; metric: string; direction: 'loss' | 'gain'; rows: PageDelta[]; total: PageDelta | null; firstPeriod: string; lastPeriod: string } | { type: 'compare_bars'; title: string; subtitle?: string; totals: MetricTotal[] } | { type: 'share_chart'; title: string; subtitle?: string; chart: 'pie' | 'donut' | 'bar'; valueLabel: string; unit: 'count' | 'percent'; rows: ShareRow[]; note?: string } | { type: 'data_table'; title: string; subtitle?: string; columns: TableColumn[]; rows: Record<string, DatasetCell>[]; totalRows: number; datasetId?: string; /** Exact values for the CSV when the table shows formatted text. */ exportTable?: { columns: TableColumn[]; rows: Record<string, string | number | null>[] }; note?: string });
export interface ResolvedDeck { title: string; subtitle?: string; range: { from: string; to: string }; comparisonRange: { from: string; to: string } | null; comparisonLabel?: string; rangeLabel: string; granularity: 'day' | 'week' | 'month'; compare: 'none' | 'prev_period' | 'prev_year'; slides: ResolvedSlide[]; sections: { key: Section; index: string; label: string; slides: number[] }[]; spec: DeckSpec; notice?: string; dataStatus: DataStatus; liveReport?: unknown;
  /** Ask AI answers: question-specific presentation (see lib/anthropic-ask.ts buildDeck). */
  answerKind?: string; answer?: string;
  /** A default chosen for the question (e.g. the ranking metric), stated under the answer. */
  assumption?: string;
  /** Set when the question could not be answered as asked: what kind of problem, and questions that work. */
  issue?: { kind: string; suggestions: string[] };
  findings?: string[]; recommendations?: string[];
  /** New data that costs provider units: shown with its price, and requested only after the person confirms it. */
  paidRequest?: PaidRequest;
  /** The answer was asked for as a file, so the workbook download comes first. */
  exportReady?: boolean;
  context?: AnswerContext; details?: { label: string; value: string }[];
  layout?: { primary: number[]; sections: { key: 'kpis' | 'charts' | 'supporting'; title: string; slides: number[] }[] };
  datasets?: { result: string[]; full: string[] };
}
/** What a source contributed to an answer: coverage, period and how recent it is. */
/** When figures were retrieved, and the oldest part when that differs. The reader's time zone decides the day. */
export interface UpdatedAt { at: string; oldest?: string }
export interface SourceNote { source: string; covers: string; period: string; status: string; updated?: UpdatedAt }
export interface PaidRequest { provider: 'semrush' | 'ahrefs'; /** Report to request. */ id: string; title: string; period: string | null; periodLabel: string; maximumUnits: number; used: number | null; limit: number; /** Why it could not be requested now, by an administrator either. */ reason: string | null }
export interface AnswerContext { client: string; /** Given when GA4, Ahrefs or several sources are used. */ sourceNotes?: SourceNote[]; sources: string[]; updated?: UpdatedAt; period: string; periodDates: string; comparison: string | null; filters: string[]; description: string }
