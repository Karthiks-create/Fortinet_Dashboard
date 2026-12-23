import assert from 'node:assert/strict'
import { availableChartTypes, resolveChartType, SECTION } from '../lib/visibility'
import { previousCompleteMonth, weeklyBucketIndex } from '../components/approved/reportData'
import { previousCompleteMonth as completeMonth } from '../lib/reporting-periods'

assert.deepEqual(Object.values(SECTION), ['Key Metrics', 'Performance Overview', 'Detailed Performance', 'Insights & Recommendations'])

// Only chart types that suit the data are offered.
assert.deepEqual(availableChartTypes({ intervals: 5, hasShares: true }), ['Line', 'Area', 'Bar', 'Pie', 'Donut'])
assert.deepEqual(availableChartTypes({ intervals: 5, hasShares: false }), ['Line', 'Area', 'Bar'])
assert.deepEqual(availableChartTypes({ intervals: 1, hasShares: false }), ['Bar'], 'a single interval is not a trend')
assert.deepEqual(availableChartTypes({ intervals: 0, hasShares: false }), [])

// Line by default; a choice is kept while the report supports it.
assert.equal(resolveChartType(null, ['Line', 'Area', 'Bar', 'Pie', 'Donut']), 'Line')
assert.equal(resolveChartType('Donut', ['Line', 'Donut']), 'Donut')
assert.equal(resolveChartType('Donut', ['Line', 'Area', 'Bar']), 'Line')
assert.equal(resolveChartType(null, ['Bar']), 'Bar')
assert.equal(resolveChartType(null, ['Bar', 'Pie', 'Donut']), 'Donut')
assert.equal(resolveChartType(null, []), null)

// Weeks run Monday to Sunday, as in Ask AI: November 1, 2026 is a Sunday and forms its own partial week.
assert.equal(weeklyBucketIndex('2026-11-01', '2026-11-01'), 0)
assert.equal(weeklyBucketIndex('2026-11-01', '2026-11-02'), 1)
assert.equal(weeklyBucketIndex('2026-11-01', '2026-11-08'), 1)
assert.equal(weeklyBucketIndex('2026-11-01', '2026-11-09'), 2)

// The previous month needs final data for its last day.
assert.deepEqual(completeMonth('2026-12-20'), { start: '2026-11-01', end: '2026-11-30' })
assert.deepEqual(completeMonth('2026-11-30'), { start: '2026-11-01', end: '2026-11-30' })
assert.deepEqual(completeMonth('2026-11-29'), { start: '2026-10-01', end: '2026-10-31' })
assert.deepEqual(completeMonth('2027-01-10'), { start: '2026-12-01', end: '2026-12-31' })
assert.match(previousCompleteMonth().start, /-01$/)

console.log(JSON.stringify({ passed: true, sections: Object.values(SECTION), defaultChart: 'Line', weeks: 'Monday to Sunday' }))
