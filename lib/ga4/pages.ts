import type { Range } from '../reporting-periods';
import { runGa4Reports, type Ga4Request } from './client';
import { all } from './reports';

export type PageFigures = { sessions: number; /** Percent; null without sessions. */ rate: number | null };
const NONE: PageFigures = { sessions: 0, rate: null }; const PER_REQUEST = 50;

/** Organic Search sessions that include each of these pages, for two periods. For joining with Search Console by address. */
export async function organicPages(paths: string[], now: Range, before: Range, host: string): Promise<{ pages: Map<string, { now: PageFigures; before: PageFigures }>; withheld: boolean }> {
  const wanted = [...new Set(paths)]; const pages = new Map<string, { now: PageFigures; before: PageFigures }>(); if (!wanted.length) return { pages, withheld: false };
  const exact = (fieldName: string, value: string) => ({ filter: { fieldName, stringFilter: { matchType: 'EXACT' as const, value } } }); const requests: Ga4Request[] = [];
  for (let i = 0; i < wanted.length; i += PER_REQUEST) requests.push({ dateRanges: [{ startDate: now.start, endDate: now.end, name: 'now' }, { startDate: before.start, endDate: before.end, name: 'before' }], dimensions: ['pagePath'], metrics: ['sessions', 'engagementRate'], filter: all(exact('sessionDefaultChannelGroup', 'Organic Search'), exact('hostName', host), { filter: { fieldName: 'pagePath', inListFilter: { values: wanted.slice(i, i + PER_REQUEST), caseSensitive: true } } }), maxRows: PER_REQUEST * 2 });
  const results = await runGa4Reports(requests);
  for (const row of results.flatMap(result => result.rows)) { const [path, period] = row.dimensions; const entry = pages.get(path) ?? { now: NONE, before: NONE }; entry[period === 'before' ? 'before' : 'now'] = { sessions: row.metrics[0], rate: row.metrics[0] ? row.metrics[1] * 100 : null }; pages.set(path, entry); }
  return { pages, withheld: results.some(result => result.thresholded) };
}
