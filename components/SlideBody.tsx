'use client';

import { InsightCards } from './slides/InsightCards';
import { KpiTiles } from './slides/KpiTiles';
import { PageTable } from './slides/PageTable';
import { TrendChart } from './slides/TrendChart';
import { CompareBars } from './slides/CompareBars';
import { ShareChart } from './slides/ShareChart';
import { DataTable } from './slides/DataTable';
import { METRIC_BY_KEY } from '@/lib/metrics';
import type { ResolvedDeck, ResolvedSlide } from '@/lib/report-types';

export const COMPARE_SHORT: Record<string, string> = {
  none: 'no comparison',
  prev_period: 'Previous period',
  prev_year: 'Same period last year',
};

/** Provenance chip on charts, so a reader knows where the numbers came from. */
export function sourceOf(metricKeys: string[]): string | undefined {
  const sources = [...new Set(metricKeys.map((k) => METRIC_BY_KEY[k]?.source).filter(Boolean))];
  if (sources.length !== 1) return undefined;
  const names: Record<string, string> = {
    ga4: 'Google Analytics',
    gsc: 'Search Console',
    semrush: 'Semrush',
    bing: 'Bing Webmaster',
    ahrefs: 'Ahrefs',
    internal: 'Internal',
  };
  return names[sources[0] as string];
}

/**
 * Renders one slide's content. Shared by the scrolling report and the
 * presentation, so a change to a slide type shows up in both.
 */
export function SlideBody({
  slide,
  deck,
  chartHeight,
}: {
  slide: ResolvedSlide;
  deck: ResolvedDeck;
  chartHeight?: number;
}) {
  switch (slide.type) {
    case 'insights':
      return <InsightCards insights={slide.insights} />;

    case 'kpi_tiles':
      return (
        <KpiTiles totals={slide.totals} compare={deck.compare} granularity={deck.granularity} compareLabel={deck.comparisonLabel} />
      );

    case 'trend_chart':
      return (
        <TrendChart
          metrics={slide.metrics}
          series={slide.series}
          chart={slide.chart}
          indexed={slide.indexed}
          granularity={deck.granularity}
          source={sourceOf(slide.metrics)}
          height={chartHeight}
        />
      );

    case 'page_table':
      return (
        <PageTable
          metric={slide.metric}
          direction={slide.direction}
          rows={slide.rows}
          total={slide.total}
          firstPeriod={slide.firstPeriod}
          lastPeriod={slide.lastPeriod}
          granularity={deck.granularity}
        />
      );

    case 'share_chart':
      return <ShareChart chart={slide.chart} rows={slide.rows} valueLabel={slide.valueLabel} unit={slide.unit} note={slide.note} />;

    case 'data_table':
      return <DataTable columns={slide.columns} rows={slide.rows} totalRows={slide.totalRows} note={slide.note} caption={slide.title} />;

    case 'compare_bars':
      return <CompareBars totals={slide.totals} compareLabel={deck.comparisonLabel ? 'Previous' : COMPARE_SHORT[deck.compare]} />;
  }
}
