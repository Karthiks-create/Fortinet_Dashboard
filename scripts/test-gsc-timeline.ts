import assert from 'node:assert/strict';
import { intervalRanges, rankingSummary } from '../lib/gsc-timeline';

const monthly = intervalRanges('2026-11-01', '2026-11-30', 'Monthly');
assert.deepEqual(monthly.ranges, [{ start: '2026-11-01', end: '2026-11-30' }]);
assert.equal(monthly.truncated, false);

const quarterly = intervalRanges('2026-01-01', '2026-12-31', 'Quarterly');
assert.equal(quarterly.ranges.length, 4);
assert.equal(quarterly.ranges[3].end, '2026-12-31');

const summary = rankingSummary([
  { keys: ['a'], position: 2 },
  { keys: ['b'], position: 7 },
  { keys: ['c'], position: 15 },
  { keys: ['d'], position: 45 },
  { keys: ['e'], position: 75 },
  { keys: ['f'], position: 120 },
]);
assert.deepEqual(summary.positionBuckets, { positions1to3: 1, positions4to10: 1, positions11to20: 1, positions21to50: 1, positions51to100: 1, above100: 1 });
assert.deepEqual([summary.observedKeywords, summary.top3, summary.top10, summary.top20, summary.top50, summary.top100], [6, 1, 2, 3, 4, 5]);
console.log(JSON.stringify({ passed: true, monthlyIntervals: monthly.ranges.length, quarterlyIntervals: quarterly.ranges.length, mutuallyExclusiveBuckets: true }));
