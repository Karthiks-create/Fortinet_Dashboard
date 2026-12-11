import type { Unit } from './metrics';

export function compact(n: number): string {
  const abs = Math.abs(n);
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
      return n.toFixed(1);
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
