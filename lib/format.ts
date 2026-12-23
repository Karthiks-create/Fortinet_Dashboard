import type { Unit } from './metrics';

export function compact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '')}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

export function formatValue(n: number | null | undefined, unit: Unit): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  switch (unit) {
    case 'percent':
      return `${n.toFixed(2)}%`;
    case 'position':
      return n.toFixed(2);
    case 'currency':
      return `$${compact(n)}`;
    default:
      return compact(n);
  }
}

export function formatDelta(pct: number | null): string {
  if (pct === null || Number.isNaN(pct)) return '—';
  const arrow = pct >= 0 ? '▲' : '▼';
  return `${arrow} ${Math.abs(pct).toFixed(1)}%`;
}

export function pctChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return ((current - previous) / previous) * 100;
}

/** Full-precision value for tooltips and audits; display rounding never hides it. */
export function formatExact(n: number | null | undefined, unit: Unit): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  switch (unit) {
    case 'percent':
      return `${Number(n.toFixed(4))}%`;
    case 'position':
      return String(Number(n.toFixed(4)));
    case 'currency':
      return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
    default:
      return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  }
}

export type ChangeDescription = { text: string; good: boolean | null; title: string };

/**
 * Describes current vs previous in the metric's own terms:
 * - position: absolute positions, "worse" when the number rises (lower is better);
 * - percent (ratios such as CTR): percentage points;
 * - counts and currency: relative % change.
 */
export function describeChange(unit: Unit, higherIsBetter: boolean, current: number | null, previous: number | null): ChangeDescription | null {
  if (current === null || previous === null || !Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const title = `Current ${formatExact(current, unit)} · previous ${formatExact(previous, unit)}`;
  if (unit === 'position') {
    const delta = current - previous;
    const shown = Math.abs(delta).toFixed(2);
    if (shown === '0.00') return { text: 'No change (0.00 positions)', good: null, title };
    const worse = delta > 0;
    return { text: `${shown} position${shown === '1.00' ? '' : 's'} ${worse ? 'worse' : 'better'}`, good: !worse, title };
  }
  if (unit === 'percent') {
    const delta = current - previous;
    const shown = Math.abs(delta).toFixed(2);
    if (shown === '0.00') return { text: 'No change (0.00 pp)', good: null, title };
    return { text: `${delta > 0 ? '▲' : '▼'} ${shown} pp`, good: higherIsBetter ? delta > 0 : delta < 0, title };
  }
  const pct = pctChange(current, previous);
  if (pct === null) return null;
  if (Math.abs(pct).toFixed(1) === '0.0') return { text: 'No change (0.0%)', good: null, title };
  return { text: formatDelta(pct), good: higherIsBetter ? pct > 0 : pct < 0, title };
}
