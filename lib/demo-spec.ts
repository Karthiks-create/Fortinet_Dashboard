import type { DeckSpec } from './deck-spec';

/**
 * A worked example used by the "See a sample deck" button, so a fresh clone
 * renders something real before ANTHROPIC_API_KEY is set. It is an ordinary
 * DeckSpec — exactly what Claude returns from a question.
 */
export function demoSpec(
  bounds: { from: string; to: string } | null,
  available?: Map<string, Set<string>>
): DeckSpec {
  const candidates = [trafficDeck(bounds), semrushDeck(bounds)];
  if (!available) return candidates[0];

  // Keep only metrics with monthly data, drop slides left empty, then pick
  // whichever template the stored data covers best.
  const fitted = candidates.map((spec) => {
    const has = (k: string) => available.get(k)?.has('month') ?? false;
    const slides = spec.slides
      .map((slide) => {
        if ('metrics' in slide) return { ...slide, metrics: slide.metrics.filter(has) };
        return has(slide.metric) ? slide : null;
      })
      .filter((s): s is DeckSpec['slides'][number] => !!s && (!('metrics' in s) || s.metrics.length > 0));
    return { ...spec, slides };
  });
  fitted.sort((a, b) => b.slides.length - a.slides.length);
  return fitted[0].slides.length ? fitted[0] : candidates[0];
}

function lastSixMonths(bounds: { from: string; to: string } | null) {
  const to = bounds?.to ?? new Date().toISOString().slice(0, 10);
  const end = new Date(`${to}T00:00:00Z`);
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 5, 1));
  return { from: start.toISOString().slice(0, 10), to };
}

/** Semrush-only deck, for when GA4 / GSC are not connected yet. */
function semrushDeck(bounds: { from: string; to: string } | null): DeckSpec {
  return {
    title: 'Search Visibility — last 6 months',
    subtitle: 'Sample deck from Semrush. Ask a question above to build your own.',
    range: lastSixMonths(bounds),
    granularity: 'month',
    compare: 'prev_period',
    slides: [
      {
        type: 'insights',
        title: 'Key Insights',
        metrics: ['overall_keywords_semrush', 'keywords_top10', 'google_aio_citations', 'semrush_organic_traffic'],
      },
      {
        type: 'kpi_tiles',
        title: 'Keyword Visibility',
        metrics: ['overall_keywords_semrush', 'keywords_top3', 'keywords_top10', 'semrush_organic_traffic'],
      },
      {
        type: 'trend_chart',
        title: 'Ranking Keywords',
        metrics: ['overall_keywords_semrush'],
        chart: 'line',
        indexed: false,
      },
      {
        type: 'trend_chart',
        title: 'Top 3 vs Top 10 Keywords',
        metrics: ['keywords_top3', 'keywords_top10'],
        chart: 'line',
        indexed: false,
      },
      {
        type: 'kpi_tiles',
        title: 'Google AI Overviews',
        metrics: ['google_aio_citations', 'google_aio_keywords', 'google_aio_coverage'],
      },
      {
        type: 'kpi_tiles',
        title: 'Backlink Profile',
        metrics: ['backlinks', 'referring_domains', 'authority_score'],
      },
    ],
  };
}

function trafficDeck(bounds: { from: string; to: string } | null): DeckSpec {
  return {
    title: 'Organic Performance — last 6 months',
    subtitle: 'Sample deck. Ask a question above to build your own.',
    range: lastSixMonths(bounds),
    granularity: 'month',
    compare: 'prev_period',
    slides: [
      {
        type: 'insights',
        title: 'Key Insights',
        metrics: ['non_branded_organic', 'organic_traffic', 'cyberglossary_organic', 'llm_traffic'],
      },
      {
        type: 'kpi_tiles',
        title: 'Traffic Overview',
        metrics: ['overall_traffic', 'organic_traffic', 'non_branded_organic', 'branded_organic', 'cyberglossary_organic', 'blog_organic'],
      },
      {
        type: 'trend_chart',
        title: 'Organic Traffic Trend',
        subtitle: 'Organic sessions and the non-branded subset.',
        metrics: ['organic_traffic', 'non_branded_organic', 'products_organic', 'international_organic'],
        chart: 'line',
        indexed: false,
      },
      {
        type: 'trend_chart',
        title: 'LLM Referrals vs Organic',
        subtitle: 'Indexed to the first period so both fit one axis.',
        metrics: ['llm_traffic', 'organic_traffic'],
        chart: 'line',
        indexed: true,
      },
      {
        type: 'page_table',
        title: 'Top Pages by Organic Traffic Loss',
        metric: 'organic_traffic',
        direction: 'loss',
        limit: 10,
      },
    ],
  };
}
