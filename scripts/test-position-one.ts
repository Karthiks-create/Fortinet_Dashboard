import './no-local-data';
import assert from 'node:assert/strict';
import { buildKeywordsReport } from '../components/approved/liveBindings';
import { datasetSheet, reportDatasets } from '../components/approved/DetailedPerformance';
import { keyMetrics, type Filters } from '../components/approved/reportData';
import { rankingSummary } from '../lib/gsc-timeline';
import { describeFilters, interpretQuestion, passesFilters } from '../lib/query-intent';
import { addPosition, countPositions, cumulativeCount, exclusiveFromCumulative, noCounts, positionRangeText, RANK_GROUPS, rankGroupOf, semrushGroups, TOP_100_GROUPS, withinPositions } from '../lib/ranking-metrics';

/** Exclusive ranking groups: every limit, fractions, conversion, samples, and one calculation for reports, files and Ask AI. */
const range = (position: unknown) => RANK_GROUPS[rankGroupOf(position)]?.range ?? null;

// Limits and fractions
const EXPECTED: [number, string][] = [[1, '1'], [1.0001, '2-3'], [1.4, '2-3'], [2, '2-3'], [3, '2-3'], [3.01, '4-10'], [3.9, '4-10'], [10, '4-10'], [10.01, '11-20'], [20, '11-20'], [20.5, '21-50'], [50, '21-50'], [50.1, '51-100'], [100, '51-100'], [100.1, '>100'], [340, '>100']];
for (const [position, group] of EXPECTED) assert.equal(range(position), group, String(position));
// Not available is no group, and never position 1 or above 100
for (const missing of [null, undefined, 0, -1, 0.5, Number.NaN, Infinity, '1', '']) assert.equal(range(missing), null, String(missing));
const mixed = countPositions([1, 1.4, null, 0, 120]); assert.deepEqual(mixed, { rows: 5, groups: [1, 1, 0, 0, 0, 0, 1] });
const step = noCounts(); addPosition(step, 7); assert.deepEqual(step, { rows: 1, groups: [0, 0, 1, 0, 0, 0, 0] });

// Each keyword in exactly one group, and every range filter agrees with the groups
const positions = Array.from({ length: 4000 }, (_, index) => 1 + (index * 0.037) % 130); const all = countPositions(positions);
assert.equal(all.groups.reduce((sum, value) => sum + value, 0), positions.length);
RANK_GROUPS.slice(0, 6).forEach((group, index) => { const from = index ? RANK_GROUPS[index - 1].max + 1 : 1; assert.equal(positions.filter(value => withinPositions(value, from, group.max)).length, all.groups[index], group.label); });
for (const limit of [1, 3, 10, 20, 50, 100] as const) assert.equal(cumulativeCount(all.groups, limit), positions.filter(value => value <= limit).length, `top ${limit}`);
assert.equal(withinPositions(null, 1, 10), false); assert.equal(withinPositions(null, null, null), true); assert.equal(withinPositions(2.6, 2.5, null), true);
assert.deepEqual([positionRangeText(1, 10), positionRangeText(4, 10), positionRangeText(1, 1), positionRangeText(51, null)], ['1–10 (cumulative)', '4–10', '1', '51 and lower']);

// Cumulative to exclusive, with the example of the requirements
const exclusive = exclusiveFromCumulative({ top1: 100, top3: 300, top10: 800, top20: 1500, top50: 3000, top100: 5000 });
assert.deepEqual(exclusive, { p1: 100, p1_3: 300, p2_3: 200, p4_10: 500, p11_20: 700, p21_50: 1500, p51_100: 2000 });
assert.equal(exclusive.p1! + exclusive.p2_3! + exclusive.p4_10! + exclusive.p11_20! + exclusive.p21_50! + exclusive.p51_100!, 5000);
assert.deepEqual(exclusiveFromCumulative({ top3: 300, top10: 800 }), { p1: null, p1_3: 300, p2_3: null, p4_10: 500, p11_20: null, p21_50: null, p51_100: null }, 'a missing threshold is not guessed');
assert.equal(exclusiveFromCumulative({ top3: 300, top20: 1500 }).p11_20, null); assert.equal(exclusiveFromCumulative({ top3: 900, top10: 800 }).p4_10, null, 'contradicting counts');

