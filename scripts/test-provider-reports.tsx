/** GA4 and Ahrefs reports in the dashboard components: sections, sources, notes and exported files. Offline, invented data. */
import './no-local-data';
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'
import { ReportContents } from '../components/approved/ApprovedDashboard'
import { datasetSheet, fileIntro, reportDatasets } from '../components/approved/DetailedPerformance'
import { shareViews } from '../components/approved/PerformanceOverview'
import { ga4Grain, providerUrl, toReport } from '../components/approved/providerBindings'
import { hasGrains, type Filters } from '../components/approved/reportData'
import { liveSources, reportPages } from '../components/approved/reportNavigation'
import { aggregateReport, chartBuckets } from '../components/approved/reportTimeline'
import { AHREFS_REPORT_IDS, buildAhrefsReport } from '../lib/ahrefs/reports'
import { buildGa4Report, GA4_REPORT_IDS } from '../lib/ga4/reports'
import type { ReportPayload } from '../lib/provider-report'
import { startFakeGa4 } from './fake-ga4'

let passed = 0; let failures = 0
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`) } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`) } }
const range = { start: '2026-11-01', end: '2026-11-30' }; const filters: Filters = { ...range, grain: 'Weekly' }
const page = (id: string) => reportPages.find(item => item.page.id === id)!.page
const html = (payload: ReportPayload, applied = filters) => renderToStaticMarkup(<ReportContents report={toReport(payload)} filters={applied} onFilters={() => undefined} fileName="test" />)

