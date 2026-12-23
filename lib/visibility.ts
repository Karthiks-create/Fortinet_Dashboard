/** Section names, used in the dashboard, in Ask AI and in exports. */
export const SECTION = {
  metrics: 'Key Metrics',
  overview: 'Performance Overview',
  details: 'Detailed Performance',
  insights: 'Insights & Recommendations',
} as const;

export const chartTypes = ['Line', 'Area', 'Bar', 'Pie', 'Donut'] as const;
export type ChartType = typeof chartTypes[number];

/**
 * Chart types that say something true about the data: line, area and bar need values over time (one
 * interval is only a bar); pie and donut need parts of a whole.
 */
export function availableChartTypes({ intervals, hasShares }: { intervals: number; hasShares: boolean }): ChartType[] {
  return [
    ...(intervals > 1 ? ['Line', 'Area', 'Bar'] as const : intervals === 1 ? ['Bar'] as const : []),
    ...(hasShares ? ['Pie', 'Donut'] as const : []),
  ];
}

/** Line for values over time; for a single snapshot its composition says more than one bar. A chosen type is kept while it is available. */
export function resolveChartType(chosen: ChartType | null, available: readonly ChartType[]): ChartType | null {
  if (chosen && available.includes(chosen)) return chosen;
  return available.includes('Line') ? 'Line' : available.includes('Donut') ? 'Donut' : available[0] ?? null;
}