// Semrush: the whole website only, without a separate position 1, and nothing when a part is missing
const domain = { positions_1_3: 10, positions_4_10: '20', positions_11_20: 30, positions_21_30: 1, positions_31_40: 2, positions_41_50: 3, positions_51_60: 1, positions_61_70: 1, positions_71_80: 1, positions_81_90: 1, positions_91_100: 1 };
assert.deepEqual(semrushGroups(domain).map(item => [item.label, item.value]), [['Positions 1–3', 10], ['Positions 4–10', 20], ['Positions 11–20', 30], ['Positions 21–50', 6], ['Positions 51–100', 5]]);
assert.equal(semrushGroups({ ...domain, positions_31_40: undefined })[3].value, null); assert.deepEqual(semrushGroups(undefined).map(item => item.value), [null, null, null, null, null]);

// Standard Reports: cards, trend, change, chart and file, from the same counts
const filters: Filters = { start: '2026-11-01', end: '2026-11-30', grain: 'Weekly' }; const totals = { date: '', clicks: 9, impressions: 90, ctr: 0.1, position: 5 };
const queries = [1, 1, 1.4, 3, 6, 10, 15, 40, 80, 130].map((position, index) => ({ query: `k${index}`, clicks: 1, impressions: 10, ctr: 0.1, position }));
const intervals = [{ start: '2026-11-01', end: '2026-11-01', ...rankingSummary(queries), coverage: { rows: 10, pages: 1, truncated: false } }, { start: '2026-11-02', end: '2026-11-08', ...rankingSummary(queries.slice(1)), coverage: { rows: 9, pages: 1, truncated: false } }];
const answer = { totals, trend: [{ ...totals, date: '2026-11-01' }], queries, pages: [], fetchedAt: '2026-12-21T00:00:00Z', keywordTimeline: { grain: 'Weekly' as const, truncated: false, intervals } };
const report = buildKeywordsReport(answer, { ...answer, queries: queries.slice(2) }, filters, '2026-10-01', 'October 2026');
const LABELS = ['Position 1', 'Positions 2–3', 'Positions 4–10', 'Positions 11–20', 'Positions 21–50', 'Positions 51–100'];
assert.deepEqual(keyMetrics(report).map(item => item.metric.label), LABELS); assert.deepEqual(report.totals, [2, 2, 2, 1, 1, 1]); assert.deepEqual(report.previous, [0, 2, 2, 1, 1, 1]);
assert.deepEqual(report.bands!.map(item => [item.name, item.value]), [...LABELS.map((label, index) => [label, report.totals[index]]), ['Positions above 100', 1]]); assert.equal(report.bands!.reduce((sum, item) => sum + item.value, 0), queries.length);
assert.deepEqual(report.now.map(entry => entry.values), [[2, 2, 2, 1, 1, 1], [1, 2, 2, 1, 1, 1]], 'the trend has a value for every group, position 1 included'); assert.equal(report.timelineBands![1].bands[0].value, 1);
const sheet = datasetSheet(reportDatasets(report, filters)[0]); assert.deepEqual(sheet.rows.find(row => row.includes('Position 1'))?.slice(-6), LABELS); assert(!/Top \d/.test(JSON.stringify([report.metrics, report.bands, sheet.rows])));
assert(report.notices!.some(text => /not exact tracked rankings/.test(text))); assert.deepEqual(TOP_100_GROUPS.map(item => item.label), LABELS);

// Ask AI: the same groups for a distribution; a threshold is counted on its own and called cumulative
const ask = (question: string) => interpretQuestion(question, { finalizedThrough: '2026-12-27', prior: null });
for (const question of ['Show the ranking distribution for last month', 'What is our keyword position distribution in November 2026?', 'Show ranking buckets for last month']) { const intent = ask(question); assert.equal(intent.answerKind, 'distribution', question); assert.equal(intent.filters.positionMax, null); assert.equal(intent.entity, 'keywords'); }
const top = ask('How many keywords rank in the top 10 last month?'); assert.equal(top.answerKind, 'distribution'); assert.deepEqual([top.filters.positionMin, top.filters.positionMax], [1, 10]); assert(describeFilters(top.filters).some(text => /1–10 \(cumulative\)/.test(text)));
const kept = queries.filter(row => passesFilters({ ...row } as never, top.filters)); assert.equal(kept.length, cumulativeCount(countPositions(queries.map(row => row.position)).groups, 10)); assert.equal(kept.length, report.totals[0] + report.totals[1] + report.totals[2]);
const band = ask('Show keywords in positions 4-10 last month'); assert.equal(queries.filter(row => passesFilters({ ...row } as never, band.filters)).length, report.totals[2], 'the same limits as the card'); assert(describeFilters(band.filters).some(text => /4–10$/.test(text)));
const one = ask('How many keywords are in position 1 last month?'); assert.equal(queries.filter(row => passesFilters({ ...row } as never, one.filters)).length, report.totals[0]);
console.log('Ranking groups: all checks passed');
