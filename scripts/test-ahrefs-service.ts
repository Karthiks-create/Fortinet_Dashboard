/** Ahrefs budget, client, data store and reports against local stand-ins. Offline: no Ahrefs request is made and no unit is used. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { AhrefsBudgetError, initLedger, ledgerKey, monthlyCeiling, parseLedger, readAhrefsLedger, requestCeiling, reserveUnits, settleUnits, unitMonth, unitsUsed } from '../lib/ahrefs/budget';
import { AhrefsCostError, maximumUnits, REFRESHABLE_ENDPOINTS, requestFingerprint } from '../lib/ahrefs/catalog';
import { AhrefsError, ahrefsFree, ahrefsPaid, resetAhrefsClient } from '../lib/ahrefs/client';
import { ahrefsData, AhrefsDataError, needsFile, parseInventory, readDatasets, resetAhrefsData, toRankRow, uploadDatasets, withLivePositions, type AhrefsData } from '../lib/ahrefs/datasets';
import { retrieveSnapshot } from '../lib/ahrefs/rankings';
import { refreshDataset, refreshIds, refreshParams, refreshStatus } from '../lib/ahrefs/refresh';
import { AHREFS_REPORT_IDS, buildAhrefsReport, movements, placement, type AhrefsReportQuery } from '../lib/ahrefs/reports';
import type { ReportPayload } from '../lib/provider-report';
import { ahrefsReportsEnabled } from '../lib/provider-access';
import { journalEntries } from './ahrefs';
import { startFakeUpstash } from './fake-upstash';

const environment = process.env as Record<string, string | undefined>;
if (process.argv[2] === 'instance') {
  let reserved = 0; void (async () => { for (let i = 0; i < 10; i += 1) try { await reserveUnits({ fingerprint: `${process.argv[3]}-${i}`, endpoint: '/x', maximum: 100, providerUsed: 0, providerReadAt: new Date().toISOString() }); reserved += 1; } catch (error) { if (!(error instanceof AhrefsBudgetError) || !/ceiling/.test(error.reason)) throw error; } console.log(`reserved=${reserved}`); })();
} else void main();

let passed = 0; let failures = 0;
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`); } }
const blocked = (pattern: RegExp) => (error: unknown) => error instanceof AhrefsBudgetError && pattern.test(error.reason); const kind = (wanted: string) => (error: unknown) => error instanceof AhrefsError && error.kind === wanted;

type Answer = { status?: number; body?: unknown; actual?: number | null; drop?: boolean };
async function fakeAhrefs() {
  const fake = { url: '', calls: [] as { path: string; params: URLSearchParams }[], keyUsed: 0, workspaceUsed: 1000, tracked: [] as { keyword: string; volume: number }[], hide: '', paid: (() => ({})) as (path: string) => Answer, chargeFree: 0, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url!, 'http://x'); const at = url.pathname.replace('/v3', ''); fake.calls.push({ path: at, params: url.searchParams }); assert.equal(request.headers.authorization, 'Bearer test-key');
    const send = (body: unknown, units: number | null = 0, status = 200) => response.writeHead(status, { 'content-type': 'application/json', ...(units === null ? {} : { 'x-api-units-cost-total-actual': String(units) }) }).end(JSON.stringify(body));
    if (at === '/subscription-info/limits-and-usage') return send({ limits_and_usage: { units_limit_workspace: 2_000_000, units_usage_workspace: fake.workspaceUsed, units_usage_api_key: fake.keyUsed, units_limit_api_key: null, usage_reset_date: '2099-01-01T00:00:00Z' } }, fake.chargeFree);
    if (at === '/management/project-keywords') return send({ keywords: fake.tracked.map(({ keyword }) => ({ keyword, tags: [] })) });
    if (at === '/rank-tracker/overview') { const where = JSON.parse(url.searchParams.get('where')!) as { and?: { is: [string, number] }[]; is?: [string, number] }; const rules = where.and?.map(item => item.is) ?? [where.is!]; const rows = fake.tracked.filter(row => row.keyword !== fake.hide && rules.every(([op, limit]) => op === 'gte' ? row.volume >= limit : row.volume < limit)); return send({ overviews: rows.slice(0, 500).map(row => ({ ...row, position: 3, best_position_kind: 'organic', url: 'https://www.example.com/a', serp_updated: '2026-12-20T00:00:00Z', serp_features: [] })) }); }
    const answer = fake.paid(at); if (answer.drop) return request.socket.destroy(); const actual = answer.actual === undefined ? 50 : answer.actual; if (actual) fake.keyUsed += actual; return send(answer.body ?? { ok: true }, actual, answer.status);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); fake.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`; return fake;
}

async function main() {
  const [store, ahrefs, root] = await Promise.all([startFakeUpstash(), fakeAhrefs(), fs.mkdtemp(path.join(os.tmpdir(), 'ahrefs-'))]);
  for (const name of Object.keys(environment)) if (/^(AHREFS_|GA4_|VERCEL)/.test(name)) delete environment[name];
  const connected = { SHARED_STORAGE: 'redis', KV_REST_API_URL: store.url, KV_REST_API_TOKEN: store.token };
  const reset = (extra: Record<string, string> = {}) => {
    for (const name of Object.keys(environment)) if (/^AHREFS_/.test(name)) delete environment[name];
    Object.assign(environment, connected, { AHREFS_API_KEY: 'test-key', AHREFS_TEST_BASE_URL: ahrefs.url, AHREFS_LIVE_REQUESTS_ENABLED: 'true', AHREFS_PAID_REQUESTS_ENABLED: 'true', AHREFS_PAID_REQUESTS_AUTHORIZED: 'true', AHREFS_DATA_DIR: path.join(root, 'none'), ...extra });
    store.data.clear(); store.intercept = undefined; Object.assign(ahrefs, { calls: [], keyUsed: 0, workspaceUsed: 1000, paid: () => ({}), chargeFree: 0, hide: '' }); resetAhrefsClient(); resetAhrefsData();
  };
  const fresh = () => initLedger([]); const stats = { target: 'fortinet.com', mode: 'subdomains', date: '2026-12-22' }; const paidCalls = () => ahrefs.calls.filter(call => call.path.startsWith('/site-explorer')).length;
  const reserve = (fingerprint: string, maximum = 100, extra: Partial<Parameters<typeof reserveUnits>[0]> = {}) => reserveUnits({ fingerprint, endpoint: '/site-explorer/anchors', maximum, providerUsed: 0, providerReadAt: new Date().toISOString(), ...extra });

  await test('Prices: the verified requests cost at most what was estimated', () => {
    const at = new Date('2026-12-23T12:00:00Z'); const price = (id: string) => maximumUnits(`/site-explorer/${id}`, refreshParams(`/site-explorer/${id}`, at));
    assert.deepEqual(['metrics-history', 'keywords-history', 'refdomains-history', 'domain-rating-history', 'backlinks-stats', 'organic-keywords', 'top-pages', 'organic-competitors', 'metrics-by-country', 'refdomains', 'all-backlinks', 'broken-backlinks', 'anchors', 'ai-responses-count', 'crawled-pages'].map(price), [50, 50, 50, 50, 50, 2400, 2400, 300, 390, 500, 400, 200, 175, 105, 600]);
    const plan = refreshIds(at).map(id => maximumUnits(`/site-explorer/${id.split('@')[0]}`, refreshParams(id, at))); assert.equal(plan.reduce((sum, value) => sum + value, 0), 7930, 'the plan of the audit'); assert(Math.max(...plan) <= requestCeiling() && 7930 <= monthlyCeiling()); assert.equal(refreshParams('ai-responses-count@2026-10', at).date, '2026-10-31'); assert.equal(refreshParams('organic-keywords', at).date, '2026-11-30'); assert.throws(() => refreshParams('ai-responses-count@2025-01', at), kind('disabled'));
    assert.equal(maximumUnits('/keywords-explorer/overview', { country: 'us', keywords: 'a,b,c,d,e', select: 'keyword,volume,difficulty,traffic_potential,cpc,parent_topic,intents' }), 215);
  });
  await test('Prices: anything unknown is refused', () => {
    for (const [endpoint, params] of [['/site-explorer/unknown', {}], ['/site-explorer/anchors', { select: 'anchor,secret_field', limit: 10 }], ['/site-explorer/anchors', { select: 'anchor' }], ['/site-explorer/anchors', { select: 'anchor', limit: 501 }], ['/site-explorer/anchors', { limit: 10 }], ['/site-explorer/anchors', { select: 'anchor', limit: 10, where: '{}' }], ['/site-explorer/anchors', { select: 'anchor', limit: 10, order_by: 'other:desc' }], ['/site-explorer/metrics-history', { select: 'date', date_from: '2026-01-01', date_to: '2026-12-01', history_grouping: 'daily' }], ['/site-explorer/anchors', { select: 'constructor', limit: 10 }]] as const) assert.throws(() => maximumUnits(endpoint, params as never), AhrefsCostError, JSON.stringify(params));
    assert(!REFRESHABLE_ENDPOINTS.includes('/keywords-explorer/overview')); assert.equal(requestFingerprint('/a', { x: 1, y: 'b' }), requestFingerprint('/a', { y: 'b', x: '1' }));
  });

  await test('Off by default: neither free nor paid requests leave the server', async () => {
    reset(); for (const name of ['AHREFS_LIVE_REQUESTS_ENABLED', 'AHREFS_PAID_REQUESTS_ENABLED', 'AHREFS_PAID_REQUESTS_AUTHORIZED']) delete environment[name]; await fresh();
    await assert.rejects(ahrefsFree('/management/projects'), kind('disabled')); await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }), kind('disabled'));
    environment.AHREFS_PAID_REQUESTS_ENABLED = 'true'; environment.AHREFS_LIVE_REQUESTS_ENABLED = 'true'; await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }), kind('disabled')); assert.equal(ahrefs.calls.length, 0);
  });
  await test('Paid request: confirmation of the exact maximum is required', async () => { reset(); await fresh(); for (const confirmedUnits of [0, 49, 51, NaN]) await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits }), kind('confirmation')); assert.equal(ahrefs.calls.length, 0); });
  await test('Paid request: reserved before it is sent, then settled at the actual cost', async () => {
    reset(); await fresh(); const params = refreshParams('/site-explorer/metrics-history'); let during = 0; ahrefs.paid = () => { during = parseLedger(String(store.data.get(ledgerKey())!.value)).entries[0].reserved; return { actual: 44 }; };
    const result = await ahrefsPaid('/site-explorer/metrics-history', params, { confirmedUnits: 50 }); assert.equal(during, 50); assert.equal(result.units, 44); const ledger = await readAhrefsLedger(); assert.equal(unitsUsed(ledger), 44); const [entry] = ledger.entries; assert(entry.status === 'settled' && entry.createdAt && entry.settledAt && entry.endpoint && entry.fingerprint, 'audit record'); assert(!JSON.stringify(ledger).includes('test-key'));
  });
  await test('Fail closed: no store, no ledger, damaged ledger, store not answering', async () => {
    const attempt = () => ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 });
    reset(); await assert.rejects(attempt(), blocked(/ledger missing/)); store.data.set(ledgerKey(), { value: '{"version":1}', expires: Infinity }); await assert.rejects(attempt(), blocked(/damaged/)); store.intercept = () => { throw new Error('drop'); }; await assert.rejects(attempt(), blocked(/shared budget storage/));
    delete environment.SHARED_STORAGE; await assert.rejects(attempt(), blocked(/not available/)); assert.equal(paidCalls(), 0);
  });
  await test('No answer: nothing is repeated and the full reservation stays booked', async () => {
    reset(); await fresh(); ahrefs.paid = () => ({ drop: true }); await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }), kind('unavailable')); assert.equal(paidCalls(), 1); const ledger = await readAhrefsLedger(); assert.equal(ledger.entries[0].status, 'uncertain'); assert.equal(unitsUsed(ledger), 50);
    await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }), blocked(/already made/)); assert.equal(paidCalls(), 1);
  });
  await test('Unclear or refused: 500 without a cost stays booked, a clear refusal is released', async () => {
    reset(); await fresh(); ahrefs.paid = () => ({ status: 500, actual: null }); await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 })); assert.equal((await readAhrefsLedger()).entries[0].status, 'uncertain');
    reset(); await fresh(); ahrefs.paid = () => ({ status: 403, actual: null }); await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }), kind('authorization')); assert.equal(unitsUsed(await readAhrefsLedger()), 0); assert.equal(paidCalls(), 1);
    reset(); await fresh(); ahrefs.paid = () => ({ actual: null }); await ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }); assert.equal(unitsUsed(await readAhrefsLedger()), 50, 'success without a reported cost');
  });
  await test('A cost above the maximum stops all paid requests', async () => { reset(); await fresh(); ahrefs.paid = () => ({ actual: 90 }); await ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }); assert.equal(unitsUsed(await readAhrefsLedger()), 90); await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', { ...stats, date: '2026-12-21' }, { confirmedUnits: 50 }), blocked(/stopped/)); });
  await test('Duplicates: the same request cannot run twice, at once or later', async () => { reset(); await fresh(); const results = await Promise.allSettled(Array.from({ length: 5 }, () => ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }))); assert.equal(results.filter(item => item.status === 'fulfilled').length, 1); assert.equal(paidCalls(), 1); await assert.rejects(reserve(requestFingerprint('/site-explorer/backlinks-stats', stats), 50, { refresh: true }), blocked(/already made/)); });
  await test('Limits: monthly ceiling and 300 units per question', async () => {
    reset(); await fresh(); await assert.rejects(reserve('big', 2_401), blocked(/per request/)); for (let part = 0; part < 4; part += 1) await reserve(`part ${part}`, 2_400); await assert.rejects(reserve('over', 401), blocked(/ceiling/)); store.data.clear(); await fresh(); await reserve('q1', 200, { interactionId: 'question' }); await assert.rejects(reserve('q2', 101, { interactionId: 'question' }), blocked(/per question/)); await reserve('q3', 100, { interactionId: 'question' }); await reserve('q4', 300, { interactionId: 'other' });
    environment.AHREFS_MONTHLY_UNIT_LIMIT = 'unlimited'; await assert.rejects(reserve('x', 1), blocked(/ceiling/), 'an invalid limit means none'); ahrefs.workspaceUsed = 1_999_990; delete environment.AHREFS_MONTHLY_UNIT_LIMIT; await assert.rejects(ahrefsPaid('/site-explorer/backlinks-stats', stats, { confirmedUnits: 50 }), blocked(/workspace/));
  });
  await test('Parallel servers cannot exceed the ceiling together', async () => {
    reset({ AHREFS_MONTHLY_UNIT_LIMIT: '1200' }); await fresh(); const run = (name: string) => new Promise<number>((resolve, reject) => { const child = spawn(process.execPath, ['--import', 'tsx', path.resolve('scripts/test-ahrefs-service.ts'), 'instance', name], { env: process.env }); let out = ''; let problem = ''; child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { problem += data; }); child.on('exit', code => code ? reject(new Error(problem)) : resolve(Number(/reserved=(\d+)/.exec(out)![1]))); });
    const counts = await Promise.all(['a', 'b', 'c'].map(run)); assert.equal(counts.reduce((sum, value) => sum + value, 0), 12); assert.equal(unitsUsed(await readAhrefsLedger()), 1200);
  });
  await test('Earlier use: 2,082 units count once, and use outside this application counts too', async () => {
    reset(); const journal = { requests: [{ n: 1, endpoint: '/site-explorer/anchors', params: { limit: 10 }, maximum: 2100, actual: 2082, state: 'done', sentAt: `${unitMonth()}-02T10:00:00.000Z` }] }; const entries = journalEntries(journal);
    assert.deepEqual(await initLedger(entries), { added: 1, used: 2082 }); assert.deepEqual(await initLedger(entries), { added: 0, used: 2082 }); const later = new Date(Date.now() + 1000).toISOString();
    environment.AHREFS_MONTHLY_UNIT_LIMIT = '2182'; await reserve('fits', 100, { providerUsed: 2082, providerReadAt: later }); await assert.rejects(reserve('more', 1, { providerUsed: 2082, providerReadAt: later }), blocked(/ceiling/));
    reset({ AHREFS_MONTHLY_UNIT_LIMIT: '1000' }); await fresh(); await assert.rejects(reserve('outside', 100, { providerUsed: 950 }), blocked(/ceiling/)); await assert.rejects(reserve('unknown', 1, { providerUsed: NaN }), blocked(/unknown/));
    reset(); await initLedger([{ ...entries[0], month: '2026-01' }]); assert.equal(unitsUsed(await readAhrefsLedger()), 0, 'another month does not count');
  });
  await test('Interrupted reservations stay booked; a lost confirmation is settled once', async () => {
    reset(); await fresh(); const old = await reserve('old', 80); const ledger = await readAhrefsLedger(); ledger.entries[0].createdAt = new Date(Date.now() - 20 * 60_000).toISOString(); store.data.get(ledgerKey())!.value = JSON.stringify(ledger); await reserve('new', 10); const after = await readAhrefsLedger(); assert.equal(after.entries[0].status, 'uncertain'); assert.equal(unitsUsed(after), 90); await settleUnits(old.id, { kind: 'settled', units: 1 }); assert.equal(unitsUsed(await readAhrefsLedger()), 90);
    const next = await reserve('lost', 60); let drops = 1; store.intercept = (command, phase) => { if (phase === 'after' && command[0] === 'EVAL' && drops-- > 0) throw new Error('drop'); }; await settleUnits(next.id, { kind: 'settled', units: 55 }); store.intercept = undefined; assert.equal(unitsUsed(await readAhrefsLedger()), 145);
  });

  await test('Free requests: only listed ones, at most 30 a minute, stopped if one is charged', async () => {
    reset(); await assert.rejects(ahrefsFree('/site-explorer/metrics' as never), kind('disabled')); assert.equal(ahrefs.calls.length, 0); const results = await Promise.allSettled(Array.from({ length: 34 }, () => ahrefsFree('/subscription-info/limits-and-usage'))); assert(results.filter(item => item.status === 'fulfilled').length <= 30); assert(results.some(item => item.status === 'rejected' && kind('limit')(item.reason)));
    reset(); ahrefs.chargeFree = 5; await ahrefsFree('/subscription-info/limits-and-usage'); await assert.rejects(ahrefsFree('/management/projects'), kind('disabled')); assert.equal(ahrefs.calls.length, 1);
  });
  await test('Keywords: all 554 in parts, full parts split, without duplicates; gaps are an error', async () => {
    reset(); ahrefs.tracked = Array.from({ length: 554 }, (_, index) => ({ keyword: `keyword ${index}`, volume: index < 240 ? index * 4 : 1000 + index })); const snapshot = await retrieveSnapshot('desktop', '2026-12-23'); assert.equal(snapshot.rows.length, 554); assert.equal(ahrefs.calls.filter(call => call.path === '/rank-tracker/overview').length, 2);
    reset(); ahrefs.tracked = Array.from({ length: 1300 }, (_, index) => ({ keyword: `keyword ${index}`, volume: index % 900 })); assert.equal((await retrieveSnapshot('mobile', '2026-12-23')).rows.length, 1300); assert(ahrefs.calls.some(call => call.params.get('device') === 'mobile'));
    reset(); ahrefs.tracked = ahrefs.tracked.slice(0, 50); ahrefs.hide = 'keyword 7'; await assert.rejects(retrieveSnapshot('desktop', '2026-12-23'), kind('incomplete')); reset(); ahrefs.tracked = Array.from({ length: 501 }, (_, index) => ({ keyword: `k${index}`, volume: 10 })); await assert.rejects(retrieveSnapshot('desktop', '2026-12-23'), kind('incomplete'));
  });

  await test('Free positions: retrieved only for dates the stored files do not reach, then reused; refresh asks again after a minute', async () => {
    reset(); ahrefs.tracked = Array.from({ length: 20 }, (_, index) => ({ keyword: `keyword ${index}`, volume: index })); const row = toRankRow({ keyword: 'keyword 1', position: 2, url: 'https://www.example.com/a' }); const stored: AhrefsData = { synthetic: false, shares: [], purchased: [], snapshots: [{ date: '2026-11-30', device: 'desktop', rows: [row], retrievedAt: '2026-12-01T00:00:00Z' }] }; const asked = () => ahrefs.calls.filter(call => call.path === '/rank-tracker/overview').length;
    delete environment.AHREFS_LIVE_REQUESTS_ENABLED; assert.equal((await withLivePositions(stored, 'desktop', '2026-12-10')).data.snapshots.length, 1); assert.equal(ahrefs.calls.length, 0, 'nothing is requested while live requests are off');
    environment.AHREFS_LIVE_REQUESTS_ENABLED = 'true'; await withLivePositions(stored, 'desktop', '2026-11-30'); await withLivePositions(stored, 'desktop', '2026-10-31'); assert.equal(asked(), 0, 'stored months are not retrieved again');
    const first = (await withLivePositions(stored, 'desktop', '2026-12-10')).data.snapshots.at(-1)!; assert.equal(first.date, '2026-12-10'); assert(first.live && !first.reused && first.retrievedAt); const used = asked(); assert(used > 0); const second = (await withLivePositions(stored, 'desktop', '2026-12-10')).data.snapshots.at(-1)!; assert(second.reused); assert.equal(second.retrievedAt, first.retrievedAt); await withLivePositions(stored, 'desktop', '2026-12-10', true); assert.equal(asked(), used, 'a refresh within a minute shows the same copy');
    const now = Date.now; try { Date.now = () => now() + 120_000; await withLivePositions(stored, 'desktop', '2026-12-10', true); assert(asked() > used); } finally { Date.now = now; } assert.equal(ahrefs.keyUsed, 0); assert(ahrefs.calls.every(call => /^\/(?:rank-tracker|management|subscription-info)\//.test(call.path)), 'only free endpoints'); delete environment.AHREFS_LIVE_REQUESTS_ENABLED;
  });
  await test('Datasets: checksums decide; a changed, missing or unlisted path stops the import', async () => {
    reset(); const directory = path.join(root, 'data'); await fs.mkdir(path.join(directory, 'site-explorer-x'), { recursive: true }); const body = JSON.stringify({ meta: { endpoint: '/site-explorer/anchors', params: {}, country: 'Worldwide', retrievedAt: '2026-12-01T00:00:00Z' }, data: { anchors: [{ anchor: 'invented', links_to_target: 3, refdomains: 2 }] } }); const file = 'site-explorer-x/17.json';
    const inventory = { spentUnits: 0, files: [{ file, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') }] }; await fs.writeFile(path.join(directory, file), body); await fs.writeFile(path.join(directory, 'inventory.json'), JSON.stringify(inventory)); environment.AHREFS_DATA_DIR = directory; assert.equal((await readDatasets()).files.size, 1);
    await uploadDatasets(); environment.AHREFS_DATA_DIR = path.join(root, 'none'); const copy = await readDatasets(); assert.equal(copy.from, 'shared storage'); assert.equal((await ahrefsData()).purchased.length, 1);
    environment.AHREFS_DATA_DIR = directory; await fs.writeFile(path.join(directory, file), body.replace('3', '4')); await assert.rejects(readDatasets(), AhrefsDataError); await fs.rm(path.join(directory, file)); await assert.rejects(readDatasets(), AhrefsDataError);
    for (const name of ['../secret.json', '/etc/x.json', 'a/../../b.json']) assert.throws(() => parseInventory(JSON.stringify({ spentUnits: 0, files: [{ ...inventory.files[0], file: name }] })), AhrefsDataError); assert.throws(() => parseInventory('{'), AhrefsDataError);
  });
  await test('Sixty stored files are read with a few requests: Cloudflare allows 50 for one answer', async () => {
    reset(); const directory = path.join(root, 'many'); await fs.mkdir(path.join(directory, 'site-explorer-x'), { recursive: true }); const files = []; for (let index = 0; index < 60; index += 1) { const body = JSON.stringify({ meta: { endpoint: '/site-explorer/anchors', params: { index }, retrievedAt: '2026-12-01T00:00:00Z' }, data: { anchors: [] } }); const file = `site-explorer-x/${index}.json`; await fs.writeFile(path.join(directory, file), body); files.push({ file, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') }); }
    await fs.writeFile(path.join(directory, 'inventory.json'), JSON.stringify({ spentUnits: 0, files })); environment.AHREFS_DATA_DIR = directory; await uploadDatasets(); environment.AHREFS_DATA_DIR = path.join(root, 'none'); resetAhrefsData(); const original = globalThis.fetch; let requests = 0; globalThis.fetch = (...args) => { requests += 1; return original(...args); };
    try { const copy = await readDatasets(); assert.equal(copy.files.size, 60); assert.equal(copy.from, 'shared storage'); assert(requests <= 12, `${requests} requests`); requests = 0; await refreshStatus(); assert(requests <= 20, `${requests} requests for the refresh options`); } finally { globalThis.fetch = original; }
  });
  await test('Competitor reports load the files they need (they were empty although the data was there)', () => {
    for (const report of ['aio-competitions', 'share-of-voice', 'aio', 'insights'] as const) { assert(needsFile(report, 'desktop', 'rank-tracker/competition-2026-11-30-desktop.json'), report); assert(!needsFile(report, 'desktop', 'rank-tracker/competition-2026-11-30-mobile.json'), report) }
    assert(needsFile('aio-competitions', 'mobile', 'rank-tracker/share-of-voice-2026-12-22-mobile.json')); assert(!needsFile('backlinks', 'desktop', 'rank-tracker/competition-2026-11-30-desktop.json'));
  });
  await test('Upload: Search Console figures kept for a comparison never reach shared storage', async () => {
    reset(); const directory = path.join(root, 'mixed'); const items = ['site-explorer-x/17.json', 'gsc-comparison/november.json'].map(file => { const body = JSON.stringify({ meta: { endpoint: '/site-explorer/anchors', params: {} }, data: { from: file } }); return { file, body, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') }; });
    for (const { file, body } of items) { await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true }); await fs.writeFile(path.join(directory, file), body); } await fs.writeFile(path.join(directory, 'inventory.json'), JSON.stringify({ spentUnits: 7, files: items.map(({ body: _body, ...item }) => item) }));
    environment.AHREFS_DATA_DIR = directory; assert.equal((await uploadDatasets()).files, 1); environment.AHREFS_DATA_DIR = path.join(root, 'none'); const copy = await readDatasets(); assert.deepEqual([...copy.files.keys()], ['site-explorer-x/17.json']); assert.equal(copy.inventory.spentUnits, 7); assert(![...store.data.keys()].some(key => key.includes(items[1].sha256)));
  });
  await test('Refresh: shows costs, spends only once, keeps the result, reuses it for a day', async () => {
    reset(); await fresh(); const directory = path.join(root, 'empty'); await fs.mkdir(directory, { recursive: true }); const body = '{}'; await fs.writeFile(path.join(directory, 'a.json'), body); await fs.writeFile(path.join(directory, 'inventory.json'), JSON.stringify({ spentUnits: 0, files: [{ file: 'a.json', bytes: 2, sha256: createHash('sha256').update(body).digest('hex') }] })); environment.AHREFS_DATA_DIR = directory;
    const status = await refreshStatus(); assert.equal(status.enabled, true); assert.equal(status.options.find(item => item.id === 'anchors')!.maximumUnits, 175); ahrefs.paid = () => ({ actual: 60, body: { anchors: [{ anchor: 'invented', links_to_target: 1, refdomains: 1 }] } });
    assert.deepEqual(await refreshDataset('anchors', 175), { reused: false, units: 60 }); assert.equal((await ahrefsData()).purchased.length, 1); assert.deepEqual(await refreshDataset('anchors', 175), { reused: true, units: 0 }); assert.equal(paidCalls(), 1); await assert.rejects(refreshDataset('../secret', 50));
  });

  // Reports, from invented data
  const synthetic = () => { reset({ AHREFS_SYNTHETIC_DATA: 'true' }); }; const ask = (report: AhrefsReportQuery['report'], extra: Partial<AhrefsReportQuery> = {}) => buildAhrefsReport({ report, range: { start: '2026-11-01', end: '2026-11-30' }, device: 'desktop', ...extra }) as Promise<ReportPayload>;
  await test('Display: off without permission, invented data never on a hosted server', () => { reset(); assert.equal(ahrefsReportsEnabled(), false); environment.AHREFS_REPORTS_ENABLED = 'true'; assert.equal(ahrefsReportsEnabled(), false); environment.AHREFS_DISPLAY_AUTHORIZED = 'true'; assert.equal(ahrefsReportsEnabled(), true); reset({ AHREFS_SYNTHETIC_DATA: 'true' }); assert.equal(ahrefsReportsEnabled(), true); environment.VERCEL = '1'; assert.equal(ahrefsReportsEnabled(), false); delete environment.VERCEL; });
  await test('Reports: all are complete, aligned and marked as invented', async () => {
    synthetic(); for (const id of AHREFS_REPORT_IDS) for (const device of ['desktop', 'mobile'] as const) { const report = await ask(id, { device }); assert(!('unavailable' in report), id); const width = report.metrics.length; assert(/^Synthetic/.test(report.notices[0]) && report.synthetic); assert.equal(report.totals.length, width); assert.equal(report.previous.length, width); assert(report.now.every(point => point.values.length === width)); assert(report.tables.length, id); for (const table of report.tables) assert(table.rows.length && table.rows.every(row => row.values.length === table.metrics.length), `${id} ${table.tab}`); assert.equal(new Set(report.tables.map(table => table.tab)).size, report.tables.length); assert(report.insights.length); JSON.stringify(report, (_, value) => { assert(typeof value !== 'number' || Number.isFinite(value)); return value; }); }
  });
  await test('Reports: AI Overview and organic placements stay apart; groups add up to all keywords', async () => {
    synthetic(); const report = await ask('overall'); const [tracked, ai, ...groups] = report.totals as number[]; const [first, , p4] = groups; assert.deepEqual(report.metrics.slice(2).map(item => item.label), ['Organic Position 1', 'Organic Positions 2–3', 'Organic Positions 4–10', 'Organic Positions 11–20', 'Organic Positions 21–50', 'Organic Positions 51–100']); assert(!report.metrics.some(item => /top/i.test(item.label))); const band = (name: string) => report.bands!.find(item => item.name === name)?.value ?? 0; assert.equal(report.bands!.reduce((sum, item) => sum + item.value, 0), tracked); assert(ai > 0 && first > 0 && p4 > 0 && ai + groups.reduce((sum, value) => sum + value, 0) <= tracked, 'groups never overlap'); assert.equal(band('AI Overview'), ai); assert.equal(band('Organic position 1'), first); assert.equal(band('Organic positions 4–10'), p4);
    assert.deepEqual([null, 'ai_overview', 'organic', 'image'].map((name, index) => placement(toRankRow({ keyword: 'x', position: index ? 1 : null, best_position_kind: name }))), ['none', 'ai', 'organic', 'other']); assert(report.tables.some(table => table.tab === 'Discovered keywords'), 'discovered keywords in their own table'); assert(!report.now.some(point => point.date === '2026-06-30') && report.notices.some(text => /^Rankings are available from Jul/.test(text)), report.notices.join(' | '));
  });
  await test('Reports: requested and measured dates; comparison before the period; desktop and mobile differ', async () => {
    synthetic(); const report = await ask('overall'); assert.equal(report.period.end, '2026-11-30'); assert.equal(report.previousLabel, 'Oct 31, 2026'); assert(report.notices.some(text => /measured on Nov 28, 2026/.test(text))); assert.notDeepEqual(report.tables[0].rows, (await ask('overall', { device: 'mobile' })).tables[0].rows);
    const early = await ask('overall', { range: { start: '2026-05-01', end: '2026-05-31' } }); assert(early.notices.some(text => /^Rankings are available from .* That first measurement is shown\.$/.test(text))); const later = await ask('citation'); assert(later.notices.some(text => /the earliest date available/.test(text)));
  });
  await test('Reports: movement ignores changes of placement type; unranked keywords get no page or section', async () => {
    const row = (keyword: string, position: number | null, best_position_kind = 'organic') => toRankRow({ keyword, position, best_position_kind, url: 'https://www.example.com/x' }); const moves = movements([row('a', 2), row('b', 9), row('c', 1, 'ai_overview'), row('d', null), row('e', 4), row('f', 1)], [row('a', 5), row('b', 3), row('c', 8), row('d', 2), row('e', null)]);
    assert.deepEqual([moves.improved, moves.declined, moves.changed, moves.left, moves.entered].map(list => list.map(item => item.row.keyword)), [['a'], ['b'], ['c'], ['d'], ['e']]); assert.equal(moves.added, 1); assert.equal(row('d', null).url, null);
    synthetic(); const cyber = await ask('cyber'); assert(cyber.tables[0].rows.every(item => item.url?.includes('/resources/cyberglossary/'))); assert(cyber.totals[0]! < (await ask('overall')).totals[0]!); const topic = await ask('cyber-category', { category: 'sase' }); assert(topic.tables.at(-1)!.rows.every(item => item.url?.includes('sase')) && topic.tables[0].rows.length === 1);
  });
  await test('Reports: wording. No citations, share of voice or confirmed losses are claimed', async () => {
    synthetic(); const cited = await ask('citation'); assert(cited.notices.some(text => /not confirmed citations/.test(text))); const versus = await ask('aio-competitions'); assert(versus.notices.some(text => /not a share of voice/.test(text)) && !JSON.stringify(versus.metrics).match(/share/i)); const voice = await ask('share-of-voice'); assert(voice.notices.some(text => /not the share of voice in answers of AI assistants/.test(text)) && voice.metrics.every(item => item.unit === 'percent')); const content = await ask('new-content'); assert(content.notices.some(text => /not a confirmed publication date/.test(text)) && !JSON.stringify([content.metrics, content.tables]).match(/published/i)); const estimate = await ask('organic-estimate', { range: { start: '2025-12-01', end: '2025-12-31' } }); assert(estimate.notices.some(text => /not a confirmed loss/.test(text)) && /Estimated/.test(estimate.metrics[0].label));
  });

  await Promise.all([store.close(), ahrefs.close()]); await fs.rm(root, { recursive: true, force: true }); console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1;
}
