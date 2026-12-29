import './no-local-data';
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'
import { ReportContents } from '../components/approved/ApprovedDashboard'
import { reportDatasets } from '../components/approved/DetailedPerformance'
import { shareViews } from '../components/approved/PerformanceOverview'
import { aggregateReport, chartBuckets } from '../components/approved/reportTimeline'
import { display, searchMetrics, type Entry, type Filters, type Report } from '../components/approved/reportData'

const filters: Filters = { start: '2026-11-01', end: '2026-11-30', grain: 'Weekly', semrushSnapshot: 'historical' }
const days = (month: string, count: number): Entry[] => Array.from({ length: count }, (_, i) => ({ date: `2026-${month}-${String(i + 1).padStart(2, '0')}`, values: [10 + i, 100, 10 + i, 4] }))
const breakdown = searchMetrics
const report: Report = {
  kind: 'Search Metrics', metrics: searchMetrics, totals: [735, 3000, 24.5, 4.256], previous: [700, 3100, 22.58, 4.5], previousLabel: 'October 2026',
  now: days('11', 30), before: days('10', 31),
  rows: Array.from({ length: 60 }, (_, i) => ({ name: `keyword ${i + 1}`, url: `https://www.fortinet.com/${i + 1}`, values: [100 - i, 1000, 10, 4.256] })),
  tableMetrics: searchMetrics, supplementalTables: [
    { title: 'Search performance by device', metrics: breakdown, rows: [{ name: 'Desktop', url: '', values: [500, 2000, 25, 4] }, { name: 'Mobile', url: '', values: [235, 1000, 23.5, 5] }] },
    { title: 'Search performance by country', metrics: breakdown, rows: Array.from({ length: 8 }, (_, i) => ({ name: `Country ${i}`, url: '', values: [80 - i, 100, 10, 4] })) },
  ],
  insights: [{ title: 'Coverage', text: 'Synthetic fixture for rendering only.' }],
  disclaimer: 'Google Search Console · finalized data', tableTitle: 'Keyword-level search performance',
}
const render = (source = report) => renderToStaticMarkup(<ReportContents report={source} filters={filters} onFilters={() => undefined} fileName="sections-test" />)
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length

const html = render()
const sections = [...html.matchAll(/aria-expanded="(true|false)"[^>]*><span[^>]*><span>([^<]+)<\/span>/g)].map(match => `${match[2]}=${match[1]}`)
assert.deepEqual(sections, ['Key Metrics=true', 'Search Performance Overview=true', 'Detailed Performance=true', 'Insights &amp; Recommendations=false'])
assert.equal(count(html, /data-metric-card/g), report.metrics.length, 'one card per metric')
assert.equal(count(html, /aria-label="Chart legend"/g), 0, 'the metric buttons are the legend')
assert.equal(count(html, /KPI Cards|Line Charts|Area Charts|Bar Charts|Pie Charts|Donut Charts/g), 0, 'no separate section per chart type')
assert.deepEqual([...html.matchAll(/data-chart="(\w+)"/g)].map(match => match[1]), ['Line'], 'one chart, line by default')
assert.deepEqual([...html.matchAll(/role="radio" aria-checked="(true|false)"/g)].map(match => match[1]), ['true', 'false', 'false', 'false', 'false'], 'five chart types, one chosen')
assert.equal(count(html, /<table/g), 1, 'one table at a time')
assert.deepEqual([...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map(match => match[1]), ['Performance', 'Keywords', 'Devices', 'Countries'])
assert.equal(count(html, /<th scope="row"/g), 10, 'ten rows by default')
assert.match(html, /of 60</, 'the number of rows is stated')
assert.ok(html.includes('0.24 positions better') && html.includes('4.26'), 'position with two decimals and in its own terms')
assert.equal(display(4.256, searchMetrics[3]), '4.26')
assert.ok(!html.includes('Synthetic fixture'), 'collapsed insights are not rendered')

// Weeks run Monday to Sunday; partial weeks are kept in the table and left out of the chart.
const weeks = aggregateReport(report, 'Weekly', filters)
assert.deepEqual(weeks.map(week => [week.date, week.days, week.span]), [['2026-11-01', 1, 7], ['2026-11-02', 7, 7], ['2026-11-09', 7, 7], ['2026-11-16', 7, 7], ['2026-11-23', 7, 7], ['2026-11-30', 1, 7]])
assert.equal(weeks.reduce((sum, week) => sum + week.current[0], 0), report.now.reduce((sum, day) => sum + day.values[0], 0), 'every click is in exactly one week')
assert.equal(chartBuckets(weeks).points.length, 4)
assert.equal(aggregateReport(report, 'Monthly', filters)[0].prior[0], report.before.reduce((sum, day) => sum + day.values[0], 0), 'the comparison month is complete')

// Pie and donut need parts of a whole.
const shares = shareViews(report)
assert.deepEqual(shares.map(share => share.label), ['Devices', 'Countries'])
assert.equal(shares[1].bands.length, 6); assert.equal(shares[1].bands.reduce((sum, band) => sum + band.value, 0), 80 + 79 + 78 + 77 + 76 + 75 + 74 + 73, 'the rest is grouped, nothing is dropped')
assert.ok(!render({ ...report, supplementalTables: undefined }).includes('>Donut<'), 'no pie or donut without a breakdown')

const keywords: Report = { ...report, kind: 'Keywords', keywordRows: report.rows, bands: [{ name: 'Positions 1–3', value: 3, color: '#17796a' }], supplementalTables: undefined }
assert.equal(shareViews(keywords)[0].label, 'Ranking positions')
assert.deepEqual(reportDatasets(keywords, filters).map(dataset => dataset.tab), ['Performance', 'Keywords'])

console.log(JSON.stringify({ passed: true, sections, tabs: 4, rowsShown: 10 }))
