/** The Data source menu: sources per page, filters on switching, data status, permissions and exports. Offline, invented data. */
import './no-local-data';
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'
import { DataStatusControl, SyntheticBanner } from '../components/approved/DataStatusControl'
import { datasetSheet, fileIntro, filePeriod, reportDatasets } from '../components/approved/DetailedPerformance'
import { answerUpdated, sourceNotes } from '../lib/provider-deck'
import { buildKeywordsReport, buildSearchMetricsReport, buildTrafficReport, comparablePeriod, firstDayNote, gscStatus, isEmptyPeriod, semrushDates, semrushDay, semrushStatus } from '../components/approved/liveBindings'
import { shareViews } from '../components/approved/PerformanceOverview'
import { providerUrl, toProblem, toReport } from '../components/approved/providerBindings'
import { POSITION_NOTE } from '../lib/ranking-metrics'
import { display, keyMetrics, searchMetrics, type Filters } from '../components/approved/reportData'
import { liveSources, reportPages, selectSource, sourceOptions } from '../components/approved/reportNavigation'
import { refreshChoices } from '../components/approved/refreshChoices'
import { adaptFilters, shortenedNote, withinSource } from '../components/approved/sourceFilters'
import { buildAhrefsReport, AHREFS_REPORT_IDS } from '../lib/ahrefs/reports'
import { fetchJsonCached, invalidateCachedJson, ReportRequestError } from '../lib/client-response-cache'
import { statusLines, updatedText, type DataOrigin, type DataStatus, updatedOn } from '../lib/data-status'
import type { ReportPayload } from '../lib/provider-report'

const environment = process.env as Record<string, string | undefined>
let passed = 0; let failures = 0
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`) } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`) } }
const page = (id: string) => reportPages.find(item => item.page.id === id)!.page
const range = { start: '2026-11-01', end: '2026-11-30' }; const filters: Filters = { ...range, grain: 'Weekly' }
const off = { ga4: false, ahrefs: false }; const real = { ga4: true, ahrefs: false }; const preview = { ga4: true, ahrefs: true, ahrefsPreview: true }

/** Words about how the dashboard works inside, which no reader should meet. */
const TECHNICAL = /\b(?:cached?|snapshots?|stored|API|connector|export limit|row limit|request limit|provisional|switched off|not retrieved)\b/i
const UTC = { timeZone: 'UTC' }

