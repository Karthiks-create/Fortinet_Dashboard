import { z } from 'zod';
import { METRIC_KEYS } from './metrics';

/**
 * The DeckSpec is the contract between Claude and the renderer.
 *
 * Claude NEVER produces numbers or chart code — it produces one of these,
 * naming metrics from the catalogue and a date range. The app then queries
 * Postgres for the real values and renders them with the fixed component
 * library. That is what keeps the figures honest and the render fast.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const metricKey = z.string().refine((k) => METRIC_KEYS.includes(k), {
  message: 'unknown metric key',
});

export const KpiTilesSlide = z.object({
  type: z.literal('kpi_tiles'),
  title: z.string(),
  subtitle: z.string().optional(),
  metrics: z.array(metricKey).min(1).max(10),
});

export const TrendChartSlide = z.object({
  type: z.literal('trend_chart'),
  title: z.string(),
  subtitle: z.string().optional(),
  metrics: z.array(metricKey).min(1).max(8),
  chart: z.enum(['line', 'area', 'bar']).default('line'),
  /** plot each series as % change from the first period instead of raw values */
  indexed: z.boolean().default(false),
});

export const PageTableSlide = z.object({
  type: z.literal('page_table'),
  title: z.string(),
  subtitle: z.string().optional(),
  metric: metricKey,
  direction: z.enum(['loss', 'gain']).default('loss'),
  limit: z.number().int().min(3).max(25).default(10),
  /** only pages whose path contains this fragment, e.g. "/blog" */
  pathContains: z.string().optional(),
});

export const InsightsSlide = z.object({
  type: z.literal('insights'),
  title: z.string().default('Key Insights'),
  subtitle: z.string().optional(),
  metrics: z.array(metricKey).min(1).max(12),
});

export const CompareSlide = z.object({
  type: z.literal('compare_bars'),
  title: z.string(),
  subtitle: z.string().optional(),
  metrics: z.array(metricKey).min(1).max(8),
});

export const SlideSchema = z.discriminatedUnion('type', [
  KpiTilesSlide,
  TrendChartSlide,
  PageTableSlide,
  InsightsSlide,
  CompareSlide,
]);

export const DeckSpecSchema = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  range: z.object({ from: isoDate, to: isoDate }),
  granularity: z.enum(['day', 'week', 'month']).default('month'),
  compare: z.enum(['none', 'prev_period', 'prev_year']).default('prev_period'),
  slides: z.array(SlideSchema).min(1).max(12),
});

export type Slide = z.infer<typeof SlideSchema>;
export type DeckSpec = z.infer<typeof DeckSpecSchema>;

/** JSON Schema handed to Claude as the `build_deck` tool input schema. */
export const BUILD_DECK_TOOL_SCHEMA = {
  type: 'object' as const,
  properties: {
    missing_metrics: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Metric keys marked NO_DATA that the question asks for. Leave empty when everything asked for has data.',
    },
    title: { type: 'string', description: 'Deck title, e.g. "Organic Traffic — Mar to Jun 2026"' },
    subtitle: { type: 'string', description: 'One line describing what the deck covers.' },
    range: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Start date, YYYY-MM-DD, inclusive.' },
        to: { type: 'string', description: 'End date, YYYY-MM-DD, inclusive.' },
      },
      required: ['from', 'to'],
    },
    granularity: {
      type: 'string',
      enum: ['day', 'week', 'month'],
      description: 'Bucket size. "day" keeps exact dates (spans up to ~60 days, metrics with data=day); "week" up to ~6 months; otherwise "month".',
    },
    compare: {
      type: 'string',
      enum: ['none', 'prev_period', 'prev_year'],
      description: 'What the deltas on KPI tiles compare against.',
    },
    slides: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['insights', 'kpi_tiles', 'trend_chart', 'page_table', 'compare_bars'],
          },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          metrics: {
            type: 'array',
            items: { type: 'string' },
            description: 'Metric keys from the catalogue. Used by insights, kpi_tiles, trend_chart, compare_bars.',
          },
          metric: { type: 'string', description: 'Single metric key. Used by page_table only.' },
          chart: { type: 'string', enum: ['line', 'area', 'bar'], description: 'trend_chart only.' },
          indexed: { type: 'boolean', description: 'trend_chart only: plot % change from first period.' },
          direction: { type: 'string', enum: ['loss', 'gain'], description: 'page_table only.' },
          limit: { type: 'number', description: 'page_table only: how many rows.' },
          pathContains: { type: 'string', description: 'page_table only: filter pages by path fragment.' },
        },
        required: ['type', 'title'],
      },
    },
  },
  required: ['title', 'range', 'granularity', 'compare', 'slides'],
};

/** Strip tool-call noise, apply defaults, fail loudly on a bad spec. */
export function validateSpec(raw: unknown): DeckSpec {
  return DeckSpecSchema.parse(raw);
}
