import { METRIC_BY_KEY } from '@/lib/metrics';
import { formatPeriodLabel } from '@/lib/periods';
import type { PageDelta } from '@/lib/report-types';

interface Props {
  metric: string;
  direction: 'loss' | 'gain';
  rows: PageDelta[];
  total: PageDelta | null;
  firstPeriod: string;
  lastPeriod: string;
  granularity: 'day' | 'week' | 'month';
}

export function PageTable({ metric, direction, rows, total, firstPeriod, lastPeriod, granularity }: Props) {
  const def = METRIC_BY_KEY[metric];

  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted">
        No pages recorded a {direction} for {def?.label ?? metric} in this range.
      </p>
    );
  }

  const colour = direction === 'loss' ? 'text-down' : 'text-up';
  const num = (n: number) => n.toLocaleString('en-US');

  return (
    <div className="overflow-x-auto">
      <div className="mb-2 font-mono text-[11px] text-muted">
        Top pages by {direction} · {formatPeriodLabel(firstPeriod, granularity)} →{' '}
        {formatPeriodLabel(lastPeriod, granularity)}
      </div>
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="py-2 pr-4 font-medium text-muted">Page</th>
            <th className="py-2 px-3 text-right font-medium text-muted">
              {formatPeriodLabel(firstPeriod, granularity)}
            </th>
            <th className="py-2 px-3 text-right font-medium text-muted">
              {formatPeriodLabel(lastPeriod, granularity)}
            </th>
            <th className="py-2 px-3 text-right font-medium text-muted">Change</th>
            <th className="py-2 pl-3 text-right font-medium text-muted">Change %</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.page} className="border-b border-line/60">
              <td className="max-w-[340px] truncate py-2 pr-4 font-mono text-[12px]" title={row.page}>
                {row.page}
              </td>
              <td className="py-2 px-3 text-right tabular-nums">{num(row.first)}</td>
              <td className="py-2 px-3 text-right tabular-nums">{num(row.last)}</td>
              <td className={`py-2 px-3 text-right tabular-nums font-medium ${colour}`}>
                {row.change > 0 ? '+' : ''}
                {num(row.change)}
              </td>
              <td className={`py-2 pl-3 text-right tabular-nums font-medium ${colour}`}>
                {row.changePct === null ? '—' : `${row.changePct > 0 ? '+' : ''}${row.changePct.toFixed(0)}%`}
              </td>
            </tr>
          ))}
          {total && (
            <tr className="border-t-2 border-ink/15 font-semibold">
              <td className="py-2 pr-4">Total</td>
              <td className="py-2 px-3 text-right tabular-nums">{num(total.first)}</td>
              <td className="py-2 px-3 text-right tabular-nums">{num(total.last)}</td>
              <td className={`py-2 px-3 text-right tabular-nums ${colour}`}>
                {total.change > 0 ? '+' : ''}
                {num(total.change)}
              </td>
              <td className={`py-2 pl-3 text-right tabular-nums ${colour}`}>
                {total.changePct === null ? '—' : `${total.changePct > 0 ? '+' : ''}${total.changePct.toFixed(0)}%`}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
