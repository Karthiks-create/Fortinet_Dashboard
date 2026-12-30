/** A Search Console report loaded in parts equals the same report prepared in one piece. Offline, invented data. */
import assert from 'node:assert/strict'
import { buildKeywordsReport, buildSearchMetricsReport, buildTrafficReport, gscLists, scopedReport } from '../components/approved/liveBindings'
import { invalidateCachedJson } from '../lib/client-response-cache'
import { loadGscReport } from '../lib/gsc-loader'
import { assembleGscReport, collectPages, GSC_LISTS, mergeGroups, type GscListName, type GscPlan, type GscRow } from '../lib/gsc-report'
import { rankingSummary } from '../lib/gsc-timeline'

const LIMIT = 10; const sizes: Record<string, number> = { totals: 1, date: 30, query: 37, page: 20, 'query,page': 95, device: 3, country: 7 }
const rows = (list: string, group = 0): GscRow[] => Array.from({ length: sizes[list] }, (_, i) => ({ keys: list === 'totals' ? undefined : list === 'date' ? [`2026-11-${String(30 - i).padStart(2, '0')}`] : list.split(',').map(name => (name === 'page' ? `https://x.test/resources/${i % 3 ? 'sase' : 'other'}-${i}/` : `${name} ${i}`)), clicks: 100 - i + group, impressions: 1000 + i, ctr: 0.1, position: 1 + i / 3 }))
const plan: GscPlan = { groups: 2, rowLimit: LIMIT, maxPages: 4, scope: { id: 'cyber-category' }, topicRules: [{ id: 'sase', name: 'SASE', include: '(?i)/sase-', exclude: null }] }
let running = 0; let most = 0; let requests: URL[] = []; let origin = 'live'
globalThis.fetch = (async (input: string) => {
  const url = new URL(input, 'http://x.test'); const q = url.searchParams; requests.push(url); running += 1; most = Math.max(most, running)
  await new Promise(resolve => setTimeout(resolve, 1)); running -= 1
  const part = q.get('part')!; const from = Number(q.get('page')) * LIMIT
  const body = part === 'plan' ? plan : part === 'ranking' ? { start: q.get('start'), end: q.get('end'), ...rankingSummary(rows('query')), coverage: { rows: 37, pages: 1, truncated: false } } : { rows: rows(part, Number(q.get('group'))).slice(from, from + LIMIT) }
  return new Response(JSON.stringify(body), { headers: part === 'plan' ? {} : { 'x-data-origin': origin, 'x-retrieved-at': part === 'date' ? '2026-12-01T00:00:00.000Z' : '2026-12-01T00:00:09.000Z' } })
}) as typeof fetch

