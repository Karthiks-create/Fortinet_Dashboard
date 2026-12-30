/** Counting positions in Google's answer gives the same as reading every row. Offline, invented data. */
import assert from 'node:assert/strict'
import { addCounts, scanPositions } from '../lib/gsc-scan'
import { countPositions } from '../lib/ranking-metrics'
import { rankingSummary, summaryOfCounts } from '../lib/gsc-timeline'

const bytes = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))
const names = ['proxy', 'say "hi"', ',"position":3}', '{"keys":["x"]}', 'back\\slash', 'fortios sürüm', '防火墙', '"rows"']
const rows = Array.from({ length: 5000 }, (_, i) => ({ keys: [`${names[i % names.length]} ${i}`], clicks: 5000 - i, impressions: 9000, ctr: 0.1, position: [1, 1.5, 3, 3.01, 10, 10.4, 20, 21, 50, 50.5, 100, 100.2, 0, 1e-7, 340][i % 15] }))
const counts = scanPositions(bytes({ rows, responseAggregationType: 'byProperty' }))!
assert.deepEqual(counts, countPositions(rows.map(row => row.position)))
assert.deepEqual(summaryOfCounts(counts), rankingSummary(rows)); assert.equal(counts.groups[0], rows.filter(row => row.position === 1).length)
assert.deepEqual(addCounts([scanPositions(bytes({ rows: rows.slice(0, 1700) }))!, scanPositions(bytes({ rows: rows.slice(1700) }))!]), counts)
assert.equal(scanPositions(bytes({ responseAggregationType: 'byProperty' }))!.rows, 0, 'no rows is an answer')
for (const unexpected of [JSON.stringify({ rows }, null, 1), '{"rows":[{"keys":["a"],"clicks":1}]}', '{"rows":[{"keys":["a"],"position":"x"}]}']) assert.equal(scanPositions(bytes(unexpected)), null, 'anything unexpected is read the usual way')
console.log('GSC scan: all checks passed')