async function main() {
  const fake = await startFakeGa4(); Object.assign(process.env, { GA4_CLIENT_ID: 'a', GA4_CLIENT_SECRET: 'b', GA4_REFRESH_TOKEN: 'c', GA4_PROPERTY_ID: '1', GA4_TEST_BASE_URL: fake.url, AHREFS_SYNTHETIC_DATA: 'true' }); delete process.env.VERCEL
  const ga4 = Object.fromEntries(await Promise.all(GA4_REPORT_IDS.map(async id => [id, await buildGa4Report({ report: id, range, grain: 'Weekly', compare: 'previous', filters: {} })]))) as Record<string, ReportPayload>
  const ahrefs = Object.fromEntries(await Promise.all(AHREFS_REPORT_IDS.map(async id => [id, await buildAhrefsReport({ report: id, range, device: 'desktop' })]))) as Record<string, ReportPayload>

  await test('Every report has the four sections, its cards, a chart and tables', () => { for (const [id, payload] of Object.entries({ ...ga4, ...ahrefs })) { const out = html(payload); for (const title of ['Key Metrics', 'Performance Overview', 'Detailed Performance', 'Insights &amp; Recommendations']) assert(out.includes(title), `${id}: ${title}`); assert.equal((out.match(/data-metric-card/g) ?? []).length, payload.metrics.filter(item => !item.shownIn).length, id); assert(/data-chart=/.test(out), `${id} chart`); assert(!/NaN|undefined|Infinity/.test(out), `${id} has no broken values`) } })
  await test('Sources: nothing changes while a provider is off; pages offer only sources that have a report', () => {
    const off = { ga4: false, ahrefs: false }; const on = { ga4: true, ahrefs: true }; assert.deepEqual(liveSources(page('direct-traffic'), off), []); assert.deepEqual(liveSources(page('organic-traffic'), off), ['GSC', 'Semrush']); assert.deepEqual(liveSources(page('organic-traffic'), on), ['GA4', 'GSC', 'Ahrefs', 'Semrush']); assert.deepEqual(liveSources(page('primary-keywords'), on), ['Ahrefs']); assert.deepEqual(liveSources(page('articles-primary'), on), []); assert.deepEqual(liveSources(page('conversion'), { ga4: true, ahrefs: false }), ['GA4']); assert.deepEqual(liveSources(page('share-of-voice'), on), ['Ahrefs']); assert.deepEqual(liveSources(page('mentions-visibility'), on), [])
    assert.equal(reportPages.length, 23, 'no navigation entries were added'); assert.equal(new Set(reportPages.flatMap(item => item.page.ahrefs ?? [])).size, AHREFS_REPORT_IDS.length); assert.equal(new Set(reportPages.flatMap(item => item.page.ga4 ?? [])).size, GA4_REPORT_IDS.length)
  })
  await test('Requests carry the dates, interval, comparison and filters of the page', () => {
    const options = { compare: 'year' as const, country: 'India', device: 'mobile' as const, excludeChat: true, channel: 'Direct', event: 'click', category: 'sase' }; const url = new URL(providerUrl(page('llm-traffic'), 'GA4', { ...filters, options })!, 'http://x').searchParams; assert.equal(url.get('compare'), 'year'); assert.equal(url.get('country'), 'India'); assert.equal(url.get('excludeChat'), '1'); assert.equal(url.get('channel'), null, 'the report has its own channel')
    assert.equal(new URL(providerUrl(page('conversion'), 'GA4', { ...filters, options })!, 'http://x').searchParams.get('event'), 'click'); assert.equal(new URL(providerUrl(page('cyberglossary-category'), 'Ahrefs', { ...filters, options })!, 'http://x').searchParams.get('category'), 'sase'); assert.equal(providerUrl(page('organic-traffic'), 'GSC', filters), null); assert.equal(ga4Grain({ start: '2024-01-01', end: '2026-06-01', grain: 'Weekly' }), 'Monthly')
  })
  await test('Intervals: weekly users are shown as measured, partial weeks are marked; snapshots are never partial', () => { const report = toReport(ga4.organic); assert(hasGrains(report)); const points = aggregateReport(report, 'Weekly', range); assert.deepEqual(points.map(point => point.current[1]), ga4.organic.now.map(point => point.values[1])); assert.equal(points[0].days, 1); assert(chartBuckets(points).omitted.length > 0); const tracked = toReport(ahrefs.overall); assert(!hasGrains(tracked)); assert(aggregateReport(tracked, 'Monthly', range).every(point => point.days === point.span)) })
  await test('Shares name what they count', () => { assert.deepEqual(shareViews(toReport(ga4.llm)).map(view => [view.label, view.unit]), [['Platforms', 'Sessions'], ['Devices', 'Sessions'], ['Countries', 'Sessions']]); assert.deepEqual(shareViews(toReport(ahrefs.citation)).map(view => [view.label, view.unit]), [['AI platforms', 'Answers']]); assert.equal(shareViews(toReport(ahrefs.overall))[0].label, 'Best placements') })
  await test('Zero: "0" is shown as a value and compared, a missing value as a dash', () => { const out = html(ga4.conversion); assert(/Unchanged from 0</.test(out)); const report = toReport({ ...ga4.organic, totals: ga4.organic.totals.map(() => null) }); assert(renderToStaticMarkup(<ReportContents report={report} filters={filters} onFilters={() => undefined} fileName="t" />).includes('—')) })
  await test('Exports: exact values, all rows, source, dates and every note', () => {
    for (const payload of [...Object.values(ga4), ...Object.values(ahrefs)]) {
      const report = toReport(payload); const intro = fileIntro(report, filters, 'Title').join('\n'); assert(intro.includes(payload.disclaimer)); for (const note of payload.notices) assert(intro.includes(note)); if (payload.asOf) assert(intro.includes(`Figures for: ${payload.asOf}`))
      const datasets = reportDatasets(report, filters); assert.deepEqual(datasets.filter(item => !item.byDate).map(item => item.tab), payload.tables.map(item => item.tab))
      payload.tables.forEach((table, index) => { const dataset = datasets.filter(item => !item.byDate)[index]; const [header, ...rows] = datasetSheet(dataset).rows; assert.equal(rows.length, table.rows.length); const offset = table.noteLabel ? 2 : 1; if (table.note) assert(datasetSheet(dataset).intro!.includes(`Note: ${table.note}`)); if (table.noteLabel) assert.equal(header[1], table.noteLabel); rows.forEach((row, at) => { assert.equal(row[0], table.rows[at].name); assert.deepEqual(row.slice(offset, offset + table.metrics.length).map(value => typeof value === 'number' && Number.isNaN(value) ? null : value), table.rows[at].values) }) })
    }
  })
  await fake.close(); console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1
}
void main()
