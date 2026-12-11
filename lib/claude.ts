import { callText, callTool } from './llm';
import { aggOf, catalogueForPrompt, METRIC_BY_KEY } from './metrics';
import { BUILD_DECK_TOOL_SCHEMA, validateSpec, type DeckSpec } from './deck-spec';
import { formatRangeLabel, type Range } from './periods';
import { formatValue } from './format';
import type { MetricTotal } from './report-types';

function systemPrompt(
  bounds: Range | null,
  today: string,
  available?: Map<string, Set<string>>
): string {
  return `You turn a question about SEO performance into a deck specification.

You do NOT have the data and you never state figures. You choose which metrics
to show, over what date range, in which slide types. The application then
queries Postgres for the real numbers and renders them. Any number you invent
would be wrong, so never put one in a title or subtitle.

Today is ${today}.
${bounds ? `Stored data currently runs ${bounds.from} to ${bounds.to}. Still use the dates the user asked for; the app trims the range and tells the user.` : 'The dataset range is unknown.'}

METRICS
"data=month" means monthly values only: never put such a metric in a
"week" deck — it would render empty. NO_DATA means the source is not
connected: never put a NO_DATA metric on a slide.
${catalogueForPrompt(available)}

SLIDE TYPES
- insights     — auto-written callouts (goal progress, biggest gain, biggest drop) for the metrics you list. Almost every deck should open with one.
- kpi_tiles    — big-number tiles with change vs the comparison window and goal bars. 3-8 metrics reads best.
- trend_chart  — multi-series chart over the range. Only combine metrics of similar magnitude on one chart, or the small series flatlines; split into two slides instead. Set "indexed": true to compare differently-sized metrics as % change.
- page_table   — top pages by gain or loss. Only for metrics marked page_breakdown. Use pathContains to scope it ("/blog", "/resources/cyberglossary").
- compare_bars — side-by-side bars of current vs comparison window.

RULES
1. Resolve relative dates against today. "Last quarter", "March to June", "H1",
   "the past 6 months" all become explicit from/to dates.
2. Granularity: pick the finest one ALL chosen metrics have data for.
   Up to ~60 days and data=day available: "day" (exact dates, e.g. Nov 6 -
   Dec 5 stays exactly that). Up to ~6 months: "week". Longer: "month".
   A metric without data at that granularity renders empty, so never pick
   one the metrics lack. "Previous 30 days" style comparisons are
   compare="prev_period".
3. Default compare to "prev_period". Use "prev_year" when the question says
   year-over-year or names the same months in a previous year.
4. Build 3-6 slides. Lead with insights, then kpi_tiles, then charts, then
   tables. A focused deck beats an exhaustive one.
5. Titles are plain and specific: "Non-Branded Organic Traffic" not
   "Traffic Insights Deep Dive". Put the date range in the deck title only.
6. If the question names a section (keywords, traffic, LLMs), stay inside it.
7. If the question is vague, cover the headline metrics among those available:
   non_branded_organic, organic_traffic, overall_keywords_semrush, llm_traffic,
   keywords_top10, google_aio_citations, semrush_organic_traffic.
8. Keyword counts, backlinks and citations are snapshots: kpi_tiles show the
   value at the end of the range. Prefer trend_chart to show how they moved.

9. ANSWER THE QUESTION ASKED. If it asks for a metric marked NO_DATA (for
   example clicks, impressions or CTR when Search Console is not connected),
   list those keys in missing_metrics. Never substitute different metrics,
   and never move the dates to where data happens to exist.

Call build_deck exactly once.`;
}

export async function buildDeck(
  prompt: string,
  opts: { bounds: Range | null; today: string; available?: Map<string, Set<string>> }
): Promise<DeckSpec> {
  const input = await callTool({
    system: systemPrompt(opts.bounds, opts.today, opts.available),
    user: prompt,
    name: 'build_deck',
    description: 'Produce the deck specification that answers the question.',
    schema: BUILD_DECK_TOOL_SCHEMA,
    maxTokens: 2000,
  });

  const missing = ((input as { missing_metrics?: unknown })?.missing_metrics ?? []) as unknown[];
  const unknownData = missing
    .filter((k): k is string => typeof k === 'string' && !!METRIC_BY_KEY[k])
    .filter((k) => !opts.available || !opts.available.has(k));
  if (unknownData.length) throw new MissingDataError(unknownData);

  return validateSpec(input);
}

