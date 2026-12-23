import { buildSearchMetricsReport, buildTrafficReport } from '../components/approved/liveBindings';
import { precedingRange } from '../lib/reporting-periods';
import type { Filters } from '../components/approved/reportData';

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const filters: Filters = { start: '2026-11-01', end: '2026-11-30', grain: 'Weekly' };
const current = {
  totals: { date: '', clicks: 120, impressions: 1200, ctr: 0.1, position: 8 },
  trend: [{ date: '2026-11-01', clicks: 40, impressions: 400, ctr: 0.1, position: 8 }],
  queries: [
    { query: 'low ctr', clicks: 4, impressions: 500, ctr: 0.008, position: 12 },
    { query: 'high ctr', clicks: 50, impressions: 100, ctr: 0.5, position: 2 },
  ],
  pages: [
    { page: 'https://fortinet.com/gaining', clicks: 80, impressions: 800, ctr: 0.1, position: 5 },
    { page: 'https://fortinet.com/losing', clicks: 40, impressions: 400, ctr: 0.1, position: 10 },
  ],
  queryPages: [],
  devices: [{ device: 'MOBILE', clicks: 70, impressions: 700, ctr: 0.1, position: 8 }],
  countries: [{ country: 'USA', clicks: 100, impressions: 1000, ctr: 0.1, position: 8 }],
  fetchedAt: '2026-12-21T00:00:00.000Z',
  coverage: { truncated: false },
};
const previous = { ...current, totals: { ...current.totals, clicks: 100 }, pages: current.pages.map(row => ({ ...row, clicks: row.page.includes('gaining') ? 40 : 50 })) };

const traffic = buildTrafficReport(current, previous, filters, '2026-10-01', 'October 2026');
assert(traffic.kind === 'Traffic', 'Organic Traffic should use the Traffic report configuration.');
assert(traffic.metrics[0]?.label === 'Organic Search Clicks', 'Organic Traffic KPI should be clicks, not sessions.');
assert(traffic.tableTitle === 'Top organic landing pages by clicks', 'Organic Traffic should prioritize landing pages.');
assert(traffic.supplementalTables?.some(table => table.title === 'Pages gaining clicks'), 'Organic Traffic should expose page click gains.');
assert(traffic.supplementalTables?.some(table => table.title === 'Pages losing clicks'), 'Organic Traffic should expose page click losses.');
assert(traffic.supplementalTables?.some(table => table.title === 'Organic clicks by device'), 'Organic Traffic should expose device performance.');

assert(traffic.insights[0].text.includes('100 in October 2026.'), 'The comparison period should be named.');
assert(JSON.stringify(precedingRange({ start: '2026-11-01', end: '2026-11-30' })) === JSON.stringify({ start: '2026-10-01', end: '2026-10-31' }), 'A calendar month compares with the complete previous calendar month.');
assert(JSON.stringify(precedingRange({ start: '2026-11-10', end: '2026-11-16' })) === JSON.stringify({ start: '2026-11-03', end: '2026-11-09' }), 'Other ranges compare with the same number of days.');

const search = buildSearchMetricsReport(current, previous, filters, '2026-10-02');
assert(search.kind === 'Search Metrics', 'Search Metrics should use the search metrics configuration.');
assert(search.metrics.length === 4 && search.tableTitle === 'Keyword-level search performance', 'Search Metrics should expose clicks, impressions, CTR and position by query.');
assert(search.rows[0]?.name === 'low ctr', 'Search Metrics should render query-level rows.');
assert(/below-average CTR \(9\.00%\): low ctr\./.test(search.insights[1].text), `Low-CTR insight should state its rule and list only high-impression, below-average rows (${search.insights[1].text}).`);
assert(search.insights.some(item => item.title === 'CTR opportunities'), 'Search Metrics should expose low-CTR opportunities.');
assert(!search.insights.concat(traffic.insights).some(item => /connector|GSC response|not returned/i.test(item.text)), 'Insights should not describe how the data was retrieved.');

console.log(JSON.stringify({ passed: true, trafficKpis: traffic.metrics.map(metric => metric.label), searchKpis: search.metrics.map(metric => metric.label), trafficTables: traffic.supplementalTables?.map(table => table.title) }));
