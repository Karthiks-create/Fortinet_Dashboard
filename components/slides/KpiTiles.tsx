import { METRIC_BY_KEY } from '@/lib/metrics';
import { describeChange, formatExact, formatValue } from '@/lib/format';
import type { MetricTotal } from '@/lib/report-types';

interface Props {
  totals: MetricTotal[];
  compare: string;
  granularity: 'day' | 'week' | 'month';
  /** Full comparison-period label, e.g. "previous equivalent-length period, Oct 2–31, 2026 (30 days)". */
  compareLabel?: string;
}

/**
 * KPI cards. Change is described in each metric's own terms (counts: %;
 * rates: percentage points; average position: positions better/worse, where
 * lower is better). Exact values are available on hover.
 */
export function KpiTiles({ totals, compare, granularity, compareLabel }: Props) {
  const suffix = compare === 'prev_year' ? 'YoY' : compare === 'prev_period' ? 'vs prev' : '';
  const per = granularity === 'month' ? '/mo' : granularity === 'week' ? '/wk' : '/day';

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {totals.map((total) => {
        const def = METRIC_BY_KEY[total.key];
        if (!def) return null;
        const change = describeChange(def.unit, def.higherIsBetter, total.current, total.previous);
        const tone = change?.good === null || change === null ? 'bg-canvas text-muted' : change.good ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700';

        return (
          <div key={total.key} className="card p-4" data-kpi={total.key}>
            <div className="label-mono leading-snug">{def.label}</div>

            <div className="mt-2.5 text-[28px] font-semibold leading-none tracking-tight" title={`Exact: ${formatExact(total.current, def.unit)}`}>
              {formatValue(total.current, def.unit)}
            </div>

            {change && (
              <div className="mt-2.5">
                <span className={`pill ${tone}`} title={`${change.title}${compareLabel ? ` (${compareLabel})` : ''}`} data-change-good={change.good === null ? 'neutral' : String(change.good)}>
                  {change.text} {def.unit === 'position' ? '' : suffix}
                </span>
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
              {total.previous !== null && <span title={`Exact: ${formatExact(total.previous, def.unit)}`}>Prev: {formatValue(total.previous, def.unit)}</span>}
              {def.unit === 'position' && <span>Lower is better</span>}
              {total.goal && (
                <span className="text-warn">
                  Goal: {formatValue(total.goal, def.unit)}
                  {per}
                </span>
              )}
            </div>

            {total.goalProgress !== null && (
              <div className="mt-2">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                  <div className="h-full rounded-full bg-warn" style={{ width: `${Math.min(100, Math.max(0, total.goalProgress))}%` }} />
                </div>
                <div className="mt-1 font-mono text-[10px] text-muted">
                  {formatValue(total.perPeriod, def.unit)}{per} · {total.goalProgress.toFixed(0)}% of goal
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
