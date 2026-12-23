/**
 * "High impressions but low CTR": one transparent definition, used by Ask AI and the dashboard.
 *
 * - High impressions: among the top 1% of the compared rows by impressions (at least 10 rows).
 * - Low CTR: below the average CTR of the compared rows (total clicks ÷ total impressions).
 *
 * Both thresholds are calculated from the retrieved data and shown with the result.
 * A threshold stated in the question ("CTR below 1%", "at least 10,000 impressions") replaces the default.
 */
export const HIGH_IMPRESSION_SHARE = 0.01;
const MIN_HIGH_ROWS = 10;

export type LowCtrRow = { clicks: number; impressions: number; ctr: number };
export type LowCtrCriteria = { minImpressions: number; maxCtr: number; impressionsFromQuestion: boolean; ctrFromQuestion: boolean };

/** `minImpressions` and `maxCtr` (a ratio, not a percentage) come from the question when it states them. */
export function lowCtrCriteria(rows: readonly LowCtrRow[], stated: { minImpressions?: number | null; maxCtr?: number | null } = {}): LowCtrCriteria {
  const shown = rows.filter(row => row.impressions > 0);
  const ranked = shown.map(row => row.impressions).sort((a, b) => b - a);
  const cut = Math.min(Math.max(Math.ceil(ranked.length * HIGH_IMPRESSION_SHARE), MIN_HIGH_ROWS), ranked.length);
  const clicks = shown.reduce((sum, row) => sum + row.clicks, 0);
  const impressions = shown.reduce((sum, row) => sum + row.impressions, 0);
  return {
    minImpressions: stated.minImpressions ?? ranked[cut - 1] ?? 0, maxCtr: stated.maxCtr ?? (impressions ? clicks / impressions : 0),
    impressionsFromQuestion: stated.minImpressions != null, ctrFromQuestion: stated.maxCtr != null,
  };
}

export const isHighImpressionLowCtr = (row: LowCtrRow, criteria: LowCtrCriteria) => row.impressions > 0 && row.impressions >= criteria.minImpressions && (criteria.ctrFromQuestion ? row.ctr <= criteria.maxCtr : row.ctr < criteria.maxCtr);

/** "High impressions: at least 13,825 (top 1% of keywords). Low CTR: below 1.77% (the average for these keywords)." */
export function describeLowCtrCriteria(criteria: LowCtrCriteria, noun: string) {
  const impressions = `High impressions: at least ${Math.round(criteria.minImpressions).toLocaleString('en-US')} (${criteria.impressionsFromQuestion ? 'from your question' : `top ${HIGH_IMPRESSION_SHARE * 100}% of ${noun}`}).`;
  const ctr = `Low CTR: ${criteria.ctrFromQuestion ? 'at most' : 'below'} ${(criteria.maxCtr * 100).toFixed(2)}% (${criteria.ctrFromQuestion ? 'from your question' : `the average for these ${noun}`}).`;
  return `${impressions} ${ctr}`;
}
