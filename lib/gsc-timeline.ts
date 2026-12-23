import { mondayOf } from './reporting-periods';

export type GscTimelineRow = { keys?: string[]; position?: number };
export type TimelineGrain = 'Daily' | 'Weekly' | 'Monthly' | 'Quarterly' | 'Yearly';

function addDays(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function intervalRanges(start: string, end: string, grain: TimelineGrain) {
  const result: Array<{ start: string; end: string }> = [];
  let cursor = start;
  const maxIntervals = grain === 'Daily' ? 31 : grain === 'Weekly' ? 27 : grain === 'Monthly' ? 24 : grain === 'Quarterly' ? 12 : 5;
  while (cursor <= end && result.length < maxIntervals) {
    const date = new Date(`${cursor}T00:00:00Z`);
    let next: string;
    if (grain === 'Daily') next = addDays(cursor, 1);
    else if (grain === 'Weekly') next = addDays(mondayOf(cursor), 7); // Monday to Sunday; a midweek start gives a partial first week
    else if (grain === 'Monthly') next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
    else if (grain === 'Quarterly') next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - (date.getUTCMonth() % 3) + 3, 1)).toISOString().slice(0, 10);
    else next = new Date(Date.UTC(date.getUTCFullYear() + 1, 0, 1)).toISOString().slice(0, 10);
    const intervalEnd = addDays(next, -1) < end ? addDays(next, -1) : end;
    result.push({ start: cursor, end: intervalEnd });
    cursor = addDays(intervalEnd, 1);
  }
  return { ranges: result, truncated: cursor <= end };
}

export function rankingSummary(rows: GscTimelineRow[]) {
  const valid = rows.filter(row => Number.isFinite(row.position) && (row.position ?? 0) > 0);
  const top = (limit: number) => valid.filter(row => (row.position ?? 0) <= limit).length;
  return {
    observedKeywords: rows.length,
    top3: top(3),
    top10: top(10),
    top20: top(20),
    top50: top(50),
    top100: top(100),
    positionBuckets: {
      positions1to3: valid.filter(row => (row.position ?? 0) <= 3).length,
      positions4to10: valid.filter(row => (row.position ?? 0) > 3 && (row.position ?? 0) <= 10).length,
      positions11to20: valid.filter(row => (row.position ?? 0) > 10 && (row.position ?? 0) <= 20).length,
      positions21to50: valid.filter(row => (row.position ?? 0) > 20 && (row.position ?? 0) <= 50).length,
      positions51to100: valid.filter(row => (row.position ?? 0) > 50 && (row.position ?? 0) <= 100).length,
      above100: valid.filter(row => (row.position ?? 0) > 100).length,
    },
  };
}
