import { formatRange } from './reporting-periods';

/**
 * Deterministic trend descriptions for full Monday–Sunday weeks, so the AI
 * never has to characterise a trend in its own words.
 *
 * Method (documented, no materiality threshold):
 * - Direction: consecutive full weeks are compared at the precision shown to
 *   users (clicks and impressions: whole numbers; CTR in % and average position:
 *   2 decimals). Any difference at that precision is a rise or fall; an equal
 *   rounded value is "unchanged". No other threshold is applied.
 * - Range: the lowest and highest full-week values.
 * - Weekday/weekend: within each full week, whether every weekday (Mon–Fri)
 *   had more clicks than either weekend day (Sat, Sun).
 * Partial weeks are excluded from all three because they cover fewer days.
 */
export const TREND_METHOD = 'Directions compare consecutive full periods (full Monday–Sunday weeks, or full calendar months for multi-month ranges) at the precision shown to users (clicks and impressions: whole numbers; CTR and average position: 2 decimals). No materiality threshold is applied: any difference at that precision counts as a rise or fall, equal rounded values count as unchanged. Ranges are the lowest and highest full-period values. Weekday/weekend comparisons use full periods only. Partial weeks and partial months are excluded from all of these.';

export type PeriodKind = 'week' | 'month';
const NOUN: Record<PeriodKind, { step: string; full: string }> = { week: { step: 'week-over-week', full: 'full weeks' }, month: { step: 'month-over-month', full: 'full months' } };
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
/** "Nov 2–8" for a week, "Nov 2026" for a calendar month. */
export function periodLabel(period: { first: string; last: string }, kind: PeriodKind) {
  return kind === 'month' ? MONTH_FMT.format(new Date(`${period.first}T00:00:00Z`)) : formatRange({ start: period.first, end: period.last }).replace(/, \d{4}$/, '');
}

export type TrendMetric = 'clicks' | 'impressions' | 'ctr' | 'position';
export const TREND_METRICS: TrendMetric[] = ['clicks', 'impressions', 'ctr', 'position'];
export const DISPLAY_DECIMALS: Record<TrendMetric, number> = { clicks: 0, impressions: 0, ctr: 2, position: 2 };

type WeekLike = { weekStart: string; first: string; last: string; days: number; complete: boolean; clicks: number; impressions: number; ctr: number; position: number };
type DayLike = { date: string; clicks: number };

export const metricValue = (metric: TrendMetric, row: { clicks: number; impressions: number; ctr: number; position: number }) => (metric === 'ctr' ? row.ctr * 100 : row[metric]);

export type Direction = 'up' | 'down' | 'same';
export function stepDirections(values: readonly number[], decimals: number): Direction[] {
  const rounded = values.map(value => Number(value.toFixed(decimals)));
  return rounded.slice(1).map((value, index) => (value > rounded[index] ? 'up' : value < rounded[index] ? 'down' : 'same'));
}

/** e.g. "fell in each of the 3 week-over-week steps between full weeks (Nov 2–8 to Nov 23–29)". */
export function describePattern(metric: TrendMetric, directions: readonly Direction[], span: string, kind: PeriodKind = 'week') {
  const total = directions.length;
  const up = directions.filter(d => d === 'up').length; const down = directions.filter(d => d === 'down').length; const same = total - up - down;
  // For average position a higher number is a worse ranking.
  const rise = metric === 'position' ? 'worsened (position number rose)' : 'rose';
  const fall = metric === 'position' ? 'improved (position number fell)' : 'fell';
  const steps = `${total} ${NOUN[kind].step} step${total === 1 ? '' : 's'} between ${NOUN[kind].full} (${span})`;
  if (up === total) return `${rise} in ${total === 1 ? 'the' : 'each of the'} ${steps}`;
  if (down === total) return `${fall} in ${total === 1 ? 'the' : 'each of the'} ${steps}`;
  if (same === total) return `was unchanged at the displayed precision in ${total === 1 ? 'the' : 'each of the'} ${steps}`;
  const parts = [up ? `${rise} in ${up}` : '', down ? `${fall} in ${down}` : '', same ? `was unchanged in ${same}` : ''].filter(Boolean);
  return `${parts.join(', ')} of the ${steps}`;
}

export type MetricTrendFacts = { metric: TrendMetric; pattern: string; directions: Direction[]; lowest: WeekLike; highest: WeekLike };
export type TrendFacts = { span: { start: string; end: string; label: string }; metrics: MetricTrendFacts[]; weekdayWeekend: { weeks: number; weeksWeekdaysAbove: number; text: string; weekdayAvg: number; weekendAvg: number } | null };

export function trendFacts(weeks: readonly WeekLike[], days: readonly DayLike[], kind: PeriodKind = 'week'): TrendFacts | null {
  const weekLabel = (period: WeekLike) => periodLabel(period, kind);
  const full = weeks.filter(week => week.complete);
  if (full.length < 2) return null;
  const span = { start: full[0].first, end: full[full.length - 1].last, label: `${weekLabel(full[0])} to ${weekLabel(full[full.length - 1])}` };
  const metrics = TREND_METRICS.map(metric => {
    const values = full.map(week => metricValue(metric, week));
    const lowest = full[values.indexOf(Math.min(...values))]; const highest = full[values.indexOf(Math.max(...values))];
    const directions = stepDirections(values, DISPLAY_DECIMALS[metric]);
    return { metric, directions, pattern: describePattern(metric, directions, span.label, kind), lowest, highest };
  });
  const weekday = (date: string) => { const day = new Date(`${date}T00:00:00Z`).getUTCDay(); return day >= 1 && day <= 5; };
  const inFull = days.filter(day => full.some(week => day.date >= week.first && day.date <= week.last));
  let weekdayWeekend: TrendFacts['weekdayWeekend'] = null;
  const weekdays = inFull.filter(day => weekday(day.date)); const weekends = inFull.filter(day => !weekday(day.date));
  if (weekdays.length && weekends.length) {
    const above = full.filter(week => {
      const own = inFull.filter(day => day.date >= week.first && day.date <= week.last);
      const wd = own.filter(day => weekday(day.date)).map(day => day.clicks); const we = own.filter(day => !weekday(day.date)).map(day => day.clicks);
      return wd.length && we.length && Math.min(...wd) > Math.max(...we);
    }).length;
    weekdayWeekend = {
      weeks: full.length, weeksWeekdaysAbove: above,
      text: `were higher on every weekday (Mon–Fri) than on either weekend day in ${above} of ${full.length} ${NOUN[kind].full} (${span.label})`,
      weekdayAvg: weekdays.reduce((sum, day) => sum + day.clicks, 0) / weekdays.length,
      weekendAvg: weekends.reduce((sum, day) => sum + day.clicks, 0) / weekends.length,
    };
  }
  return { span, metrics, weekdayWeekend };
}
