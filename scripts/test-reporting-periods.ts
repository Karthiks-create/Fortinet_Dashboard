/** Natural-language reporting periods: explicit ranges, relative periods and comparisons. Offline. */
import assert from 'node:assert/strict';
import { interpretQuestion } from '../lib/query-intent';
import { resolveComparison } from '../lib/reporting-periods';

const finalizedThrough = '2026-12-19';
type Case = [question: string, period: string, comparison: string | null, prior?: string];
const dates = (range: { start: string; end: string }) => `${range.start}..${range.end}`;
const range = (text: string) => { const [start, end] = text.split('..'); return { start, end }; };

const groups: Record<string, Case[]> = {
  'explicit month ranges': [
    ['September to November compared with the previous period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['September to November 2026 compared with the previous period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['Compare September to November 2026 with the previous period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['Compare performance from September through November against the prior period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['Sep–Nov 2026 vs previous period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['September 2026 - November 2026 versus the preceding period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['Compare clicks between September and November with the previous period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['Clicks from September to November 2026', '2026-09-01..2026-11-30', null],
    ['Top 10 September to November keywords', '2026-09-01..2026-11-30', null],
    ['October and November clicks', '2026-10-01..2026-11-30', null],
    ['Clicks from November to January compared with the previous period', '2025-11-01..2026-01-31', '2025-08-01..2025-10-31'],
    ['Clicks from November 2025 to January 2026', '2025-11-01..2026-01-31', null],
    ['Clicks from December 2025 to February vs the previous period', '2025-12-01..2026-02-28', '2025-09-01..2025-11-30'],
    ['Clicks from September 5 to November 10, 2026', '2026-09-05..2026-11-10', null],
    ['Clicks from 5 September to 10 November 2026', '2026-09-05..2026-11-10', null],
    ['Clicks November 1-15 2026', '2026-11-01..2026-11-15', null],
    ['Compare desktop and mobile clicks from September to November 2026', '2026-09-01..2026-11-30', '*'],
  ],
  'ranges compared with a named period': [
    ['September to November 2026 compared with last year', '2026-09-01..2026-11-30', '2025-09-01..2025-11-30'],
    ['September to November 2026 vs the same period one year earlier', '2026-09-01..2026-11-30', '2025-09-01..2025-11-30'],
    ['September to November 2026 compared with 2025', '2026-09-01..2026-11-30', '2025-09-01..2025-11-30'],
    ['September to November vs June to August', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['September to November vs September to November 2025', '2026-09-01..2026-11-30', '2025-09-01..2025-11-30'],
    ['September to November compared with August', '2026-09-01..2026-11-30', '2026-08-01..2026-08-31'],
    ['September to November compared with the previous three months', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['November compared with the previous 3 months', '2026-11-01..2026-11-30', '2026-08-01..2026-10-31'],
    ['Q3 2026 vs Q2 2026', '2026-07-01..2026-09-30', '2026-04-01..2026-06-30'],
    ['Q3 2026 compared with Q3 2025', '2026-07-01..2026-09-30', '2025-07-01..2025-09-30'],
  ],
  'relative periods': [
    ['Last three months compared with the previous period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['Compare the last three months with the previous three months', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31'],
    ['Last 12 complete calendar months', '2025-12-01..2026-11-30', null],
    ['Last month vs the month before', '2026-11-01..2026-11-30', '2026-10-01..2026-10-31'],
    ['Last 30 days compared with the previous period', '2026-11-20..2026-12-19', '2026-10-21..2026-11-19'],
    ['Last 30 days vs the previous 30 days', '2026-11-20..2026-12-19', '2026-10-21..2026-11-19'],
    ['Show clicks', '2026-11-01..2026-11-30', null],
  ],
  'calendar-month comparisons': [
    ['How did November 2026 compare with the previous period?', '2026-11-01..2026-11-30', '2026-10-01..2026-10-31'],
    ['November compared with the previous month', '2026-11-01..2026-11-30', '2026-10-01..2026-10-31'],
    ['Compare October to November', '2026-11-01..2026-11-30', '2026-10-01..2026-10-31'],
    ['Compare October and November 2026', '2026-11-01..2026-11-30', '2026-10-01..2026-10-31'],
    ['October vs November 2025', '2025-11-01..2025-11-30', '2025-10-01..2025-10-31'],
    ['November vs November 2025', '2026-11-01..2026-11-30', '2025-11-01..2025-11-30'],
    ['December vs January 2026', '2026-01-01..2026-01-31', '2025-12-01..2025-12-31'],
    ['November 2026 vs September 2026', '2026-11-01..2026-11-30', '2026-09-01..2026-09-30'],
    ['November year over year', '2026-11-01..2026-11-30', '2025-11-01..2025-11-30'],
  ],
  'equivalent-length comparisons': [
    ['November 2026 compared with the previous period of equal length', '2026-11-01..2026-11-30', '2026-10-02..2026-10-31'],
    ['November 2026 compared with the previous equivalent-length period', '2026-11-01..2026-11-30', '2026-10-02..2026-10-31'],
    ['November 2026 vs the previous 30 days', '2026-11-01..2026-11-30', '2026-10-02..2026-10-31'],
    ['September to November 2026 compared with the previous period of the same length', '2026-09-01..2026-11-30', '2026-06-02..2026-08-31'],
    ['September 5 to November 10 2026 compared with the previous period', '2026-09-05..2026-11-10', '2026-06-30..2026-09-04'],
  ],
  'follow-up questions': [
    ['Compare that with October', '2026-11-01..2026-11-30', '2026-10-01..2026-10-31', '2026-11-01..2026-11-30'],
    ['Compare that with June to August', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31', '2026-09-01..2026-11-30'],
    ['Compare that with the previous period', '2026-09-01..2026-11-30', '2026-06-01..2026-08-31', '2026-09-01..2026-11-30'],
  ],
};

let failed = 0; let total = 0;
for (const [name, cases] of Object.entries(groups)) {
  const problems: string[] = [];
  for (const [question, period, comparison, prior] of cases) {
    total += 1;
    const intent = interpretQuestion(question, { finalizedThrough, prior: prior ? { range: range(prior), intent: null } : null });
    const resolved = intent.comparison.requested && intent.comparison.kind ? resolveComparison(intent.period.range, intent.comparison.kind, intent.comparison.custom) : null;
    const actual = resolved ? dates(resolved.range) : null;
    try { assert.equal(dates(intent.period.range), period, 'period'); if (comparison !== '*') assert.equal(actual, comparison, 'comparison'); }
    catch { failed += 1; problems.push(`    "${question}": got ${dates(intent.period.range)} vs ${actual}; expected ${period} vs ${comparison}`); }
  }
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} (${cases.length})`); problems.forEach(line => console.log(line));
}
console.log(`${total - failed}/${total} questions resolved correctly`);
if (failed) process.exit(1);
