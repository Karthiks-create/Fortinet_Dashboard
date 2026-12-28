/** Files and complete lists prepared in the browser equal the server's, and stay with the session that asked. Offline, invented data. */
import assert from 'node:assert/strict'
import Module from 'node:module'
import path from 'node:path'
import type { ResolvedDeck } from '../lib/report-types'

// The API routes read their cookies as they do in the Cloudflare Worker, without a Next.js server.
const resolver = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string }; const resolve = resolver._resolveFilename
resolver._resolveFilename = function (request, ...rest) { return resolve.call(this, request === 'next/headers' ? path.join(process.cwd(), 'cloudflare', 'next-headers.ts') : request, ...rest) }
Object.assign(process.env, { AUTH_SESSION_SECRET: 'a-secret-used-only-in-this-test-0123456789', DEMO_SHARED_PASSWORD: 'a password used only in this test', GSC_SITE_URL: 'https://example.test/', GSC_ROW_LIMIT: '1000', SHARED_STORAGE: '' })

const LIMIT = 1000; const NOW = 2600; const BEFORE = 2300
const names = ['fortinet vpn', 'fortigate 60f', 'what is sase', '=cmd()', 'a "quoted", name', '-minus', 'fortnite', 'sd wan', 'ファイアウォール', 'fortient']
const row = (index: number, scale: number) => { const impressions = (index % 97) * scale; const clicks = Math.floor(impressions / (3 + (index % 5))); return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? 1 + ((index * 7) % 350) / 10 : 0 } }
const google = async (body: Record<string, unknown>) => {
  const before = body.startDate === '2026-10-01'; const pairs = (body.dimensions as string[]).length === 2; const from = Number(body.startRow ?? 0)
  // Google repeats a row at the start of the second page now and then.
  const at = (index: number) => { const id = before ? index + 150 : index; return { keys: [`${names[id % names.length]} ${id}`, ...(pairs ? [`https://example.test/${id % 40}`] : [])], ...row(id, before ? 9 : 10) } }
  const size = before ? BEFORE : NOW; const rows = Array.from({ length: Math.max(0, Math.min(LIMIT, size - from)) }, (_, index) => at(from === LIMIT && index === 0 ? 5 : from + index))
  return { rows }
}

let passed = 0
async function test(name: string, run: () => Promise<void> | void) { await run(); passed += 1; console.log(`PASS ${name}`) }

