import { METRIC_BY_KEY } from '@/lib/metrics';
import { formatDelta, formatValue } from '@/lib/format';
import type { MetricTotal } from '@/lib/report-types';

interface Props {
  totals: MetricTotal[];
  compare: string;
  granularity: 'day' | 'week' | 'month';
}

export function KpiTiles({ totals, compare, granularity }: Props) {
  const suffix = compare === 'prev_year' ? 'YoY' : compare === 'prev_period' ? 'vs prev' : '';
  const per = granularity === 'month' ? '/mo' : granularity === 'week' ? '/wk' : '/day';

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {totals.map((total) => {
        const def = METRIC_BY_KEY[total.key];
        if (!def) return null;

        const good =
          total.pctChange === null
            ? null
            : def.higherIsBetter
              ? total.pctChange >= 0
              : total.pctChange <= 0;

        return (
          <div key={total.key} className="card p-4">
            <div className="label-mono leading-snug">{def.label}</div>

            <div className="mt-2.5 text-[28px] font-semibold leading-none tracking-tight">
              {formatValue(total.current, def.unit)}
            </div>

            {total.pctChange !== null && (
              <div className="mt-2.5">
                <span
                  className={`pill ${
                    good ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                  }`}
                >
                  {formatDelta(total.pctChange)} {suffix}
                </span>
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
              {total.previous !== null && <span>Prev: {formatValue(total.previous, def.unit)}</span>}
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
                  <div
                    className="h-full rounded-full bg-warn"
                    style={{ width: `${Math.min(100, Math.max(0, total.goalProgress))}%` }}
                  />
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
