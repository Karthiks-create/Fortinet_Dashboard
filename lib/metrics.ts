import { RANK_GROUPS } from './ranking-metrics';
/**
 * The metric catalogue.
 *
 * This is the single source of truth for: what the database stores, what the
 * connectors fetch, and — importantly — the schema that Claude is shown so it
 * can resolve a natural-language question into a DeckSpec. Add a metric here
 * and it becomes askable, chartable and exportable everywhere.
 */

export type Section =
  | 'keywords'
  | 'primary_keywords'
  | 'traffic'
  | 'llms_ai'
  | 'llm_metrics'
  | 'operational';

export type Source = 'semrush' | 'ga4' | 'gsc' | 'bing' | 'ahrefs' | 'internal';

export type Unit = 'count' | 'percent' | 'position' | 'currency';

export interface MetricDef {
  key: string;
  label: string;
  section: Section;
  source: Source;
  unit: Unit;
  /** false for metrics where a lower number is better, e.g. avg. position */
  higherIsBetter: boolean;
  /**
   * For sum metrics: run-rate target for ONE WEEK. Monthly views scale it up
   * automatically, so progress reads as "this period against this period's
   * target" rather than a whole-range total against a weekly number.
   * For last/avg metrics: the level to reach, never scaled.
   */
  goal?: number;
  /** supports a per-page breakdown table */
  hasPageBreakdown?: boolean;
  /**
   * How a range collapses to one number.
   * - sum:  flows (sessions, clicks). A 4-month range is the 4 months added up.
   * - avg:  rates and positions.
   * - last: stocks (keyword counts, backlinks). The value at the end of the
   *         range. Summing these would turn 220K keywords into 880K over 4 months.
   * Defaults to avg for percent/position units, otherwise sum.
   */
  agg?: 'sum' | 'avg' | 'last';
  /**
   * A rate defined by two other metrics. Over a range it is sum(num) / sum(den),
   * never the average of per-period rates: a quiet week would otherwise count
   * as much as a busy one.
   */
  ratio?: { num: string; den: string; scale: number };
  /** Only collected monthly (all Semrush history is monthly). */
  monthlyOnly?: boolean;
  description: string;
}

export const SECTIONS: { key: Section; index: string; label: string }[] = [
  { key: 'keywords', index: '01', label: 'Keywords' },
  { key: 'primary_keywords', index: '02', label: 'Primary Keywords' },
  { key: 'traffic', index: '03', label: 'Traffic' },
  { key: 'llms_ai', index: '04', label: 'LLMs & AI' },
  { key: 'llm_metrics', index: '05', label: 'LLM Metrics' },
  { key: 'operational', index: '06', label: 'Operational Metrics' },
];

