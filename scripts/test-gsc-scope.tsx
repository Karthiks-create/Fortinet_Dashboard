/** Search Console reports for parts of the website: page rules, the approved primary list, categories and the finished report. Offline, invented data. */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { datasetSheet, fileIntro, reportDatasets } from '../components/approved/DetailedPerformance'
import { buildKeywordsReport, scopedReport } from '../components/approved/liveBindings'
import type { Filters } from '../components/approved/reportData'
import { categoriesOf } from '../lib/categories'
import { approvedPrimaryKeywords } from '../lib/client-config'
import { categoryRows, gscScope, GSC_SCOPES, GscScopeError, keywordFilters, mergeRows, type GscFilter } from '../lib/gsc-scope'
import { providerAvailability } from '../lib/provider-access'

const environment = process.env as Record<string, string | undefined>
let passed = 0; let failures = 0
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`) } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`) } }
/** Applies the filters as Search Console does. */
const accepts = (groups: readonly GscFilter[][], row: { page: string; query?: string }) => groups.filter(group => group.every(item => new RegExp(item.expression.replace('(?i)', ''), 'i').test(item.dimension === 'page' ? row.page : row.query ?? '') === (item.operator === 'includingRegex'))).length
const site = 'https://www.example.com'

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scope-')); const original = path.join(process.cwd(), 'config', 'clients', 'fortinet.json'); const profile = JSON.parse(await fs.readFile(original, 'utf8'))
  const withList = async (primaryKeywords: unknown) => { const directory = await fs.mkdtemp(path.join(root, 'p-')); await fs.writeFile(path.join(directory, 'fortinet.json'), JSON.stringify({ ...profile, primaryKeywords })); environment.CLIENT_CONFIG_DIR = directory }
  delete environment.CLIENT_CONFIG_DIR

  await test('Cyberglossary: its pages in every language version, and nothing else', () => {
    const { groups } = gscScope('cyber'); for (const page of ['/resources/cyberglossary', '/resources/cyberglossary/what-is-x', '/uk/resources/cyberglossary/x?y=1', '/jp/resources/cyberglossary/x']) assert.equal(accepts(groups, { page: site + page }), 1, page)
    for (const page of ['/resources/cyberglossary-old/x', '/resources/articles/cyberglossary', '/blog/resources/cyberglossary-tips', '/products?from=/resources/cyberglossary/']) assert.equal(accepts(groups, { page: site + page }), 0, page)
  })
  await test('Category: both rules at once, exclusions included; unknown selections are refused', () => {
    const { groups, info } = gscScope('cyber-category', 'secure-access'); assert.equal(info.category!.name, 'Secure Access'); assert.equal(accepts(groups, { page: `${site}/resources/cyberglossary/what-is-secure-access` }), 1); assert.equal(accepts(groups, { page: `${site}/resources/cyberglossary/secure-access-service-edge` }), 0); assert.equal(accepts(groups, { page: `${site}/products/secure-access` }), 0)
    for (const [id, category] of [['cyber-category', 'nope'], ['cyber', 'sase'], ['cyber-category', 'cyberglossary'], ['everything', null]] as const) assert.throws(() => gscScope(id, category), GscScopeError, `${id} ${category}`)
  })
  await test('Primary: the shipped profile has no approved list, so no keyword is called primary', () => { assert.equal(approvedPrimaryKeywords(), null); assert.equal(providerAvailability().primaryKeywords, false); for (const id of GSC_SCOPES.filter(item => item.endsWith('primary'))) assert.throws(() => gscScope(id), /No approved list/) })
  await test('Primary: a list counts only with who approved it and when; then exactly these keywords', async () => {
    const error = console.error; console.error = () => undefined; try { for (const list of [{ keywords: ['a b'] }, { keywords: ['a b'], approvedBy: 'X' }, { keywords: ['a b'], approvedBy: 'X', approvedOn: 'soon' }, { keywords: [], approvedBy: 'X', approvedOn: '2026-12-01' }]) { await withList(list); assert.equal(approvedPrimaryKeywords(), null); assert(categoriesOf().length > 10, 'the rest of the profile still works') } } finally { console.error = error }
    await withList({ approvedBy: 'Client', approvedOn: '2026-12-01', keywords: ['What is  SASE', 'c++ (basics)', 'what is sase'] }); assert.deepEqual(approvedPrimaryKeywords()!.keywords, ['what is sase', 'c++ (basics)']); assert.equal(providerAvailability().primaryKeywords, true)
    const all = gscScope('primary'); assert.deepEqual(all.info.approved, { count: 2, approvedOn: '2026-12-01' }); const any = `${site}/x`; assert.equal(accepts(all.groups, { page: any, query: 'what is sase' }), 1); assert.equal(accepts(all.groups, { page: any, query: 'C++ (basics)' }), 1); for (const query of ['what is sase vpn', 'sase', 'c']) assert.equal(accepts(all.groups, { page: any, query }), 0, query)
    const articles = gscScope('articles-primary').groups; assert.equal(accepts(articles, { page: `${site}/resources/articles/a`, query: 'what is sase' }), 1); assert.equal(accepts(articles, { page: `${site}/resources/cyberglossary/a`, query: 'what is sase' }), 0); assert.equal(accepts(gscScope('cyber-primary').groups, { page: `${site}/resources/cyberglossary/a`, query: 'what is sase' }), 1)
  })
  await test('Long lists are asked in parts within the limit of Search Console, each keyword once', () => { const keywords = Array.from({ length: 1200 }, (_, index) => `primary keyword number ${index}`); const parts = keywordFilters(keywords); assert(parts.length > 5 && parts.every(part => part.expression.length <= 4096)); for (const query of [keywords[0], keywords[599], keywords[1199]]) assert.equal(accepts(parts.map(part => [part]), { page: site, query }), 1) })
  await test('Parts are put together: clicks added, positions weighted by impressions', () => { const [row, ...others] = mergeRows([{ keys: ['2026-11-01'], clicks: 1, impressions: 100, position: 2 }, { keys: ['2026-11-01'], clicks: 3, impressions: 300, position: 6 }]); assert.equal(others.length, 0); assert.deepEqual([row.clicks, row.impressions, row.ctr, row.position], [4, 400, 0.01, 5]) })

  const topics = categoriesOf().filter(item => item.kind === 'topic'); const at = (slug: string) => `${site}/resources/cyberglossary/${slug}`
  const pages = [[at('what-is-sase'), 10, 1000, 3], [at('firewall-vpn'), 7, 500, 5], [at('malware'), 2, 100, 9]].map(([page, clicks, impressions, position]) => ({ keys: [String(page)], clicks: Number(clicks), impressions: Number(impressions), position: Number(position) }))
  const queryPages = [['sase', at('what-is-sase'), 5, 100, 4], ['sase meaning', at('what-is-sase'), 1, 10, 30], ['vpn', at('firewall-vpn'), 3, 50, 8], ['malware', at('malware'), 1, 5, 12]].map(([query, page, clicks, impressions, position]) => ({ keys: [String(query), String(page)], clicks: Number(clicks), impressions: Number(impressions), position: Number(position) }))
  await test('Categories: clicks from the pages, keywords counted once, several categories per page, the rest named', () => {
    const rows = Object.fromEntries(categoryRows(topics, pages, queryPages).map(row => [row.id, row])); assert.deepEqual(rows.sase, { id: 'sase', name: 'SASE', clicks: 10, impressions: 1000, keywords: 2, positions: [0, 0, 1, 0, 1, 0, 0] }); assert.equal(rows.vpn.clicks, 7); assert.equal(rows.firewall.clicks, 7); assert.equal(rows.other.keywords, 1); assert.equal(rows.siem, undefined); assert.equal(categoryRows(topics, pages, queryPages).at(-1)!.id, 'other')
  })

  const range = { start: '2026-11-01', end: '2026-11-30' }; const filters: Filters = { ...range, grain: 'Weekly' }; const point = (clicks: number, impressions: number) => ({ date: '', clicks, impressions, ctr: clicks / impressions, position: 5 })
  const answer = (clicks: number) => ({ totals: point(clicks, 1600), trend: [], queries: [{ query: 'sase', clicks: 5, impressions: 100, ctr: 0.05, position: 1 }, { query: 'vpn', clicks: 3, impressions: 50, ctr: 0.06, position: 8 }], pages: pages.map(row => ({ page: row.keys[0], clicks: row.clicks, impressions: row.impressions, ctr: row.clicks / row.impressions, position: row.position })), queryPages: [{ query: 'sase', page: at('what-is-sase'), clicks: 5, impressions: 100, ctr: 0.05, position: 1 }], fetchedAt: '2026-12-23T10:00:00Z', origin: 'live' as const })
  await test('Report: counts, category changes, pages, honest notes, and the same in every file', () => {
    const current = { ...answer(19), scope: { id: 'cyber-category' as const, topics: topics.map(({ id, name }) => ({ id, name })), categories: categoryRows(topics, pages, queryPages) } }; const previous = { ...answer(12), scope: { id: 'cyber-category' as const, categories: [{ id: 'sase', name: 'SASE', keywords: 1, positions: [0, 0, 1, 0, 0, 0, 0], clicks: 4, impressions: 9 }] } }
    const base = buildKeywordsReport(current, previous, filters, '2026-10-01', 'October 2026'); const report = scopedReport(base, current, previous); assert.deepEqual(report.totals, base.totals); assert.deepEqual(report.totals, [1, 0, 1, 0, 0, 0]); assert.equal(report.subject, 'Cyberglossary Keyword'); assert.match(report.insights[0].text, /^19 clicks and 1,600 impressions .* compared with 12 clicks .* in October 2026/)
    const tabs = reportDatasets(report, filters); assert.deepEqual(tabs.map(item => item.tab), ['Performance', 'Keywords', 'Categories', 'Pages'].filter(tab => tabs.some(item => item.tab === tab))); const categories = tabs.find(item => item.tab === 'Categories')!; assert.deepEqual(categories.rows.find(row => row.name === 'SASE')!.values, [2, 0, 0, 1, 0, 1, 0, 10, 6, 1000]); assert(datasetSheet(categories).rows.length > 3)
    assert(report.notices!.some(text => /bring 42% of the clicks/.test(text))); assert(report.notices!.some(text => /do not add up/.test(text))); assert(report.notices!.some(text => /must not be compared/.test(text))); assert(fileIntro(report, filters, 'T').some(text => /^Note: Google does not name rare searches/.test(text))); assert.equal(report.status!.source, 'GSC')
    const one = scopedReport(base, { ...current, scope: { id: 'cyber-category', category: { id: 'sase', name: 'SASE' } } }, previous); assert.equal(one.subject, 'Cyberglossary SASE Keyword'); assert(!one.supplementalTables!.some(table => table.tab === 'Categories'))
    const primary = scopedReport(base, { ...current, scope: { id: 'primary', approved: { count: 5, approvedOn: '2026-12-01' } } }, previous); assert(primary.notices!.some(text => /5 keywords approved on 2026-12-01\. 2 of them were seen/.test(text)))
  })
  await test('Movement on large reports stays fast', () => { const rows = (from: number) => Array.from({ length: 60_000 }, (_, index) => ({ query: `q${from + index}`, clicks: 1, impressions: 10, ctr: 0.1, position: 5 })); const started = performance.now(); const report = buildKeywordsReport({ ...answer(1), queries: rows(0) }, { ...answer(1), queries: rows(30_000) }, filters, '2026-10-01'); assert.deepEqual(report.keywordChanges!.categories.map(item => item.value), [0, -0, 30_000, 30_000, -30_000]); assert(performance.now() - started < 3000) })

  delete environment.CLIENT_CONFIG_DIR; await fs.rm(root, { recursive: true, force: true }); console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1
}
void main()