const SOURCE_SETUP: Record<string, string> = {
  gsc: 'Google Search Console (GSC_SITE_URL + a Google service account)',
  ga4: 'Google Analytics 4 (GA4_PROPERTY_ID + a Google service account)',
  bing: 'Bing Webmaster Tools (BING_API_KEY + BING_SITE_URL)',
  semrush: 'Semrush (SEMRUSH_API_KEY)',
  internal: 'an internal content tracker (not built yet)',
};

/** The question needs data from a source that is not connected. */
export class MissingDataError extends Error {
  readonly metrics: string[];
  constructor(metrics: string[]) {
    const bySource = new Map<string, string[]>();
    for (const k of metrics) {
      const def = METRIC_BY_KEY[k];
      bySource.set(def.source, [...(bySource.get(def.source) ?? []), def.label]);
    }
    const parts = [...bySource].map(
      ([source, labels]) => `${labels.join(', ')} come${labels.length === 1 ? 's' : ''} from ${SOURCE_SETUP[source] ?? source}, which is not connected yet`
    );
    super(`No data for this yet: ${parts.join('; ')}. Connect it and run a sync, or ask about the data that is loaded (Semrush keywords, AI Overviews, backlinks).`);
    this.metrics = metrics;
  }
}

export interface Insight {
  tone: 'positive' | 'negative' | 'neutral';
  label: string;
  body: string;
}

/**
 * Insights are written from the aggregates the database already returned —
 * the model sees computed values only, so the prose always matches the charts.
 */
export async function generateInsights(
  totals: MetricTotal[],
  range: Range,
  granularity: 'day' | 'week' | 'month',
  compareLabel: string
): Promise<Insight[]> {
  const lines = totals
    .filter((t) => t.current !== null)
    .map((t) => {
      const def = METRIC_BY_KEY[t.key];
      const parts = [
        `${def.label}: ${formatValue(t.current, def.unit)}`,
        t.previous !== null ? `previous ${formatValue(t.previous, def.unit)}` : null,
        t.pctChange !== null ? `change ${t.pctChange >= 0 ? '+' : ''}${t.pctChange.toFixed(1)}%` : null,
        aggOf(t.key) === 'last' ? 'value at end of period (a snapshot, not a total)' : null,
        t.goal
          ? aggOf(t.key) !== 'sum'
            ? `goal ${formatValue(t.goal, def.unit)} (${t.goalProgress?.toFixed(0)}% of target)`
            : `running at ${formatValue(t.perPeriod, def.unit)} per ${granularity} against a ${formatValue(t.goal, def.unit)} per-${granularity} goal (${t.goalProgress?.toFixed(0)}% of target)`
          : null,
        def.higherIsBetter ? 'higher is better' : 'lower is better',
      ].filter(Boolean);
      return `- ${parts.join(', ')}`;
    })
    .join('\n');

  if (!lines) return [];

  const text = await callText({
    maxTokens: 1200,
    system: `You write the "Key Insights" callouts on an SEO performance slide.

You are given already-computed figures. Use those exact numbers — never
recalculate, round differently, or add figures that are not listed.

Return 2-4 insights as a JSON array, nothing else. Each insight:
  { "tone": "positive" | "negative" | "neutral", "label": "SHORT CAPS LABEL", "body": "One or two sentences." }

Prioritise, in order: progress against a goal, the largest adverse move, the
largest favourable move. Remember that for "lower is better" metrics a falling
number is good. Labels are short and in caps, e.g. "GOAL PROGRESS: NON-BRANDED
ORGANIC", "BIGGEST GAIN: LLM TRAFFIC", "WATCH: CYBERGLOSSARY ORGANIC".`,
    user: `Period: ${formatRangeLabel(range, granularity)} (by ${granularity}), compared against ${compareLabel}.

${lines}`,
  });
  if (!text) return [];

  try {
    const match = /\[[\s\S]*\]/.exec(text);
    if (!match) return [];
    const parsed = JSON.parse(match[0]) as Insight[];
    return parsed.filter((i) => i && i.label && i.body).slice(0, 4);
  } catch {
    return [];
  }
}
