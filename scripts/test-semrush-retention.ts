/** Semrush data: kept for one month per part, paid requests with their limits, and nothing of it for AI providers. Offline, invented data. */
import { OVERVIEW, snapshot } from './semrush-fixture'
import assert from 'node:assert/strict'
import http from 'node:http'
import { startFakeUpstash } from './fake-upstash'

const environment = process.env as Record<string, string | undefined>; const DAY = 86_400_000; const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
let passed = 0; let failures = 0
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`) } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`) } }

/** Stands in for the report service of Semrush. */
async function semrush() {
  const fake = { url: '', paid: [] as { report: string; params: Record<string, unknown> }[], left: 43_640, units: 10, text: 'Domain;Rank;Organic Keywords;Organic Traffic;Organic Cost\r\nfortinet.com;40;2000;5000;300', close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }) }
  const server = http.createServer((request, response) => { let body = ''; request.on('data', part => { body += part }).on('end', () => {
    const message = JSON.parse(body || '{}'); const reply = (result: unknown) => void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    if (message.method === 'tools/list') return reply({ tools: [{ name: 'execute_report' }] }); if (message.method !== 'tools/call') return reply({})
    fake.paid.push(message.params.arguments); fake.left -= fake.units; reply({ content: [{ type: 'text', text: fake.text }], metadata: { usage: { api_units: fake.units, api_units_left: fake.left } } })
  }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); fake.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`; return fake
}

async function main() {
  const [store, provider] = await Promise.all([startFakeUpstash(), semrush()])
  const snapshots = await import('../lib/semrush-snapshots'); const { validateSnapshot, splitSnapshot, storeParts, semrushStock, semrushKeepUntil, resetSharedSnapshots } = snapshots; const { retrieveSemrush, semrushRefreshStatus, semrushDatasets, semrushCost, semrushParams } = await import('../lib/semrush-live-service'); const { confirmSemrushBalance, semrushLedger, semrushLimits } = await import('../lib/semrush-budget'); const { keyPrint, setSemrushKeyForTests } = await import('../lib/semrush-balance'); const access = await import('../lib/provider-access')
  const only = (...items: unknown[]) => { environment.SEMRUSH_SNAPSHOT_JSON = JSON.stringify(items) }

  await test('Each part ends 30 days after its own retrieval; a newer part does not extend an older one', async () => {
    const mixed = snapshot('2026-11', ago(29)); mixed.datasets[0].retrievedAt = ago(31); mixed.data = mixed.data.map((row, index) => ({ ...row, _retrieved_at: index ? ago(2) : ago(30.01) })) as never; only(mixed, snapshot('current', ago(29.9)))
    const stock = await semrushStock(); assert.equal(stock.ended, true); const [month] = stock.months; assert.equal(month.data[0].organic_keywords, undefined, 'the overview is over'); assert.equal(month.data.length, 21, 'its keywords are not'); assert.deepEqual(month.datasets!.map(item => item.report), ['domain_organic_subdomains', 'resource_organic_unique']); assert.equal(stock.current!.data[0].organic_keywords, OVERVIEW.organic_keywords)
    only(snapshot('2026-11', ago(40)), snapshot('current', 'no date')); const gone = await semrushStock(); assert.deepEqual([gone.months.length, gone.current, gone.ended], [0, null, true]); assert.equal(await snapshots.readSnapshot('2026-11'), null)
  })
  await test('Only a longer, whole number of days extends the period', () => { for (const value of ['', '7', '-1', '45.5', 'forever']) { environment.SEMRUSH_EXTENDED_RETENTION_DAYS = value; assert.equal(semrushKeepUntil('2026-12-01T00:00:00Z'), Date.parse('2026-12-31T00:00:00Z'), value) } environment.SEMRUSH_EXTENDED_RETENTION_DAYS = '365'; assert.equal(semrushKeepUntil('2026-12-01T00:00:00Z'), Date.parse('2027-12-01T00:00:00Z')); delete environment.SEMRUSH_EXTENDED_RETENTION_DAYS })
  await test('Shared storage deletes each part itself, and nothing is stored after its end', async () => {
    only(); Object.assign(environment, { SHARED_STORAGE: 'redis', KV_REST_API_URL: store.url, KV_REST_API_TOKEN: store.token }); const parts = splitSnapshot(validateSnapshot(snapshot('2026-11', ago(20)))); assert.equal(parts.length, 5); parts[4] = { ...parts[4], retrievedAt: ago(31) }; assert.equal(await storeParts(parts), 4)
    for (const [key, entry] of store.data) if (key.includes(':semrush:part:')) assert(Math.abs(entry.expires - Date.parse(parts[0].retrievedAt) - 30 * DAY) < 5000, key)
    const stock = await semrushStock(); assert.equal(stock.months[0].data[0].organic_keywords, OVERVIEW.organic_keywords); assert.equal(stock.months[0].datasets!.length, 2); assert.equal(stock.ended, false)
    for (const [key, entry] of store.data) if (key.includes(':semrush:part:')) entry.expires = Date.now() - 1; resetSharedSnapshots(); const gone = await semrushStock(); assert.deepEqual([gone.months.length, gone.ended], [0, true])
  })
  await test('The history table supplies past months, but never the unfinished one', async () => {
    store.data.clear(); resetSharedSnapshots(); const current = snapshot('current', '2026-12-20T00:00:00.000Z'); environment.SEMRUSH_EXTENDED_RETENTION_DAYS = '3650'; const row = (date: string, keywords: string) => ({ ...OVERVIEW, date, organic_keywords: keywords }); current.datasets.push({ report: 'resource_rank_history', rows: [row('20261215', '3'), row('20261115', '2'), row('20261015', '1')], reportingPeriod: null, retrievedAt: current.retrievedAt, coverage: 'limited', apiUnits: 0 } as never); only(current, snapshot('2026-11', '2026-12-20T00:00:00.000Z'))
    const { months } = await semrushStock(); assert.deepEqual(months.map(item => [item.reportingPeriod, item.data[0].organic_keywords]), [['2026-10', '1'], ['2026-11', OVERVIEW.organic_keywords]], 'a month with its own overview keeps it'); delete environment.SEMRUSH_EXTENDED_RETENTION_DAYS; only()
  })

  const flags = ['SEMRUSH_LIVE_RETRIEVAL_ENABLED', 'SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED', 'SEMRUSH_METERED_REQUESTS_ENABLED', 'SEMRUSH_METERED_REQUESTS_AUTHORIZED']; const kind = (name: string) => (error: unknown) => (error as { kind?: string }).kind === name
  await test('Plans: the approved sizes and prices; the keyword gap waits for approved competitors', () => {
    const plans = semrushDatasets(); assert(!plans.includes('domain_domains')); assert.deepEqual(Object.fromEntries(plans.map(id => [id, semrushCost(id, null)])), { domain_rank: 10, resource_rank_history: 130, resource_organic: 1000, resource_organic_new: 200, resource_organic_lost: 200, resource_organic_rise: 200, resource_organic_fall: 200, resource_organic_unique: 500, domain_organic_subdomains: 100, domain_organic_organic: 400, domain_ranks: 100 }); assert.equal(plans.reduce((sum, id) => sum + semrushCost(id, null), 0) + 1200, 4240)
    assert.equal(semrushCost('resource_organic', '2026-10'), 250); assert.throws(() => semrushCost('resource_rank_history', '2026-10'), /latest data/); assert.equal(semrushParams('resource_organic_lost', null).display_positions, 'lost'); assert.equal('database' in semrushParams('domain_ranks', null), false)
  })
  await test('Another key than the approved one: nothing is sent, and the reason is named', async () => {
    Object.assign(environment, Object.fromEntries(flags.map(name => [name, 'true'])), { SEMRUSH_API_KEY: 'semrtk-invented-UDW8', SEMRUSH_MCP_URL: `${provider.url}/mcp` }); await semrushLedger.init([]); const status = await semrushRefreshStatus(); assert.equal(status.enabled, false); assert.match(status.reason!, /not the one approved/); assert.deepEqual([status.monthlyLimit, status.dailyLimit, status.perRequest], [semrushLimits().monthly, 2500, 1200])
    await assert.rejects(retrieveSemrush({ report: 'domain_rank', confirmedUnits: 10 }), kind('budget')); assert.equal(provider.paid.length, 0)
  })
  await test('With a confirmed balance: one request, stored with its end, reused; a balance that does not fit stops everything', async () => {
    environment.SEMRUSH_API_KEY = 'semrtk-invented-rpdr'; setSemrushKeyForTests('semrtk-invented-rpdr'); await assert.rejects(retrieveSemrush({ report: 'domain_rank', confirmedUnits: 10 }), kind('budget')); await confirmSemrushBalance({ units: provider.left, key: keyPrint() }); assert.equal((await semrushRefreshStatus()).enabled, true); await assert.rejects(retrieveSemrush({ report: 'domain_rank', confirmedUnits: 11 }), kind('confirmation')); const first = await retrieveSemrush({ report: 'domain_rank', confirmedUnits: 10 }); assert.equal(first.units, 10); assert.equal((await retrieveSemrush({ report: 'domain_rank', confirmedUnits: 10 })).reused, true); assert.equal(provider.paid.length, 1); assert.equal((await semrushLedger.read()).halted, null)
    provider.text = 'Date;Rank;Organic Keywords;Organic Traffic;Organic Cost\r\n20201115;41;1900;4900;290'; provider.units = 130; provider.left = 50_000; await retrieveSemrush({ report: 'resource_rank_history', confirmedUnits: 130 }); assert.equal((await semrushLedger.read()).balanceCheck!.ended, 'increase'); await assert.rejects(retrieveSemrush({ report: 'domain_ranks', confirmedUnits: 100 }), kind('budget')); assert.equal(provider.paid.length, 2); assert((await semrushStock()).current!.data[0].organic_keywords === '2000', 'the overview is kept')
  })
  await test('A failed request leaves the stored data as it was', async () => { await confirmSemrushBalance({ units: provider.left, key: keyPrint() }); await semrushLedger.change(value => { value.balanceCheck!.verifiedAt = new Date().toISOString(); return { value, result: true } }); const before = JSON.stringify(await semrushStock()); provider.text = ''; await assert.rejects(retrieveSemrush({ report: 'domain_ranks', confirmedUnits: 100 }), kind('provider')); resetSharedSnapshots(); assert.equal(JSON.stringify(await semrushStock()), before) })

  await test('AI: Semrush results and conversations about them are refused unless Semrush has agreed', () => {
    const content = (value: unknown) => [{ role: 'user', content: JSON.stringify(value) }]; for (const blocked of [{ cite: 'semrush_rank:snapshot' }, { tool: 'semrush_snapshot', summary: {} }, { source: 'Semrush (third-party estimates)' }]) assert.throws(() => access.assertNoSemrushData(content(blocked)), access.SemrushAiError); access.assertNoSemrushData(content('Semrush estimates are part of the answer, but they are not included here'))
    const talk = [{ role: 'user', content: 'How many keywords?' }, { role: 'assistant', content: 'SEMrush estimates 7,001 organic keywords.' }, { role: 'user', content: 'And clicks?' }]; assert.deepEqual(access.conversationForAi(talk), []); assert.equal(access.conversationForAi(talk.slice(2)).length, 1); environment.SEMRUSH_AI_ACCESS_AUTHORIZED = 'true'; assert.equal(access.conversationForAi(talk).length, 3); delete environment.SEMRUSH_AI_ACCESS_AUTHORIZED
  })
  await Promise.all([store.close(), provider.close()]); console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1
}
void main()