async function main() {
  const { withRequest } = await import('../cloudflare/next-headers'); const auth = await import('../lib/auth'); const store = await import('../lib/ai-dataset-store'); const lists = await import('../lib/gsc-rows')
  const { GET } = await import('../app/api/claude/dataset/route'); const { rowsInBrowser, forgetRows } = await import('../lib/dataset-rows'); const { csvChunks, datasetWorkbook, fileName, tableOf } = await import('../lib/dataset-files')
  lists.setGscTransportForTests(google)
  const session = auth.createSession(); const owner = auth.sessionOwnerKey(session); let cookie = session; const asked: string[] = []
  const call = async (query: string) => { const request = new Request(`https://x.test${query}`, { headers: { cookie: `${auth.SESSION_COOKIE}=${cookie}` } }); return withRequest(request, () => GET(request)) }
  globalThis.fetch = (async (input: string) => { asked.push(input); return call(input) }) as typeof fetch

  const now = { start: '2026-11-01', end: '2026-11-30' }; const october = { start: '2026-10-01', end: '2026-10-31' }
  const metric = [{ key: 'clicks', label: 'Clicks', type: 'integer' as const }, { key: 'impressions', label: 'Impressions', type: 'integer' as const }, { key: 'ctr_pct', label: 'CTR', type: 'percent' as const }, { key: 'avg_position', label: 'Average position', type: 'position' as const }]
  const make = async (list: 'keywords' | 'pairs', sortBy: string, compared: boolean, direction?: 'asc' | 'desc') => {
    const dimensions = list === 'pairs' ? ['query', 'page'] : ['query']; const current = { ...now, dimensions }; const previous = compared ? { ...october, dimensions } : null; const log = new lists.GscRequestLog()
    const rows = (await lists.fetchRows(log, current)).rows; const earlier = previous ? (await lists.fetchRows(log, previous)).rows : []; const all = sortBy === 'click_change' ? [...rows, ...lists.lostRows(rows, earlier)] : rows
    const columns = [{ key: 'query', label: 'Keyword', type: 'text' as const }, ...(list === 'pairs' ? [{ key: 'page', label: 'Page', type: 'text' as const }] : []), ...metric, ...(list === 'keywords' ? [{ key: 'brand', label: 'Brand', type: 'text' as const }, { key: 'brand_term', label: 'Term', type: 'text' as const, exportOnly: true }] : []), ...(compared ? [{ key: 'prev_clicks', label: 'Previous clicks', type: 'integer' as const }, { key: 'click_change', label: 'Change', type: 'integer' as const }, { key: 'position_change', label: 'Position change', type: 'position' as const }] : [])]
    return lists.saveCompleteList({ owner, kind: list, role: 'full', title: 'All retrieved keywords', range: now, columns, coverage: { rows: all.length, gscRequests: 0, truncated: false, note: '' } }, { list, current, previous, sortBy, direction, clientId: 'fortinet' }, all, new Map(earlier.map(item => [item.key, item])), { key: `${list}${sortBy}`, rowKey: 'query' })
  }
  const text = async (response: Response) => Buffer.from(await response.arrayBuffer()).toString('utf8')

  for (const [list, sortBy, compared, direction] of [['keywords', 'clicks', false], ['keywords', 'click_change', true, 'asc'], ['keywords', 'position', true], ['keywords', 'impressions', false, 'asc'], ['pairs', 'clicks', false]] as ['keywords' | 'pairs', string, boolean, 'asc' | 'desc' | undefined][])
    await test(`complete list (${list}, ${sortBy}${compared ? ', compared' : ''}): the browser's file equals the server's`, async () => {
      const dataset = store.describeDataset(await make(list, sortBy, compared, direction)); assert.equal(dataset.onDemand, true); asked.length = 0
      const rows = (await rowsInBrowser(dataset))!; assert.equal(rows.length, dataset.totalRows); assert.deepEqual(rows.slice(0, 25), dataset.preview)
      assert(asked.every(item => /rows=(?:plan|current|previous)/.test(item)), 'only Google\'s answers are asked for'); assert.equal(await rowsInBrowser(dataset), rows, 'the list is kept')
      const file = ['\uFEFF', ...csvChunks(tableOf(dataset, rows))].join(''); const server = await call(`/api/claude/dataset?id=${dataset.id}&format=csv`)
      assert.equal(file, await text(server)); assert.equal(server.headers.get('content-disposition'), `attachment; filename="${fileName(dataset, 'csv')}"`)
      if (list === 'keywords') assert(file.includes(`"'=cmd() 3"`) || file.includes(`'=cmd() 3`), 'formulas stay text'); if (sortBy === 'click_change') assert(rows.length > NOW - 1, 'keywords that disappeared are included')
    })

  await test('short tables need no server; Excel files are the same', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({ query: `${names[index % 10]}`, ctr_pct: index / 3, note: index % 2 ? null : 'x, "y"' }))
    const dataset = store.describeDataset(store.saveDataset({ owner, kind: 'keywords', role: 'result', title: 'Top 12 keywords', range: now, columns: [{ key: 'query', label: 'Keyword', type: 'text' }, { key: 'ctr_pct', label: 'CTR', type: 'percent' }, { key: 'note', label: 'Note', type: 'text' }], coverage: { rows: 12, gscRequests: 0, truncated: false, note: '' }, rows }))
    // As it arrives in the browser.
    const sent = JSON.parse(JSON.stringify(dataset)) as typeof dataset; asked.length = 0; const table = tableOf(sent, (await rowsInBrowser(sent))!); assert.equal(asked.length, 0)
    assert.equal(`\uFEFF${[...csvChunks(table)].join('')}`, await text(await call(`/api/claude/dataset?id=${dataset.id}&format=csv`)))
    assert(Buffer.from(datasetWorkbook(table)).equals(Buffer.from(await (await call(`/api/claude/dataset?id=${dataset.id}&format=xlsx`)).arrayBuffer())))
    const long = store.describeDataset(store.saveDataset({ owner, kind: 'keywords', title: 'Long', range: now, columns: dataset.columns, coverage: dataset.coverage, rows: Array.from({ length: 40 }, () => rows[0]) })); assert.equal(rowsInBrowser(long), null, 'the server supplies what the page does not have')
  })

  await test('parts of a list are only for the session that asked, and only real parts', async () => {
    const list = await make('keywords', 'clicks', false); forgetRows()
    assert.equal((await call(`/api/claude/dataset?id=${list.id}&rows=previous`)).status, 400); for (const page of ['-1', '1.5', '20', 'x']) assert.equal((await call(`/api/claude/dataset?id=${list.id}&rows=current&page=${page}`)).status, 400)
    cookie = auth.createSession(); for (const part of ['plan', 'current']) assert.equal((await call(`/api/claude/dataset?id=${list.id}&rows=${part}`)).status, 404)
    await assert.rejects(rowsInBrowser(store.describeDataset(list))!); cookie = 'none'; assert.equal((await call(`/api/claude/dataset?id=${list.id}&rows=plan`)).status, 401); cookie = session
    const plan = await (await call(`/api/claude/dataset?id=${list.id}&rows=plan`)).json(); assert.deepEqual(Object.keys(plan).sort(), ['brand', 'maxPages', 'rowLimit', 'shape']); assert(!JSON.stringify(plan).includes(owner) && !JSON.stringify(plan).includes('example.test'))
    assert((await rowsInBrowser(store.describeDataset(list)))!.length > 2000, 'a failed attempt is not kept')
  })

  await test('PowerPoint: the browser\'s file has the slides of the server\'s; long insights get their own slide', async () => {
    const { default: PptxGenJS } = await import('pptxgenjs'); const { deckPptx } = await import('../lib/deck-pptx'); const fs = await import('node:fs'); const { default: JSZip } = await import('jszip')
    const deck = { title: 'Compare clicks', subtitle: 'Clicks', rangeLabel: 'Nov 2026', answer: 'Clicks **rose**.', findings: ['One.', 'Two.'], recommendations: ['Do this.'], details: [], layout: { primary: [0], sections: [] }, slides: [{ type: 'data_table', title: 'Table', columns: [{ key: 'a', label: 'A', type: 'text' }], rows: [{ a: 'x & y' }], totalRows: 1 }] } as unknown as ResolvedDeck
    const slides = async (logo: Parameters<typeof deckPptx>[2], value = deck) => { const zip = await JSZip.loadAsync(await deckPptx(new PptxGenJS(), value, logo).write({ outputType: 'uint8array' }) as Uint8Array); const found = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)); return Promise.all(found.map(name => zip.file(name)!.async('string'))) }
    const image = fs.readFileSync('public/leadwalnut.png').toString('base64'); const plain = (parts: string[]) => parts.map(part => part.replace(/descr="[^"]*"/g, '').replace(/name="[^"]*"/g, ''))
    const browser = await slides({ data: `data:image/png;base64,${image}` }); assert.deepEqual(plain(browser), plain(await slides({ path: 'public/leadwalnut.png' }))); assert.equal(browser.length, 4); assert.match(browser[0], /<p:pic>/)
    const many = await slides(null, { ...deck, findings: Array.from({ length: 6 }, () => 'A finding with many words. '.repeat(12)) }); assert.equal(many.length, 5); assert.match(many[2], /Insights/)
  })

  await test('an answer that was cut off ends with a complete sentence', async () => {
    const { completeSentences } = await import('../lib/anthropic-ask')
    assert.equal(completeSentences('All of it.'), 'All of it.'); assert.equal(completeSentences('First one. Second, with {{clicks:total}} and'), 'First one.')
    assert.equal(completeSentences('Clicks rose.\n\nKey findings:\n- One is {{clicks:total}}.\n- Two is'), 'Clicks rose.\n\nKey findings:\n- One is {{clicks:total}}.'); assert.equal(completeSentences('Clicks rose.\n\nRecommendations:\n- Impro'), 'Clicks rose.'); assert.equal(completeSentences('Clicks rose vs. the'), ''); assert.equal(completeSentences('Clicks rose.\n1. Impr'), 'Clicks rose.'); assert.equal(completeSentences(''), '')
  })

  await test('the Worker finishes a request that the browser left', async () => {
    const { default: worker } = await import('../cloudflare/worker'); const kept: Promise<unknown>[] = []
    const response = await worker.fetch(new Request('https://x.test/api/claude/dataset?id=none'), {}, { waitUntil: work => { kept.push(work) } }); assert.equal(response.status, 401); assert.equal(kept.length, 1); await kept[0]
  })
  console.log(`${passed} answer file checks passed.`)
}
main().catch(error => { console.error(error); process.exit(1) })
