import { METRIC_BY_KEY } from '@/lib/metrics';
import { describeChange, formatExact, formatValue } from '@/lib/format';
import type { MetricTotal } from '@/lib/report-types';
import { CHART_COLORS } from './types';

/**
 * Current vs comparison window, one row per metric. Each row is scaled to its
 * own maximum so metrics of different magnitude stay readable — the numbers
 * are printed beside every bar, so nothing depends on bar length alone.
 */
export function CompareBars({ totals, compareLabel }: { totals: MetricTotal[]; compareLabel: string }) {
  return (
    <div className="space-y-5">
      {totals.map((total, i) => {
        const def = METRIC_BY_KEY[total.key];
        if (!def || total.current === null) return null;

        const max = Math.max(total.current, total.previous ?? 0) || 1;
        const colour = CHART_COLORS[i % CHART_COLORS.length];

        const rows = [
          { name: 'Current', value: total.current, fill: colour, opacity: 1 },
          { name: compareLabel, value: total.previous, fill: colour, opacity: 0.32 },
        ];

        return (
          <div key={total.key}>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <span className="text-sm font-medium">{def.label}{def.unit === 'position' && <span className="ml-2 font-mono text-[10px] text-muted">lower is better</span>}</span>
              {(() => {
                const change = describeChange(def.unit, def.higherIsBetter, total.current, total.previous);
                if (!change) return null;
                return (
                  <span title={change.title} className={`font-mono text-xs ${change.good === null ? 'text-muted' : change.good ? 'text-up' : 'text-down'}`}>
                    {change.text}
                  </span>
                );
              })()}
            </div>

            <div className="space-y-1.5">
              {rows.map((row) =>
                row.value === null ? null : (
                  <div key={row.name} className="flex items-center gap-3">
                    <span className="w-28 shrink-0 truncate font-mono text-[10px] uppercase tracking-wide text-muted">
                      {row.name}
                    </span>
                    <div className="h-5 flex-1 overflow-hidden rounded-[4px] bg-canvas">
                      <div
                        className="h-full rounded-[4px]"
                        style={{
                          width: `${Math.max(1, (row.value / max) * 100)}%`,
                          background: row.fill,
                          opacity: row.opacity,
                        }}
                      />
                    </div>
                    <span className="w-20 shrink-0 text-right font-mono text-xs tabular-nums" title={`Exact: ${formatExact(row.value, def.unit)}`}>
                      {formatValue(row.value, def.unit)}
                    </span>
                  </div>
                )
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