async function main() {
  const period = { start: '2026-11-01', end: '2026-11-30' }; const signal = new AbortController().signal
  const whole = async (list: GscListName) => mergeGroups(await Promise.all([0, 1].map(group => collectPages(async page => rows(list, group).slice(page * LIMIT, (page + 1) * LIMIT), LIMIT, plan.maxPages))))
  const parts = { totals: await whole('totals'), date: await whole('date'), query: await whole('query'), page: await whole('page'), 'query,page': await whole('query,page'), device: await whole('device'), country: await whole('country') }
  const loaded = await loadGscReport({ ...period, scope: 'cyber-category', timeline: 'Weekly', lists: GSC_LISTS }, signal)
  const { keywordTimeline, origin: from, sections, brand, ...report } = loaded; assert.deepEqual([sections, brand], [undefined, undefined], 'asked for by the traffic report only')
  assert.deepEqual({ ...report, keywordTimeline: undefined }, assembleGscReport({ parts, period, plan, fetchedAt: '2026-12-01T00:00:00.000Z' }))
  assert.equal(from, 'live'); assert.equal(report.queries.length, 37); assert.equal(report.coverage.queryPages.truncated, true); assert.equal(report.coverage.queries.truncated, false)
  assert.equal(report.trend[0].date, '2026-11-01'); assert(report.scope!.categories!.some(row => row.id === 'sase' && row.clicks > 0))
  assert.equal(keywordTimeline!.intervals.length, 6); assert(most <= 5, `at most five requests at once, not ${most}`)

  requests = []; invalidateCachedJson('/api/gsc?'); origin = 'cache'
  const before = await loadGscReport({ ...period, lists: ['totals', 'date', 'query'], fresh: true }, signal)
  assert.equal(before.origin, 'cache'); assert(!requests.some(url => ['page', 'query,page', 'device', 'country', 'ranking'].includes(url.searchParams.get('part')!)))
  assert(requests.filter(url => url.searchParams.get('part') !== 'plan').every(url => url.searchParams.get('refresh') === '1'), 'Refresh reaches Google for every list')

  invalidateCachedJson('/api/gsc?'); const stopped = new AbortController(); const cancelled = loadGscReport({ ...period, lists: GSC_LISTS }, stopped.signal); stopped.abort(); await assert.rejects(cancelled)
  invalidateCachedJson('/api/gsc?'); assert.equal((await loadGscReport({ ...period, lists: GSC_LISTS }, signal)).totals.clicks, 201, 'a cancelled report does not block the next one')

  // One interrupted answer is asked for again; a refusal, or a second failure, is final.
  const answer = globalThis.fetch; let failures = 0; const failing = (times: number, status: number) => { failures = 0; globalThis.fetch = (async (input: string) => (/part=page/.test(input) && failures < times ? (failures += 1, new Response(status ? '{"error":"x"}' : '{"rows":[', { status: status || 200 })) : answer(input))) as typeof fetch; invalidateCachedJson('/api/gsc?') }
  for (const status of [0, 503]) { failing(1, status); assert.equal((await loadGscReport({ ...period, lists: GSC_LISTS }, signal)).totals.clicks, 201); assert.equal(failures, 1) }
  failing(99, 502); await assert.rejects(loadGscReport({ ...period, lists: ['page'] }, signal)); await new Promise(resolve => setTimeout(resolve, 1000)); assert.equal(failures, 4, 'each of the two groups twice, never more')
  failing(99, 403); await assert.rejects(loadGscReport({ ...period, lists: ['page'] }, signal)); await new Promise(resolve => setTimeout(resolve, 1000)); assert.equal(failures, 2, 'a refusal is not repeated')
  globalThis.fetch = answer; invalidateCachedJson('/api/gsc?')

  // Leaving out the lists a view does not use changes nothing in its report.
  const filters = { ...period, grain: 'Weekly' as const }; const earlier = { start: '2026-10-02', end: '2026-10-31' }
  for (const [mode, scope] of [['traffic'], ['search'], ['keywords'], ['keywords', 'cyber-category']] as ['traffic' | 'search' | 'keywords', string?][]) {
    const build = async (selected: readonly GscListName[], before: readonly GscListName[]) => {
      invalidateCachedJson('/api/gsc?'); const options = { scope, timeline: mode === 'keywords' ? 'Weekly' as const : undefined }
      const current = await loadGscReport({ ...period, ...options, lists: selected }, signal) as never; const previous = await loadGscReport({ ...earlier, scope, lists: before }, signal) as never
      if (mode === 'traffic') return buildTrafficReport(current, previous, filters, earlier.start)
      if (mode === 'search') return buildSearchMetricsReport(current, previous, filters, earlier.start)
      const base = buildKeywordsReport(current, previous, filters, earlier.start); return scope ? scopedReport(base, current, previous) : base
    }
    const needed = gscLists(mode, Boolean(scope)); const comparison: GscListName[] = ['totals', 'date', 'query', 'page']
    assert.equal(JSON.stringify(await build(needed.selected, needed.before)), JSON.stringify(await build(GSC_LISTS, comparison)), `${mode} ${scope ?? ''}`)
  }
  console.log('GSC parts: all checks passed')
}
void main().catch(error => { console.error(error); process.exitCode = 1 })
