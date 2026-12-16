import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'
import { ReportContents } from '../components/approved/ApprovedDashboard'
import { searchMetrics, type Filters, type Report } from '../components/approved/reportData'
import { visibilityOptions, type VisibilityOption } from '../lib/visibility'

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

const filters: Filters = { start: '2026-11-01', end: '2026-11-30', grain: 'Monthly', semrushSnapshot: 'historical' }
const report: Report = {
  kind: 'Search Metrics',
  metrics: searchMetrics,
  totals: [100, 1000, 10, 4],
  previous: [90, 900, 10, 4.5],
  now: [
    { date: '2026-11-01', values: [40, 400, 10, 4] },
    { date: '2026-11-30', values: [60, 600, 10, 4] },
  ],
  before: [
    { date: '2026-10-01', values: [35, 350, 10, 4.5] },
    { date: '2026-10-31', values: [55, 550, 10, 4.5] },
  ],
  rows: [{ name: 'fortinet.com', url: 'https://fortinet.com', values: [100, 1000, 10, 4] }],
  insights: [{ title: 'Coverage', text: 'Synthetic fixture for rendering only.' }],
  disclaimer: 'Google Search Console · finalized data',
  tableTitle: 'Observed landing-page performance',
}
const keywordReport: Report = {
  ...report,
  kind: 'Keywords',
  bands: [
    { name: 'Positions 1–3', value: 3, color: '#17796a' },
    { name: 'Positions 4–10', value: 4, color: '#20cbb9' },
  ],
  tableTitle: 'Observed query performance',
}

function render(visibility: VisibilityOption[], sourceReport = report) {
  return renderToStaticMarkup(<ReportContents report={sourceReport} filters={filters} onFilters={() => undefined} format="Graph" fileName="visibility-test" visibility={visibility} sourceLabel="GSC" />)
}

const everything = render([...visibilityOptions])
assert(everything.includes('data-visualization="kpi-cards"'), 'Everything should render KPI cards')
for (const type of ['Line Chart', 'Bar Chart', 'Area Chart']) assert(everything.includes(`data-visualization-type="${type}"`), `Everything should render ${type}`)
for (const type of ['Horizontal Bar Chart', 'Vertical Bar Chart', 'Pie Chart', 'Doughnut Chart']) {
  // Search Metrics has no keyword distribution; this confirms unsupported formats are not fabricated.
  assert(!everything.includes(`data-visualization-type="${type}"`), `Search Metrics should not render ${type}`)
}
assert((everything.match(/data-visualization="table"/g) ?? []).length >= 2, 'Everything should render both applicable tables')
assert(everything.includes('data-visualization="insights"'), 'Everything should render insights')

const lineOnly = render(['Line Charts'])
assert(lineOnly.includes('data-visualization-type="Line Chart"') && !lineOnly.includes('data-visualization-type="Bar Chart"'), 'Line-only visibility should render only line charts')
const multiple = render(['Line Charts', 'Bar Charts', 'Area Charts'])
for (const type of ['Line Chart', 'Bar Chart', 'Area Chart']) assert(multiple.includes(`data-visualization-type="${type}"`), `Multiple selection should render ${type}`)
const tablesOnly = render(['Tables'])
assert((tablesOnly.match(/data-visualization="table"/g) ?? []).length >= 2 && !tablesOnly.includes('data-visualization-type="Line Chart"'), 'Tables-only visibility should render tables without charts')
const none = render([])
assert(none.includes('No visualizations selected.'), 'Empty visibility should render an explanatory state')

const singlePoint = render(['Line Charts'], { ...report, now: [report.now[0]], before: [report.before[0]] })
assert(singlePoint.includes('data-visualization-type="Line Chart"') && singlePoint.includes('One aggregated interval'), 'Single-period data should still render a chart and explain the limitation')
const empty = render(['Line Charts'], { ...report, now: [], before: [] })
assert(empty.includes('No observations are available'), 'Empty data should render a clear explanation')

const keywordEverything = render([...visibilityOptions], keywordReport)
for (const type of ['Horizontal Bar Chart', 'Vertical Bar Chart', 'Pie Chart', 'Doughnut Chart']) {
  assert(keywordEverything.includes(`data-visualization-type="${type}"`), `Keyword reports should render ${type}`)
}

console.log(JSON.stringify({ passed: true, tested: ['everything', 'line-only', 'multiple-charts', 'tables-only', 'none', 'single-period', 'empty-data', 'keyword-distributions'] }))
