import './no-local-data'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReportContents } from '../components/approved/ApprovedDashboard'
import { buildTrafficReport, gscLists } from '../components/approved/liveBindings'
import { datasetSheet, reportDatasets } from '../components/approved/DetailedPerformance'
import { toReport } from '../components/approved/providerBindings'
import { comparisonName, keyMetrics, type Filters, type Report } from '../components/approved/reportData'
import { invalidateCachedJson } from '../lib/client-response-cache'
import { loadClientConfig } from '../lib/client-config'
import { runGa4Reports, resetGa4Client } from '../lib/ga4/client'
import { buildGa4Report, type Ga4ReportQuery } from '../lib/ga4/reports'
import { loadGscReport } from '../lib/gsc-loader'
import { sectionFilters, TRAFFIC_SECTIONS } from '../lib/gsc-scope'
import { startFakeGa4 } from './fake-ga4'

/** Organic and Direct Traffic key figures: what each source shows, what is left out, and that nothing else was lost. Offline, invented data. */
const environment = process.env as Record<string, string | undefined>
let failures = 0
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); console.log(`  ok   ${name}`) } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`) } }
const nov = { start: '2026-11-01', end: '2026-11-30' }; const filters: Filters = { ...nov, grain: 'Weekly' }
const cards = (report: Report) => keyMetrics(report).map(item => item.metric.label)
const page = (report: Report, applied = filters) => renderToStaticMarkup(<ReportContents report={report} filters={applied} onFilters={() => undefined} fileName="t" />)
const shownCards = (html: string) => html.match(/<dl data-visualization="key-metrics".*?<\/dl>/s)![0]
const ENGAGEMENT = ['Total Users', 'Active Users', 'Engaged Sessions', 'Engagement Rate']
const NEVER = /Email|Live Chat|Valid|International|Goal|Engagement|Users/

async function main() {
  const fake = await startFakeGa4()
  Object.assign(environment, { GA4_CLIENT_ID: 'a', GA4_CLIENT_SECRET: 'b', GA4_REFRESH_TOKEN: 'c', GA4_PROPERTY_ID: '1', GA4_TEST_BASE_URL: fake.url }); delete environment.VERCEL; delete environment.SHARED_STORAGE
  const ask = async (extra: Partial<Ga4ReportQuery>) => { resetGa4Client(); fake.requests = []; return buildGa4Report({ report: 'organic', range: nov, grain: 'Weekly', compare: 'previous', filters: {}, ...extra }) }
  const channelOf = (request: object) => /"sessionDefaultChannelGroup","stringFilter":\{"matchType":"EXACT","value":"([^"]+)"/.exec(JSON.stringify(request))?.[1]

  await test('GA4 Organic Traffic: overall, organic and section sessions as cards, engagement only in the table', async () => {
    const payload = await ask({}); const report = toReport(payload)
    assert.deepEqual(cards(report), ['Overall Traffic', 'Organic Traffic', 'Cyberglossary Organic Traffic', 'Products Organic Traffic', 'Blog Organic Traffic'])
    assert.deepEqual(payload.metrics.slice(5).map(item => [item.label, item.shownIn]), ENGAGEMENT.map(label => [label, 'table'])); for (const list of [payload.totals, payload.previous, ...payload.now.map(point => point.values), ...payload.before.map(point => point.values)]) assert.equal(list.length, payload.metrics.length)
    const all = await ask({ report: 'all' }); assert.equal(payload.totals[0], all.totals[0], 'overall is the figure of the report of all channels'); assert.equal(payload.previous[0], all.previous[0]); assert(payload.totals[1]! < payload.totals[0]!)
    assert(all.metrics.every(item => !item.shownIn) && ENGAGEMENT.every(label => all.metrics.some(item => item.label === label)), 'the report of all channels keeps its engagement cards')
    assert(!NEVER.test(shownCards(page(report)).replace(/<[^>]*>/g, ' '))); assert(!/brand/i.test(cards(report).join()), 'GA4 has no search queries')
    const sheet = datasetSheet(reportDatasets(report, filters)[0]); for (const label of ENGAGEMENT) assert(JSON.stringify(sheet.rows).includes(label), `${label} stays in the table and in files`)
  })
  await test('GA4: every section figure is limited to the Organic Search channel and to the page rule of the client profile', async () => {
    await ask({}); const requests = fake.requests.filter(item => /landing|pagePath|unifiedPage/.test(JSON.stringify(item.dimensionFilter ?? {})))
    for (const path of ['resources/cyberglossary', 'products', 'blog']) { const own = requests.filter(item => JSON.stringify(item).includes(path)); assert(own.length >= 2, path); assert(own.every(item => channelOf(item) === 'Organic Search'), path) }
    assert(!JSON.stringify(fake.requests).includes('/download'), 'no invented exclusion')
  })
  await test('GA4 filters: a page filter leaves one figure, a source filter no overall figure, a country filter keeps all', async () => {
    assert.deepEqual(cards(toReport(await ask({ filters: { page: '/products' } }))), ['Organic Traffic']); assert(!cards(toReport(await ask({ filters: { sourceMedium: 'google / organic' } }))).includes('Overall Traffic')); assert.equal(cards(toReport(await ask({ filters: { country: 'India' } }))).length, 5)
    assert(fake.requests.every(item => JSON.stringify(item.dimensionFilter).includes('India')))
  })
  await test('GA4 Direct Traffic: only overall and direct; no figure without an approved definition', async () => {
    const payload = await ask({ report: 'direct' }); const report = toReport(payload); assert.deepEqual(cards(report), ['Overall Traffic', 'Direct Traffic']); assert(ENGAGEMENT.every(label => payload.metrics.some(item => item.label === label)))
    assert(!NEVER.test(shownCards(page(report)).replace(/<[^>]*>/g, ' '))); assert.equal(payload.totals[1], (await ask({ report: 'all', filters: { channel: 'Direct' } })).totals[0])
  })
  await test('Comparisons: previous values on every card; WoW, MoM and YoY only where they are true', async () => {
    const report = toReport(await ask({})); assert(keyMetrics(report).every(item => report.previous[item.index] !== null)); assert(/ MoM</.test(shownCards(page(report))))
    const week: Filters = { start: '2026-11-02', end: '2026-11-08', grain: 'Daily' }; const custom: Filters = { start: '2026-11-03', end: '2026-11-12', grain: 'Daily' }
    assert.deepEqual([comparisonName(report, filters), comparisonName(report, week), comparisonName(report, custom), comparisonName(report, { ...week, start: '2026-11-03', end: '2026-11-09' }), comparisonName(report, { ...filters, options: { compare: 'year' } })], ['MoM', 'WoW', null, null, 'YoY'])
  })
  await test('Ask AI: the same sessions as the card, organic sessions first, engagement still available', async () => {
    Object.assign(environment, { GA4_REPORTS_ENABLED: 'true', GA4_AI_ACCESS_AUTHORIZED: 'true' }); const { runProviderTool } = await import('../lib/provider-ai-tools'); const registered = new Map<string, number | null>(); let scopes = 0
    const context = { owner: 'o', clientId: 'fortinet', range: nov, comparison: null, scopeId: (base: string) => (scopes++ ? `${base}${scopes}` : base), register: (key: string, _metric: string, value: number | null) => { registered.set(key, value) }, registerGsc: () => undefined, gscPages: async () => ({ rows: [], requests: 0, truncated: false }) }
    const run = async (input: object) => (await (runProviderTool as unknown as (name: string, ctx: unknown, input: unknown) => Promise<{ deckData: { figures: { key: string; label: string; value: number | null }[] } }>)('ga4_report', context, { limit: 10, sort_by: 'sessions', ...input })).deckData.figures
    const card = await ask({}); const organic = await run({ report: 'organic' }); const value = (key: string) => organic.find(item => item.key === key)?.value
    assert.equal(organic[0].key, 'ga4_sessions'); assert.deepEqual([value('ga4_overall_sessions'), value('ga4_sessions'), value('ga4_cyberglossary_sessions'), value('ga4_products_sessions'), value('ga4_blog_sessions')], card.totals.slice(0, 5)); assert(value('ga4_engagement_rate') != null && value('ga4_users') != null)
    const section = await run({ report: 'organic', sections: ['Cyberglossary'] }); assert.equal(section[0].value, card.totals[2], 'a question about the section gives the figure of its card'); assert(!section.some(item => item.key === 'ga4_overall_sessions'))
  })
  await runGa4Reports([]).catch(() => undefined); await fake.close?.()

  // Search Console
  const network = globalThis.fetch; const LIMIT = 4; const brand = loadClientConfig().brand; let cutOff = false; let asked: URLSearchParams[] = []
  const queries: [string, number][] = [['fortinet', 50], ['fortigate 60f', 30], ['what is a firewall', 20], ['vpn', 10], ['forticlient download', 5], ['sase', 3], ['rare one', 0], ['rare two', 0], ['never read', 0]]
  const SECTION: Record<string, number> = { cyberglossary: 40, products: 30, blog: 5 }
  globalThis.fetch = (async (input: string) => {
    const q = new URL(input, 'http://x.test').searchParams; asked.push(q); const part = q.get('part')!; const from = Number(q.get('page')) * LIMIT; const factor = q.get('start') === nov.start ? 2 : 1
    const row = (keys: string[] | undefined, clicks: number) => ({ keys, clicks: clicks * factor, impressions: 1000, ctr: 0.1, position: 5 })
    const list = q.get('section') ? [row(['2026-11-01'], SECTION[q.get('section')!]), row(['2026-11-03'], 1)] : part === 'date' ? [row(['2026-11-01'], 80), row(['2026-11-02'], 70)] : part === 'totals' ? [row(undefined, 150)] : part === 'query' ? (cutOff ? Array.from({ length: 99 }, (_, i) => row([`q${i}`], 9)) : queries.map(([name, clicks]) => row([name], clicks))).slice(from, from + LIMIT) : []
    return new Response(JSON.stringify(part === 'plan' ? { groups: 1, rowLimit: LIMIT, maxPages: 3, traffic: { sections: TRAFFIC_SECTIONS, brand } } : { rows: list }), { headers: { 'x-data-origin': 'live', 'x-retrieved-at': '2026-12-01T00:00:00.000Z' } })
  }) as typeof fetch
  const load = async () => { invalidateCachedJson('/api/gsc?'); asked = []; const lists = gscLists('traffic', false); const signal = new AbortController().signal; return [await loadGscReport({ ...nov, traffic: true, lists: lists.selected }, signal), await loadGscReport({ start: '2026-10-01', end: '2026-10-31', traffic: true, lists: lists.before }, signal)] as never[] }
  await test('Search Console: clicks only, by Google\'s own page filter and the approved brand rules, never called sessions or overall', async () => {
    const [now, before] = await load(); const report = buildTrafficReport(now, before, filters, '2026-10-01', 'October 2026')
    assert.deepEqual(cards(report), ['Organic Search Clicks', 'Non-Branded Clicks', 'Branded Clicks', 'Cyberglossary Clicks', 'Products Clicks', 'Blog Clicks']); assert.deepEqual(report.totals, [300, 66, 170, 82, 62, 12, 2000 / 2]); assert.deepEqual(report.previous, [150, 33, 85, 41, 31, 6, 1000])
    assert(!/session|overall|visit/i.test(cards(report).join())); assert(report.notices!.some(text => /cover the searches Google names, 79% of all clicks/.test(text)))
    assert.equal(report.metrics.at(-1)!.shownIn, 'chart'); assert(JSON.stringify(datasetSheet(reportDatasets(report, filters)[0]).rows).includes('Impressions')); const html = page(report); assert(!shownCards(html).includes('Impressions') && / MoM</.test(shownCards(html)))
    assert.deepEqual(report.now[1].values.slice(3, 6), [0, 0, 0]); assert(Number.isNaN(report.now[0].values[1]), 'Google gives no daily figure for branded searches')
    assert(asked.filter(q => q.get('part') === 'query').every(q => Number(q.get('page')) < 2), 'the list is read only as far as it has clicks')
  })
  await test('Search Console: branded and non-branded are left out when the list ends before the clicks do', async () => { cutOff = true; const [now, before] = await load(); cutOff = false; assert.deepEqual(cards(buildTrafficReport(now, before, filters, '2026-10-01')), ['Organic Search Clicks', 'Cyberglossary Clicks', 'Products Clicks', 'Blog Clicks']) })
  await test('Search Console: a comparison period without data gives no change, not a fall to zero', async () => { const [now, before] = await load(); assert.deepEqual(buildTrafficReport(now, { ...(before as object), unavailable: true, trend: [] } as never, filters, '2026-10-01').previous, Array(7).fill(null)) })
  await test('Search Console: the page filter of a section covers its language versions and nothing else', () => {
    const matches = (id: string, url: string) => sectionFilters(id).every(item => new RegExp(item.expression.replace(/^\(\?i\)/, ''), 'i').test(url) === (item.operator === 'includingRegex'))
    assert(matches('products', 'https://www.fortinet.com/products/x') && matches('products', 'https://www.fortinet.com/de/products/x') && !matches('products', 'https://www.fortinet.com/support/products-list')); assert(matches('blog', 'https://www.fortinet.com/blog/a') && !matches('blog', 'https://www.fortinet.com/products/a')); assert.throws(() => sectionFilters('international'))
  })
  globalThis.fetch = network
  console.log(failures ? `Traffic key figures: ${failures} failed` : 'Traffic key figures: all checks passed'); if (failures) process.exitCode = 1
}
void main()