export const METRICS: MetricDef[] = [
  // ---- Keywords (Semrush / Bing) ----
  { key: 'overall_keywords_semrush', label: 'Overall Keywords (Semrush)', section: 'keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, goal: 420000, description: 'Total ranking keywords tracked in Semrush.' },
  { key: 'overall_keywords_bing', label: 'Overall Keywords (Bing)', section: 'keywords', source: 'bing', unit: 'count', higherIsBetter: true, agg: 'last', description: 'Total ranking keywords in Bing Webmaster Tools.' },
  { key: 'cyberglossary_keywords', label: 'Cyberglossary Keywords (Semrush)', section: 'keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Ranking keywords for /resources/cyberglossary pages.' },
  { key: 'keywords_top3', label: 'Keywords in Top 3', section: 'keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Keywords ranking in positions 1-3.' },
  { key: 'keywords_top10', label: 'Keywords in Top 10', section: 'keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Keywords ranking in positions 1-10.' },
  { key: 'avg_position', label: 'Average Position', section: 'keywords', source: 'semrush', unit: 'position', higherIsBetter: false, monthlyOnly: true, description: 'Mean SERP position across tracked keywords. Lower is better.' },

  // ---- Primary Keywords ----
  { key: 'primary_keywords_tracked', label: 'Primary Keywords Tracked', section: 'primary_keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Count of business-priority keywords under active tracking.' },
  { key: 'primary_keywords_top10', label: 'Primary Keywords in Top 10', section: 'primary_keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, goal: 180, description: 'Priority keywords ranking on page one.' },
  { key: 'primary_keywords_avg_position', label: 'Primary Keywords Avg Position', section: 'primary_keywords', source: 'semrush', unit: 'position', higherIsBetter: false, monthlyOnly: true, description: 'Mean position for priority keywords. Lower is better.' },

  // ---- Traffic (GA4 / GSC / Bing) ----
  { key: 'overall_traffic', label: 'Overall Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, hasPageBreakdown: true, description: 'All sessions across every channel.' },
  { key: 'organic_traffic', label: 'Organic Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, hasPageBreakdown: true, description: 'Sessions from organic search.' },
  { key: 'non_branded_organic', label: 'Non-Branded Organic Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, goal: 539000, hasPageBreakdown: true, description: 'Organic sessions excluding brand-name queries. The headline growth metric.' },
  { key: 'branded_organic', label: 'Branded Organic Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, hasPageBreakdown: true, description: 'Organic sessions from brand-name queries.' },
  { key: 'cyberglossary_organic', label: 'Cyberglossary Organic Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, goal: 185000, hasPageBreakdown: true, description: 'Organic sessions landing on cyberglossary pages.' },
  { key: 'products_organic', label: 'Products Organic Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, hasPageBreakdown: true, description: 'Organic sessions landing on product pages.' },
  { key: 'blog_organic', label: 'Blog Organic Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, hasPageBreakdown: true, description: 'Organic sessions landing on blog pages.' },
  { key: 'international_organic', label: 'International Pages Organic Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, hasPageBreakdown: true, description: 'Organic sessions on localised (/jp, /lat, /tw ...) pages.' },
  { key: 'semrush_organic_traffic', label: 'Organic Traffic (Semrush est.)', section: 'traffic', source: 'semrush', unit: 'count', higherIsBetter: true, monthlyOnly: true, description: 'Semrush-estimated monthly organic visits from its keyword database. Modelled, not measured: use GA4 organic_traffic for actual sessions when available.' },
  { key: 'semrush_rank', label: 'Semrush Rank', section: 'traffic', source: 'semrush', unit: 'count', higherIsBetter: false, agg: 'last', monthlyOnly: true, description: 'Semrush domain rank.' },
  { key: 'semrush_traffic_cost', label: 'Organic Traffic Cost (Semrush est.)', section: 'traffic', source: 'semrush', unit: 'currency', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Semrush-estimated cost of the organic traffic.' },
  { key: 'semrush_top_10_keywords', label: 'Keywords in Positions 1-10', section: 'keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Sum of the Semrush ranking distribution bands for positions 1-10.' },
  { key: 'semrush_top_3_keywords', label: 'Keywords in Positions 1-3', section: 'keywords', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Stored Semrush ranking distribution band for positions 1-3.' },
  { key: 'google_aio_keywords', label: 'Keywords with an AI Overview', section: 'llms_ai', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Ranking keywords whose SERP shows a Google AI Overview, whether or not the domain is cited.' },
  { key: 'direct_traffic', label: 'Direct Traffic', section: 'traffic', source: 'ga4', unit: 'count', higherIsBetter: true, description: 'Sessions with no referrer.' },
  { key: 'gsc_clicks', label: 'Search Clicks (GSC)', section: 'traffic', source: 'gsc', unit: 'count', higherIsBetter: true, hasPageBreakdown: true, description: 'Clicks reported by Google Search Console.' },
  { key: 'gsc_position', label: 'Average Position (GSC)', section: 'traffic', source: 'gsc', unit: 'position', higherIsBetter: false, description: 'Impression-weighted average position reported by Google Search Console.' },
  { key: 'gsc_impressions', label: 'Search Impressions (GSC)', section: 'traffic', source: 'gsc', unit: 'count', higherIsBetter: true, description: 'Impressions reported by Google Search Console.' },
  { key: 'gsc_ctr', label: 'Search CTR (GSC)', section: 'traffic', source: 'gsc', unit: 'percent', higherIsBetter: true, ratio: { num: 'gsc_clicks', den: 'gsc_impressions', scale: 100 }, description: 'Click-through rate from Google Search Console: clicks ÷ impressions over the period.' },
  { key: 'bing_clicks', label: 'Search Clicks (Bing)', section: 'traffic', source: 'bing', unit: 'count', higherIsBetter: true, description: 'Clicks reported by Bing Webmaster Tools.' },
  { key: 'bing_impressions', label: 'Search Impressions (Bing)', section: 'traffic', source: 'bing', unit: 'count', higherIsBetter: true, description: 'Impressions reported by Bing Webmaster Tools.' },

  // ---- LLMs & AI ----
  { key: 'google_aio_citations', label: 'Google AIO Citations', section: 'llms_ai', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Keywords where the domain is cited in a Google AI Overview (Semrush, monthly).' },
  { key: 'google_aio_coverage', label: 'Google AIO Coverage', section: 'llms_ai', source: 'semrush', unit: 'percent', higherIsBetter: true, monthlyOnly: true, description: 'Of the ranking keywords whose SERP shows an AI Overview, the share where the domain is cited.' },
  { key: 'bing_ai_citations', label: 'Bing AI Citations', section: 'llms_ai', source: 'bing', unit: 'count', higherIsBetter: true, agg: 'last', description: 'Citations in Bing Copilot answers.' },
  { key: 'llm_traffic', label: 'LLM Traffic', section: 'llms_ai', source: 'ga4', unit: 'count', higherIsBetter: true, goal: 45000, hasPageBreakdown: true, description: 'Sessions referred by ChatGPT, Perplexity, Claude, Gemini and Copilot.' },

  // ---- LLM Metrics ----
  { key: 'llm_referral_chatgpt', label: 'ChatGPT Referrals', section: 'llm_metrics', source: 'ga4', unit: 'count', higherIsBetter: true, description: 'Sessions referred by chatgpt.com / chat.openai.com.' },
  { key: 'llm_referral_perplexity', label: 'Perplexity Referrals', section: 'llm_metrics', source: 'ga4', unit: 'count', higherIsBetter: true, description: 'Sessions referred by perplexity.ai.' },
  { key: 'llm_referral_gemini', label: 'Gemini Referrals', section: 'llm_metrics', source: 'ga4', unit: 'count', higherIsBetter: true, description: 'Sessions referred by gemini.google.com.' },
  { key: 'llm_referral_claude', label: 'Claude Referrals', section: 'llm_metrics', source: 'ga4', unit: 'count', higherIsBetter: true, description: 'Sessions referred by claude.ai.' },
  { key: 'llm_referral_copilot', label: 'Copilot Referrals', section: 'llm_metrics', source: 'ga4', unit: 'count', higherIsBetter: true, description: 'Sessions referred by copilot.microsoft.com.' },

  // ---- Operational ----
  { key: 'new_content', label: 'New Content Published', section: 'operational', source: 'internal', unit: 'count', higherIsBetter: true, goal: 520, description: 'Pages published in the period.' },
  { key: 'content_refresh', label: 'Content Refreshed', section: 'operational', source: 'internal', unit: 'count', higherIsBetter: true, goal: 780, description: 'Existing pages updated in the period.' },
  { key: 'internal_links', label: 'Internal Links Added', section: 'operational', source: 'internal', unit: 'count', higherIsBetter: true, description: 'Internal links placed in the period.' },
  { key: 'infographics', label: 'Infographics Produced', section: 'operational', source: 'internal', unit: 'count', higherIsBetter: true, description: 'Infographics shipped in the period.' },
  { key: 'backlinks', label: 'Backlinks', section: 'operational', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Total referring backlinks reported by Semrush.' },
  { key: 'authority_score', label: 'Authority Score', section: 'operational', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Semrush Authority Score (0-100) for the root domain.' },
  { key: 'referring_domains', label: 'Referring Domains', section: 'operational', source: 'semrush', unit: 'count', higherIsBetter: true, agg: 'last', monthlyOnly: true, description: 'Unique referring domains reported by Semrush.' },
];

/**
 * Figures of the connected GA4 and Ahrefs reports, for charts and cards in Ask AI answers.
 * They are not in METRICS, because they are never stored in the metric database.
 */
const provider = (source: 'ga4' | 'ahrefs', key: string, label: string, unit: Unit = 'count', higherIsBetter = true): MetricDef => ({ key: `${source}_${key}`, label, section: 'traffic', source, unit, higherIsBetter, agg: 'last', description: label });
const PROVIDER_METRICS: MetricDef[] = [
  provider('ga4', 'sessions', 'Sessions'), provider('ga4', 'overall_sessions', 'Sessions of All Channels'), provider('ga4', 'cyberglossary_sessions', 'Organic Sessions With Cyberglossary Pages'), provider('ga4', 'products_sessions', 'Organic Sessions With Products Pages'), provider('ga4', 'blog_sessions', 'Organic Sessions With Blog Pages'), provider('ga4', 'users', 'Total Users'), provider('ga4', 'active_users', 'Active Users'), provider('ga4', 'engaged_sessions', 'Engaged Sessions'), provider('ga4', 'engagement_rate', 'Engagement Rate', 'percent'), provider('ga4', 'page_views', 'Page Views'),
  provider('ga4', 'key_events', 'Key Events'), provider('ga4', 'key_event_rate', 'Session Key Event Rate', 'percent'), provider('ga4', 'file_downloads', 'File Downloads'), provider('ga4', 'chats_started', 'Chats Started'),
  provider('ahrefs', 'tracked_keywords', 'Keywords Tracked'), provider('ahrefs', 'ai_placements', 'AI Overview Placements'), ...RANK_GROUPS.map((group) => provider('ahrefs', `organic_p${group.range.replace('-', '_')}`, `Organic ${group.label}`)), provider('ahrefs', 'ai_overview_keywords', 'Keywords With AI Overview'), provider('ahrefs', 'placement_rate', 'Placement Rate', 'percent'), provider('ahrefs', 'placed_first', 'Placed First'),
  provider('ahrefs', 'improved', 'Improved'), provider('ahrefs', 'declined', 'Declined', 'count', false), provider('ahrefs', 'newly_found', 'Newly Found'), provider('ahrefs', 'no_longer_found', 'No Longer Found', 'count', false),
  provider('ahrefs', 'estimated_visits', 'Estimated Organic Visits'), ...[['p1_3', '1–3'], ['p4_10', '4–10'], ['p11_20', '11–20'], ['p21_50', '21–50'], ['p51_plus', '51 and lower']].map(([key, range]) => provider('ahrefs', `discovered_${key}`, `Discovered Keywords in Positions ${range}`)), provider('ahrefs', 'discovered_keywords', 'Discovered Keywords'),
  provider('ahrefs', 'referring_domains', 'Referring Domains'), provider('ahrefs', 'domain_rating', 'Domain Rating'), provider('ahrefs', 'live_backlinks', 'Live Backlinks'), provider('ahrefs', 'all_time_backlinks', 'All-Time Backlinks'),
];

export const METRIC_BY_KEY: Record<string, MetricDef> = Object.fromEntries(
  [...METRICS, ...PROVIDER_METRICS].map((m) => [m.key, m])
);

export const METRIC_KEYS = METRICS.map((m) => m.key);

export function aggOf(key: string): 'sum' | 'avg' | 'last' {
  const def = METRIC_BY_KEY[key];
  if (!def) return 'sum';
  if (def.agg) return def.agg;
  return def.unit === 'percent' || def.unit === 'position' ? 'avg' : 'sum';
}

export function metricsInSection(section: Section): MetricDef[] {
  return METRICS.filter((m) => m.section === section);
}

/**
 * Compact catalogue handed to Claude in the system prompt.
 *
 * Pass `available` (metric key -> granularities that hold data) to tag each
 * metric with what it holds, or NO_DATA when its source is not connected.
 */
export function catalogueForPrompt(available?: Map<string, Set<string>>): string {
  // Every metric is listed, so a question about an unconnected one can be
  // recognised and reported rather than quietly answered with something else.
  return METRICS.map((m) => {
    const bits = [
      `${m.key}`,
      `"${m.label}"`,
      `section=${m.section}`,
      `source=${m.source}`,
      `unit=${m.unit}`,
      m.higherIsBetter ? 'higher_is_better' : 'lower_is_better',
    ];
    if (m.goal) bits.push(`goal=${m.goal}`);
    if (m.hasPageBreakdown) bits.push('page_breakdown');
    const grans = available?.get(m.key);
    if (grans) bits.push(`data=${[...grans].sort().join('+')}`);
    else if (available) bits.push('NO_DATA');
    else if (m.monthlyOnly) bits.push('monthly_only');
    return `- ${bits.join(' | ')} :: ${m.description}`;
  }).join('\n');
}