async function main() {
  for (const name of Object.keys(environment)) if (/^(?:GA4_|AHREFS_|SEMRUSH_|DATA_REFRESH|SHARED_STORAGE)/.test(name)) delete environment[name]

  await test('Sources per page: only providers that have a report for it', () => {
    const expected: Record<string, string[]> = {
      'overall-keywords': ['GSC', 'Ahrefs', 'Semrush'], 'keyword-ranking-insights': ['GSC', 'Ahrefs', 'Semrush'], 'primary-keywords': ['GSC', 'Ahrefs'], 'cyberglossary-keywords': ['GSC', 'Ahrefs'], 'cyberglossary-primary': ['GSC', 'Ahrefs'], 'cyberglossary-category': ['GSC', 'Ahrefs'], 'articles-primary': ['GSC'],
      'organic-traffic': ['GA4', 'GSC', 'Ahrefs', 'Semrush'], 'direct-traffic': ['GA4'], 'search-metrics': ['GSC', 'GA4', 'Ahrefs', 'Semrush'], 'google-aio': ['Ahrefs'], 'google-aio-competitions': ['Ahrefs'], 'llm-traffic': ['GA4'], citation: ['Ahrefs'], 'share-of-voice': ['Ahrefs'], 'new-content': ['Ahrefs'], conversion: ['GA4'], backlinks: ['Ahrefs'],
    }
    for (const { page: item } of reportPages) { assert.deepEqual(sourceOptions(item, preview).map(option => option.source), expected[item.id] ?? [], item.id); for (const { source } of sourceOptions(item, preview)) if (source === 'GA4' || source === 'Ahrefs') assert(providerUrl(item, source, filters), `${item.id} ${source} has a request`) }
  })
  await test('Defaults: GA4 for Organic Traffic; invented or forbidden data never replaces a real source', () => {
    assert.equal(selectSource(page('organic-traffic'), real), 'GA4'); assert.equal(selectSource(page('organic-traffic'), off), 'GSC'); assert.equal(selectSource(page('organic-traffic'), { ga4: false, ahrefs: true, ahrefsPreview: true }), 'GSC'); assert.equal(selectSource(page('search-metrics'), preview), 'GSC'); assert.equal(selectSource(page('direct-traffic'), real), 'GA4'); assert.equal(selectSource(page('organic-traffic'), real, 'Semrush'), 'Semrush'); assert.equal(selectSource(page('mentions-visibility'), real), undefined)
  })
  await test('Ahrefs without permission: listed on every page that has a report, never live', () => {
    for (const { page: item } of reportPages.filter(entry => entry.page.ahrefs)) { assert.equal(sourceOptions(item, real).find(option => option.source === 'Ahrefs')!.state, 'permission', item.id); assert(!liveSources(item, real).includes('Ahrefs')) }
    assert.equal(sourceOptions(page('backlinks'), preview)[0].state, 'preview'); assert.equal(sourceOptions(page('direct-traffic'), off)[0].state, 'off')
  })
  await test('Cyberglossary reports use Search Console without Ahrefs; primary reports wait for the approved list', () => {
    for (const id of ['cyberglossary-keywords', 'cyberglossary-category']) assert.equal(selectSource(page(id), off), 'GSC', id)
    for (const id of ['primary-keywords', 'cyberglossary-primary', 'articles-primary']) { const state = (providers: Parameters<typeof sourceOptions>[1]) => sourceOptions(page(id), providers).find(option => option.source === 'GSC')!.state; assert.equal(state(off), 'list', id); assert.equal(state({ ...off, primaryKeywords: true }), 'ready'); assert.equal(selectSource(page(id), off), 'GSC'); assert.equal(selectSource(page(id), { ...off, primaryKeywords: true }), 'GSC') }
  })
  await test('Category filter: kept between Search Console and Ahrefs on its page, removed elsewhere', () => {
    const chosen: Filters = { ...filters, options: { category: 'sase' } }; const item = page('cyberglossary-category'); assert.deepEqual(adaptFilters(chosen, item, 'GSC', true), { filters: chosen, removed: [] }); assert.deepEqual(adaptFilters(chosen, item, 'Ahrefs', true).removed, []); assert.deepEqual(adaptFilters(chosen, page('cyberglossary-keywords'), 'GSC', false).removed, ['Category (sase)']); assert.deepEqual(adaptFilters({ ...filters, options: { device: 'mobile' } }, item, 'GSC', true).removed, ['Device (mobile)'])
  })
  await test('Refresh menu: stored, fresh and paid are separate; paid only opens the confirmation; nothing else mentions a cost', () => {
    const ids = (source: Parameters<typeof refreshChoices>[0], id: string, server = {}) => refreshChoices(source, page(id), server).map(choice => choice.id)
    assert.deepEqual(ids('GSC', 'search-metrics'), ['stored', 'fresh']); assert.deepEqual(ids('GA4', 'organic-traffic'), ['stored', 'fresh']); assert.deepEqual(ids('Semrush', 'overall-keywords'), ['stored', 'paid']); assert.deepEqual(ids('Ahrefs', 'cyberglossary-keywords'), ['stored'], 'what is not possible is not listed'); assert.deepEqual(ids('Ahrefs', 'cyberglossary-keywords', { ahrefsLive: true }), ['stored', 'fresh']); assert.deepEqual(ids('Ahrefs', 'backlinks', { ahrefsLive: true }), ['stored', 'paid']); assert.deepEqual(ids('Ahrefs', 'overall-keywords', { ahrefsLive: true }), ['stored', 'fresh', 'paid']); assert.deepEqual(ids('Ahrefs', 'google-aio-competitions', { ahrefsLive: true }), ['stored', 'fresh']); assert.deepEqual(ids('Ahrefs', 'share-of-voice', { ahrefsLive: true }), ['stored', 'fresh']); assert.deepEqual(ids('Ahrefs', 'new-content', { ahrefsLive: true }), ['stored', 'paid']); assert.deepEqual(ids('Ahrefs', 'backlinks', { preview: true, ahrefsLive: true }), ['stored'])
    for (const { page: item } of reportPages) for (const source of item.sources ?? []) for (const choice of refreshChoices(source, item, { ahrefsLive: true })) { assert.equal(choice.cost === 'Uses units', choice.id === 'paid'); if (choice.id === 'paid') assert(/cost first/.test(choice.text) && /Nothing is requested until an administrator confirms/.test(choice.text)); assert(!TECHNICAL.test(`${choice.title} ${choice.text}`), choice.text) }
  })
  await test('Switching keeps the period and compatible filters, and names what it removes', () => {
    const options = { compare: 'year' as const, country: 'India', device: 'mobile' as const, sourceMedium: 'google / organic', excludeChat: true }; const start: Filters = { ...filters, options }; const organic = page('organic-traffic')
    const ahrefs = adaptFilters(start, organic, 'Ahrefs', true); assert.deepEqual(ahrefs.filters.options, { device: 'mobile' }); assert.deepEqual(ahrefs.removed, ['Comparison with last year', 'Country (India)', 'Source / medium (google / organic)', 'Leave out the chat window'])
    const gsc = adaptFilters(start, organic, 'GSC', true); assert.equal(gsc.filters.options, undefined); assert.equal(gsc.removed.length, 5); assert.deepEqual([gsc.filters.start, gsc.filters.end, gsc.filters.grain], [range.start, range.end, 'Weekly'])
    assert.deepEqual(adaptFilters(start, organic, 'GA4', true), { filters: start, removed: [] }); const direct = adaptFilters(start, page('direct-traffic'), 'GA4', false); assert.deepEqual(direct.removed, ['Source / medium (google / organic)']); assert.equal(direct.filters.options!.country, 'India'); assert.deepEqual(adaptFilters({ ...filters, options: { device: 'tablet' } }, organic, 'Ahrefs', true).removed, ['Device (tablet)']); assert.deepEqual(adaptFilters({ ...filters, options: { compare: 'previous' } }, organic, 'GSC', true).removed, [])
  })
  await test('A filter the report does not have is never sent', () => {
    const everything = { ...filters, options: { channel: 'Referral', event: 'click', sourceMedium: 'x / y', category: 'sase', country: 'India' } }; const sent = (id: string, source: 'GA4' | 'Ahrefs') => [...new URL(providerUrl(page(id), source, everything)!, 'http://x').searchParams.keys()]
    for (const name of ['channel', 'event', 'sourceMedium', 'category']) assert(!sent('direct-traffic', 'GA4').includes(name), name); assert(!sent('organic-traffic', 'GA4').includes('channel')); assert(sent('search-metrics', 'GA4').includes('channel')); assert(!sent('organic-traffic', 'Ahrefs').includes('country'))
  })
  await test('Shorter sources say so and keep the selection', () => { const long = { ...filters, start: '2024-12-01' }; const shown = withinSource(long, 'GSC'); assert.equal(shown.end, range.end); assert(shown.start > '2025-11-01'); assert(/covers .* of the selected period/.test(shortenedNote(long, shown, 'GSC'))); assert.equal(withinSource(long, 'GA4'), long); assert.equal(shortenedNote(filters, withinSource(filters, 'GSC'), 'GSC'), '') })

  await test('Browser cache: a live answer shown again is a copy; reasons for failures are kept', async () => {
    const original = globalThis.fetch; let calls = 0; const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => { globalThis.fetch = (async () => { calls += 1; return new Response(JSON.stringify(body), { status, headers }) }) as typeof fetch }; const load = (url: string) => fetchJsonCached<{ origin?: string; value?: number }>(url, new AbortController().signal, 'Failed')
    try {
      answer(200, { value: 1 }, { 'x-data-origin': 'live' }); assert.equal((await load('/api/test?a')).origin, 'live'); assert.equal((await load('/api/test?a')).origin, 'cache'); assert.equal(calls, 1); answer(200, { value: 1 }, { 'x-data-origin': 'cache' }); assert.equal((await load('/api/test?b')).origin, 'cache'); invalidateCachedJson('/api/test?')
      answer(403, { error: 'No access.', kind: 'permission' }); const denied = await load('/api/test?c').catch(error => error); assert(denied instanceof ReportRequestError); assert.deepEqual(toProblem(denied, 'x'), { kind: 'permission', message: 'No access.' }); answer(503, { error: 'Expired.', kind: 'authorization' }); assert.equal(toProblem(await load('/api/test?d').catch(error => error), 'x').kind, 'permission'); answer(502, { error: 'Down.' }); assert.equal(toProblem(await load('/api/test?e').catch(error => error), 'x').kind, 'unavailable'); answer(400, { error: 'Too long.' }); assert.equal(toProblem(await load('/api/test?f').catch(error => error), 'x').kind, 'selection'); assert.deepEqual(toProblem(new TypeError('Failed to fetch'), 'Try again.'), { kind: 'unavailable', message: 'Try again.' })
    } finally { globalThis.fetch = original }
  })
  await test('Search Console: clicks and impressions for Organic Traffic, pages in Search Metrics, live or cached', () => {
    const row = { clicks: 5, impressions: 100, ctr: 0.05, position: 4 }; const data = { totals: { date: '', ...row }, trend: [{ date: '2026-11-01', ...row }], queries: [{ query: 'q', ...row }], pages: [{ page: 'https://example.com/a', ...row }], countries: [], devices: [], fetchedAt: '2026-12-23T10:00:00Z', origin: 'live' as const }
    const traffic = buildTrafficReport(data, data, filters, range.start); assert.deepEqual(traffic.metrics.map(item => item.label), ['Organic Search Clicks', 'Impressions']); assert.deepEqual(traffic.totals, [5, 100]); assert(!/session|visit/i.test(traffic.metrics.map(item => item.label).join())); assert(reportDatasets(buildSearchMetricsReport(data, data, filters, range.start), filters).some(item => item.tab === 'Pages'))
    assert.equal(gscStatus(data, range).origin, 'live'); assert.equal(gscStatus({ ...data, origin: undefined }, range).origin, 'cache', 'unknown is never called live')
  })
  await test('Semrush dates: the ones it gives, by country or keyword; without one, the day of retrieval; files keep them as dates', () => {
    const seconds = (day: string) => Date.parse(`${day}T21:30:00Z`) / 1000; const at = '2026-12-29T10:58:00Z'; assert.equal(semrushDay({ date: '20261228' }), Date.parse('2026-12-28')); assert.equal(semrushDay({ timestamp: String(seconds('2026-10-15')) }), Date.parse('2026-10-15')); assert(Number.isNaN(semrushDay({ url: 'x' })) && Number.isNaN(semrushDay({ timestamp: '' })))
    assert.equal(semrushDates([{ date: '20261228' }, { date: '20261228' }], at), 'Semrush data of Dec 28, 2026.'); assert.equal(semrushDates([{ timestamp: seconds('2026-12-29') }, { timestamp: seconds('2026-10-15') }], at, true), 'Semrush last checked these keywords between Oct 15, 2026 and Dec 29, 2026.'); assert.equal(semrushDates([{ url: 'x' }], at), 'Latest data available on Dec 29, 2026.')
    const named = (date: string) => filePeriod({ now: [{ date, values: [] }], status: { retrievedAt: at } } as never, filters); assert.deepEqual([named('latest'), named('2026-11-01')], ['latest-2026-12-29', '2026-11-01-to-2026-11-30'], 'the latest data is not named after a month')
    const checked = { ...searchMetrics[0], id: 'last-checked', label: 'Last Checked', unit: 'date' as const }; assert.equal(display(Date.parse('2026-12-05'), checked), 'Dec 5, 2026'); assert.equal(display(Number.NaN, checked), '—'); assert.deepEqual(datasetSheet({ tab: 'Lost', title: 'Lost keywords', nameLabel: 'Keyword', metrics: [checked], rows: [{ name: 'a', url: '', values: [Date.parse('2026-12-05')] }] }).rows, [['Keyword', 'Last Checked'], ['a', '2026-12-05']])
  })
  await test('Semrush: stored unless it was retrieved in this view after a confirmation', () => {
    const item = { snapshotType: 'historical' as const, reportingPeriod: '2026-11', retrievedAt: '2026-12-12T08:21:11Z' }; const stored = semrushStatus([item], null); assert.equal(stored.origin, 'stored'); assert.equal(stored.reportingDate, 'November 2026'); assert.equal(stored.retrievedAt, item.retrievedAt); assert.equal(updatedText(stored, UTC), 'Updated Dec 12, 2026'); const current = { ...item, snapshotType: 'current' as const, reportingPeriod: null }; assert.equal(semrushStatus([current], null).origin, 'stored'); assert.equal(semrushStatus([current], null).reportingDate, 'Latest available data'); assert.equal(semrushStatus([current], item.retrievedAt).origin, 'live')
  })

  const control = (status: DataStatus, notices: string[] = []) => renderToStaticMarkup(<DataStatusControl status={status} notices={notices} />)
  await test('Status line: provider and date of the last update for every origin; no technical label, badge or yellow', () => {
    const base: DataStatus = { source: 'GA4', origin: 'live', retrievedAt: '2026-12-23T10:00:00Z', reportingDate: 'Nov 1–30, 2026' }
    for (const origin of ['live', 'cache', 'stored'] as DataOrigin[]) {
      const out = control({ ...base, origin }, ['A note to read.']); const [summary, details] = out.split('</summary>'); assert(/Google Analytics 4 · Updated Dec 23/.test(summary), summary); assert(!summary.includes('A note to read.') && details.includes('A note to read.') && details.includes('Nov 1–30, 2026') && details.includes('Dec 23, 2026'))
      const visible = out.replace(/<[^>]+>/g, ' '); assert(!TECHNICAL.test(visible), visible); assert(!/amber|yellow|fbf1da|fdf4e3|6b4a10/.test(out)); assert.equal((out.match(/<svg/g) ?? []).length, 1, 'only the arrow of the details')
    }
    assert(/Invented preview figures/.test(control({ ...base, source: 'Ahrefs', origin: 'synthetic', retrievedAt: null }))); assert(/Synthetic Preview\./.test(renderToStaticMarkup(<SyntheticBanner />)))
  })
  await test('Update date: the time for retrieved data, the day for dated data, a range for parts of different days, never newer than the retrieval', () => {
    const year = new Date().getUTCFullYear(); const base: DataStatus = { source: 'GSC', origin: 'cache', retrievedAt: `${year}-01-24T00:22:00Z`, reportingDate: 'x' }
    assert.equal(updatedText(base, UTC), 'Updated Jan 24, 12:22 AM'); assert.equal(updatedText({ ...base, retrievedAt: `${year - 1}-01-24T00:22:00Z` }, UTC), `Updated Jan 24, ${year - 1}, 12:22 AM`); assert.equal(updatedText({ ...base, origin: 'stored', retrievedAt: '2026-12-16T07:08:00Z', oldestRetrievedAt: '2026-12-12T08:21:11Z' }, UTC), 'Updated Dec 12–16, 2026')
    assert.equal(updatedText({ ...base, origin: 'live', retrievedAt: '2026-12-16T07:08:00Z', oldestRetrievedAt: '2026-12-12T08:21:11Z' }, UTC), 'Updated Dec 12–16, 2026', 'older parts are not hidden behind a new one'); assert.equal(updatedText({ ...base, retrievedAt: null }), 'Update date not recorded'); const lines = statusLines(base); assert.equal(lines[0], 'Source: Google Search Console'); assert(/^Updated: Jan 2[34], /.test(lines[1])); assert(!TECHNICAL.test(lines.join(' ')))
  })
  await test('Periods Search Console no longer has: no zeros, no change against a part of the days; recent quiet days are compared', () => {
    const point = (date: string, clicks = 5) => ({ date, clicks, impressions: 100, ctr: .05, position: 4 }); const answer = (trend: string[], clicks = 5) => ({ totals: trend.length ? point('', clicks) : { date: '', clicks: 0, impressions: 0, ctr: 0, position: 0 }, trend: trend.map(date => point(date)), queries: trend.length ? [{ query: 'vpn', ...point('') }] : [], pages: trend.length ? [{ page: 'https://a.test/x', ...point('') }] : [], fetchedAt: '2026-12-24T00:00:00Z' })
    const current = answer(['2026-11-01'], 50); const empty = answer([]); assert(isEmptyPeriod(empty) && !isEmptyPeriod(current))
    const old = '2020-01-01'; const part = answer(['2020-01-11']); assert.deepEqual(firstDayNote(part, old), ['Search Console has figures for this period from Jan 11, 2020 on.']); assert.deepEqual(firstDayNote(answer([old]), old), [])
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10); const quiet = answer([yesterday]); const recent = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10); assert.equal(comparablePeriod(quiet, recent), quiet); assert.deepEqual(firstDayNote(quiet, recent), [])
    for (const before of [comparablePeriod(empty, recent), comparablePeriod(part, old)]) for (const report of [buildKeywordsReport(current, before, filters, old, 'October 2026'), buildTrafficReport(current, before, filters, old, 'October 2026'), buildSearchMetricsReport(current, before, filters, old)]) {
      assert(report.previous.every(value => value === null)); assert.deepEqual(report.before, []); assert.equal(report.keywordChanges, undefined); assert(!(report.supplementalTables ?? []).some(table => /gaining|losing/.test(table.title))); assert(!/compared with|NaN|improved/.test(JSON.stringify(report.insights)), JSON.stringify(report.insights)); assert(report.totals.some(value => Number(value) > 0))
    }
    assert(buildTrafficReport(current, part, filters, old, 'October 2026').previous[0] === 5)
  })
  await test('Ask AI: the update date follows the time zone of the reader, as in the reports', () => {
    const at = '2026-12-23T19:20:00Z'; assert.equal(updatedOn({ at }, { timeZone: 'UTC' }), 'Updated Dec 23, 2026'); assert.equal(updatedOn({ at }, { timeZone: 'Asia/Kolkata' }), 'Updated Dec 24, 2026'); assert.equal(updatedOn(undefined), '')
    const semrush = { tool: 'semrush_snapshot', deckData: { kind: 'semrush_snapshot', period: '2026-11', retrievedAt: at, aggregate: [], notes: [] }, input: {} } as never; assert.deepEqual(answerUpdated([semrush]), { at }); assert.deepEqual(sourceNotes([semrush]).map(note => [note.status, note.updated]), [['Estimates', { at }]])
  })
  await test('Coverage: a list that is cut is named on its own table only; complete lists have no note', () => {
    const row = { clicks: 5, impressions: 100, ctr: 0.05, position: 4 }; const list = (truncated: boolean, rows = 1) => ({ rows, truncated }); const data = { totals: { date: '', ...row }, trend: [{ date: '2026-11-01', ...row }], queries: [{ query: 'q', ...row }], pages: [{ page: 'https://example.com/a', ...row }], queryPages: [{ query: 'q', page: 'https://example.com/a', ...row }], countries: [], devices: [], fetchedAt: '2026-12-23T10:00:00Z', origin: 'live' as const }
    const pairs = { ...data, coverage: { truncated: true, queries: list(false), pages: list(false), queryPages: list(true, 100_000) } }; const noted = (report: Parameters<typeof reportDatasets>[0]) => Object.fromEntries(reportDatasets(report, filters).filter(item => item.note).map(item => [item.tab, item.note]))
    const keywords = buildKeywordsReport(pairs, data, filters, range.start, 'October 2026'); assert.deepEqual(noted(keywords), { Keywords: 'Page addresses are shown where available.' }); assert.equal(keywords.keywordChanges!.limited, false); assert.deepEqual(keywords.notices, [POSITION_NOTE]); assert.deepEqual(noted(buildTrafficReport(pairs, data, filters, range.start)), {}); assert.deepEqual(noted(buildKeywordsReport(data, data, filters, range.start)), {})
    const cut = buildKeywordsReport({ ...data, coverage: { truncated: true, queries: list(true), pages: list(true), queryPages: list(false) } }, data, filters, range.start, 'October 2026'); assert.deepEqual(noted(cut), { Keywords: 'Showing 1 available records.' }); assert(cut.keywordChanges!.limited && /minimums/.test(cut.notices!.join())); const pages = buildTrafficReport({ ...data, coverage: { truncated: true, pages: list(true) } }, data, filters, range.start); assert.deepEqual(noted(pages), { Pages: 'Showing 1 available records.' })
    const files = [...fileIntro(cut, filters, 'T'), ...datasetSheet(reportDatasets(cut, filters).find(item => item.tab === 'Keywords')!).intro!]; assert(files.includes('Note: Showing 1 available records.')); for (const report of [keywords, cut, pages]) assert(!TECHNICAL.test(JSON.stringify([report.notices, report.disclaimer, report.insights, noted(report)])), JSON.stringify(report.insights))
  })

  environment.AHREFS_SYNTHETIC_DATA = 'true'
  const reports = Object.fromEntries(await Promise.all(AHREFS_REPORT_IDS.map(async id => [id, await buildAhrefsReport({ report: id, range, device: 'desktop' })]))) as Record<string, ReportPayload>
  await test('Synthetic Ahrefs reports: always marked, without a retrieval time, in every file and on every sheet', () => {
    for (const [id, payload] of Object.entries(reports)) { assert.equal(payload.origin, 'synthetic', id); assert.equal(payload.fetchedAt, null); const report = toReport(payload); const intro = fileIntro(report, filters, 'T').join('\n'); assert(/SYNTHETIC PREVIEW/.test(intro) && /Source: Ahrefs/.test(intro), id); assert.equal(datasetSheet(reportDatasets(report, filters)[0], ['x']).intro?.[0], 'x'); assert(!/fortinet/i.test(JSON.stringify(payload.tables.map(table => table.rows)).replace(/, Fortinet: /g, '')), `${id}: ${JSON.stringify(payload.tables.map(table => table.rows)).match(/.{60}fortinet.{60}/i)?.[0]}`) }
  })
  await test('Ahrefs in Search Metrics: keywords, estimated visits, distribution, keywords, pages and countries', () => {
    const { search, 'organic-estimate': organic } = reports; assert.deepEqual(search.metrics.map(item => item.label), ['Organic Keywords', 'Estimated Organic Visits', 'Positions 1–3', 'Positions 4–10', 'Positions 11–20', 'Positions 21–50', 'Positions 51 and lower']); assert.deepEqual(search.tables.map(item => item.tab), ['Discovered keywords', 'Pages', 'Competitors', 'Countries']); assert.equal(search.totals[0], organic.totals[1]); assert.equal(search.totals.slice(2).reduce((sum, value) => sum! + value!, 0), search.totals[0], 'exclusive groups add up'); assert.deepEqual(keyMetrics(toReport(organic)).map(item => item.metric.label), ['Estimated Organic Visits']); assert.equal(search.totals[1], organic.totals[0]); assert.equal(search.previous[0], organic.previous[1]); assert.equal(search.bands!.reduce((sum, band) => sum + band.value, 0), search.totals[0]); assert.equal(search.timelineBands!.length, search.now.length); assert.equal(shareViews(toReport(search))[0].label, 'Ranking positions'); assert(!/session|click/i.test(search.metrics.map(item => item.label).join()))
  })
  await test('Permission: the server refuses real Ahrefs data without both switches', async () => { delete environment.AHREFS_SYNTHETIC_DATA; const { providerAvailability } = await import('../lib/provider-access'); environment.AHREFS_REPORTS_ENABLED = 'true'; assert.equal(providerAvailability().ahrefs, false); environment.AHREFS_DISPLAY_AUTHORIZED = 'true'; assert.equal(providerAvailability().ahrefs, true); assert.equal(providerAvailability().ahrefsPreview, false); environment.AHREFS_SYNTHETIC_DATA = 'true'; environment.VERCEL = '1'; assert.equal(providerAvailability().ahrefsPreview, false, 'no invented data on a hosted server'); for (const name of ['AHREFS_REPORTS_ENABLED', 'AHREFS_DISPLAY_AUTHORIZED', 'AHREFS_SYNTHETIC_DATA', 'VERCEL']) delete environment[name] })

  console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1
}
void main()
