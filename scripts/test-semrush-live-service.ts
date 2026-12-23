/**
 * Paid Semrush requests from the confirmation to the ledger and the stored snapshot, with invented
 * charges and a local stand-in for Semrush. No request reaches Semrush.
 *
 *   npm run test:semrush-live              with a local stand-in for the store
 *   npm run test:semrush-live -- --real    the same tests on the real Upstash store
 *
 * On the real store everything is written under a random test prefix and removed at the end. A guard
 * refuses writes to any other key; production ledgers are only read, to show that they did not change.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import { startFakeUpstash } from './fake-upstash';

const environment = process.env as Record<string, string | undefined>; const ROOT = 'test-semrush-budget'; const real = process.argv.includes('--real'); const child = process.argv[2] === 'instance' ? process.argv[3] : null;
if (!child) for (const name of Object.keys(environment)) if (/^(SEMRUSH_|AHREFS_|GA4_|ANTHROPIC_|KV_|UPSTASH_|SHARED_|VERCEL)/.test(name)) delete environment[name];
const realFetch = globalThis.fetch; let storeUrl = child ? environment.KV_REST_API_URL! : ''; let prefix = child ? environment.TEST_ROOT_PREFIX! : ''; let down = false; let lose = false; let commands = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (storeUrl && url.startsWith(storeUrl)) {
    const body = JSON.parse(String(init?.body)) as unknown[];
    for (const command of (Array.isArray(body[0]) ? body : [body]) as unknown[][]) {
      const name = String(command[0]).toUpperCase(); commands += 1; if (['GET', 'MGET', 'SCAN', 'PING', 'TTL', 'EXISTS', 'SMEMBERS'].includes(name)) continue;
      const keys = name === 'EVAL' ? command.slice(3, 3 + Number(command[2])) : name === 'DEL' ? command.slice(1) : name === 'SET' ? [command[1]] : []; if (!keys.length || !prefix.startsWith(`${ROOT}:`) || !keys.every(key => String(key).startsWith(prefix))) throw new Error(`guard: ${name} outside the test prefix`);
    }
    if (down) throw new Error('simulated: store not reachable');
    const response = await realFetch(input, init); if (lose && String(body[0]).toUpperCase() === 'EVAL') { lose = false; await response.text(); throw new Error('simulated: reply lost'); } return response;
  }
  if (/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return realFetch(input, init);
  throw new Error('guard: this host is not allowed');
}) as typeof fetch;

type Answer = { units?: number | null; status?: number; drop?: boolean; error?: string; text?: string; wait?: number };
async function standIn() {
  const texts: Record<string, string> = {
    domain_rank: 'Domain;Rank;Organic Keywords;Organic Traffic;Organic Cost;X0;X1;X2;X3;X4;X5;X6;X7;X8;X9;XA\r\nfortinet.com;40;2000;5000;300;10;20;30;40;50;60;70;80;90;100;110',
    resource_organic: `Keyword;Position;Url;Traffic (%);Traffic Cost (%)\r\n${Array.from({ length: 5 }, (_, i) => `keyword ${i};${i + 1};https://www.fortinet.com/${i};0.${i}1;0.02`).join('\r\n')}`,
    resource_organic_unique: 'Url;Number of Keywords;Traffic;Traffic (%)\r\nhttps://www.fortinet.com/a;71;92278;9.79',
  };
  const fake = { url: '', paid: 0, balance: '1,110' as string | null, answer: (() => ({})) as () => Answer, requests: [] as { report: string; params: Record<string, unknown> }[], close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
  const server = http.createServer((request, response) => { const chunks: Buffer[] = []; request.on('data', chunk => chunks.push(chunk)).on('end', async () => {
    if (request.url!.startsWith('/users/countapiunits.html')) return response.writeHead(fake.balance === null ? 500 : 200).end(fake.balance ?? 'error');
    const message = JSON.parse(Buffer.concat(chunks).toString() || '{}'); const reply = (result: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...(result as object) }));
    if (message.method === 'tools/list') return reply({ result: { tools: [{ name: 'execute_report' }] } }); if (message.method !== 'tools/call') return reply({ result: {} });
    const { report, params } = message.params.arguments; fake.paid += 1; fake.requests.push({ report, params }); const answer = fake.answer(); if (answer.wait) await new Promise(resolve => setTimeout(resolve, answer.wait)); if (answer.drop) return request.socket.destroy(); if (answer.status) return reply({ error: { code: answer.status, message: 'refused' } }, answer.status);
    const units = answer.units === undefined ? 10 : answer.units; const usage = units === null ? {} : { metadata: { usage: { api_units: units, api_units_left: 1000 } } };
    return reply({ result: answer.error ? { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'validation_failed', message: answer.error }) }], ...usage } : { content: [{ type: 'text', text: answer.text ?? texts[report] }], ...usage } });
  }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); fake.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`; return fake;
}

const reserve = async (fingerprint: string, maximum: number, extra: object = {}) => (await import('../lib/semrush-budget')).semrushLedger.reserve({ fingerprint, endpoint: 'domain_rank', maximum, providerRemaining: 100_000, providerReadAt: new Date().toISOString(), ...extra });
/** A second server: reserves until a limit stops it. */
async function instance() { let count = 0; for (let i = 0; i < 5; i += 1) try { await reserve(`${child}-${i}`, 100); count += 1; } catch (error) { if (!/ceiling/.test((error as { reason?: string }).reason ?? '')) throw error; } console.log(`reserved=${count}`); }

async function command(...parts: (string | number)[]) { const response = await fetch(storeUrl, { method: 'POST', headers: { authorization: `Bearer ${environment.KV_REST_API_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(parts) }); return (await response.json() as { result?: unknown }).result; }
async function keys(match: string) { const found: string[] = []; let cursor = '0'; do { const [next, page] = await command('SCAN', cursor, 'MATCH', match, 'COUNT', 1000) as [string, string[]]; cursor = String(next); found.push(...page); } while (cursor !== '0'); return [...new Set(found)].sort(); }
/** A fingerprint of all production ledgers; their contents are not shown. */
async function production() { const names = (await keys('*')).filter(key => !key.startsWith('test-') && /ledger|budget|guard/i.test(key)); const values = []; for (const key of names) values.push([key, await command('GET', key)]); return { count: names.length, semrush: names.filter(key => /semrush/.test(key)).length, print: createHash('sha256').update(JSON.stringify(values)).digest('hex') }; }

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'semrush-live-')); environment.APP_DATA_DIR = root; const provider = await standIn(); const local = real ? null : await startFakeUpstash();
  if (local) { storeUrl = local.url; environment.KV_REST_API_TOKEN = local.token; } else {
    const known = dotenv.parse(await fs.readFile('.env.shared.local', 'utf8')); storeUrl = (known.KV_REST_API_URL ?? '').trim().replace(/\/+$/, ''); if (!/^https:\/\/[\w-]+\.upstash\.io$/.test(storeUrl) || !known.KV_REST_API_TOKEN) throw new Error('The real store is not configured in .env.shared.local.'); environment.KV_REST_API_TOKEN = known.KV_REST_API_TOKEN.trim();
  }
  Object.assign(environment, { KV_REST_API_URL: storeUrl, SHARED_STORAGE: 'redis' }); const run = `${ROOT}:${randomBytes(8).toString('hex')}`; prefix = run; const before = real ? await production() : null; if (before) console.log(`Real store reached; ${before.count} production ledger records, ${before.semrush} of them for Semrush. Test prefix ${run}`);
  const { semrushLedger, semrushLedgerKey, unitsUsed, SemrushBudgetError } = await import('../lib/semrush-budget'); const { retrieveSemrush, semrushRefreshStatus, SemrushLiveError, semrushPeriods } = await import('../lib/semrush-live-service'); const snapshots = await import('../lib/semrush-snapshots'); const { historyEntries } = await import('./semrush-budget');
  let part = 0; let passed = 0; let failures = 0; const switches = Object.fromEntries(['SEMRUSH_LIVE_RETRIEVAL_ENABLED', 'SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED', 'SEMRUSH_METERED_REQUESTS_ENABLED', 'SEMRUSH_METERED_REQUESTS_AUTHORIZED'].map(name => [name, 'true']));
  async function test(name: string, settings: Record<string, string>, fn: () => Promise<void>) {
    for (const key of Object.keys(environment)) if (/^SEMRUSH_/.test(key)) delete environment[key];
    Object.assign(environment, switches, { SHARED_STORAGE_PREFIX: `${run}:${part += 1}`, SEMRUSH_API_KEY: 'invented', SEMRUSH_MCP_URL: `${provider.url}/mcp`, SEMRUSH_TEST_BASE_URL: provider.url, SEMRUSH_MONTHLY_UNIT_LIMIT: '1000', SEMRUSH_DAILY_UNIT_LIMIT: '1000', ...settings });
    Object.assign(provider, { paid: 0, balance: '1,110', answer: () => ({}), requests: [] }); snapshots.resetSharedSnapshots(); down = false; lose = false; const from = Date.now();
    try { await fn(); passed += 1; console.log(`  ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`); } finally { down = false; lose = false; environment.SHARED_STORAGE = 'redis'; }
  }
  const budget = (pattern: RegExp) => (error: unknown) => error instanceof SemrushBudgetError && pattern.test(error.reason); const live = (kind: string) => (error: unknown) => error instanceof SemrushLiveError && error.kind === kind;
  const buy = (extra: object = {}) => retrieveSemrush({ report: 'domain_rank', confirmedUnits: 10, ...extra }); const used = async () => unitsUsed(await semrushLedger.read()); const month = semrushPeriods()[2];
  try {
    await test('Guard: writes outside the test prefix and requests to Semrush are refused', {}, async () => { await assert.rejects(command('SET', 'fortinet:semrush:ledger', '1'), /outside the test prefix/); await assert.rejects(fetch('https://mcp.semrush.com/v2/mcp'), /host is not allowed/); });
    await test('Nothing is sent without a ledger, a confirmation, a budget or a switch', {}, async () => {
      await assert.rejects(buy(), live('budget')); await semrushLedger.init([]); await assert.rejects(buy({ confirmedUnits: 9 }), live('confirmation')); await assert.rejects(buy({ report: 'backlinks_overview' }), live('validation')); await assert.rejects(buy({ period: '2020-01', confirmedUnits: 50 }), live('validation'));
      environment.SEMRUSH_DAILY_UNIT_LIMIT = ''; await assert.rejects(buy(), live('budget')); environment.SEMRUSH_DAILY_UNIT_LIMIT = '1000'; environment.SEMRUSH_METERED_REQUESTS_AUTHORIZED = 'false'; await assert.rejects(buy(), live('disabled')); assert.equal((await semrushRefreshStatus()).enabled, false); assert.equal(provider.paid, 0); assert.equal(await used(), 0);
    });
    await test('History: the seven recorded requests are booked once, also when booked three times at once', {}, async () => {
      const entries = historyEntries(JSON.parse(await fs.readFile(path.join('data', 'fortinet', 'semrush', 'usage-ledger.json'), 'utf8'))); const results = await Promise.all([1, 2, 3].map(() => semrushLedger.init(entries))); assert.equal(results.reduce((sum, item) => sum + item!.added, 0), 7); await semrushLedger.init(entries);
      const ledger = await semrushLedger.read(); assert.equal(ledger.entries.length, 7); assert.equal(unitsUsed(ledger, '2026-12'), 6090); assert.equal(ledger.audit!.length, 1); if (new Date().toISOString().startsWith('2026-12')) await assert.rejects(reserve('next', 10), budget(/monthly ceiling: 6090 \+ 10 > 1000/));
    });
    await test('Latest data: reserved, sent once, corrected to the reported cost, stored, reused for a day', {}, async () => {
      await semrushLedger.init([]); provider.answer = () => ({ units: 8 }); const first = await buy(); assert.equal(first.reused, false); assert.equal(first.units, 8); assert.equal(await used(), 8); assert.equal((await semrushLedger.read()).entries[0].balance, 1000); assert.equal('display_date' in provider.requests[0].params, false);
      const stored = await snapshots.readCurrentSnapshot(); assert.equal(stored!.data[0].organic_keywords, '2000'); assert.equal(stored!.data[0].positions_1_3, '10'); assert.equal((await buy()).reused, true); assert.equal(provider.paid, 1);
      const keywords = await retrieveSemrush({ report: 'resource_organic', confirmedUnits: 50 }); assert.equal(keywords.snapshot.data.length, 6); assert.equal(keywords.snapshot.data[0].organic_keywords, '2000', 'the overview is kept'); assert.equal(keywords.snapshot.data[1].traffic_share, '0.01'); assert.equal(keywords.snapshot.data[1].traffic, undefined, 'a share is never called traffic'); assert.ok(keywords.snapshot.oldestRetrievedAt);
      const status = await semrushRefreshStatus(); assert.equal(status.enabled, true); assert.equal(status.used, 16); assert.ok(status.options[0].latest.retrievedAt);
    });
    await test('Past month: five times the price, its own snapshot, never bought twice', {}, async () => {
      await semrushLedger.init([]); await assert.rejects(buy({ period: month }), live('confirmation')); const result = await buy({ period: month, confirmedUnits: 50 }); assert.equal(result.snapshot.reportingPeriod, month); assert.equal(provider.requests[0].params.display_date, `${month}-15`); assert.ok((await snapshots.availableSnapshotPeriods()).includes(month));
      const pages = await retrieveSemrush({ report: 'resource_organic_unique', period: month, confirmedUnits: 250 }).catch(error => error); assert.ok(live('budget')(pages), 'more than the limit per request'); environment.SEMRUSH_MAX_UNITS_PER_REQUEST = '250'; const bought = await retrieveSemrush({ report: 'resource_organic_unique', period: month, confirmedUnits: 250 }); assert.deepEqual([bought.snapshot.datasets![0].rows[0].traffic, bought.snapshot.datasets![0].rows[0].traffic_share], ['92278', '9.79']); assert.equal(bought.snapshot.data[0].organic_keywords, '2000');
      assert.equal((await buy({ period: month, confirmedUnits: 50 })).reused, true); assert.equal(provider.paid, 2);
    });
    await test('Limits: per day, per month and the balance of the account', { SEMRUSH_MONTHLY_UNIT_LIMIT: '60', SEMRUSH_DAILY_UNIT_LIMIT: '25' }, async () => {
      await semrushLedger.init([]); await reserve('a', 20); await assert.rejects(reserve('b', 10), budget(/daily ceiling: 20 \+ 10 > 25/)); environment.SEMRUSH_DAILY_UNIT_LIMIT = '1000'; await reserve('c', 40); await assert.rejects(reserve('d', 1), budget(/monthly ceiling: 60 \+ 1/));
      environment.SEMRUSH_MONTHLY_UNIT_LIMIT = '1000'; await assert.rejects(reserve('e', 50, { providerRemaining: 105 }), budget(/account balance: 60 \+ 50 > 105/), 'open requests count against the balance'); await assert.rejects(reserve('f', 10, { providerRemaining: undefined }), budget(/unknown/)); provider.balance = null; await assert.rejects(buy(), live('budget')); provider.balance = 'ERROR 120'; await assert.rejects(buy(), live('budget')); assert.equal(provider.paid, 0);
    });
    await test('Three servers at once stop together at exactly 700 of 700 units', { SEMRUSH_MONTHLY_UNIT_LIMIT: '700' }, async () => {
      await semrushLedger.init([]); const start = (name: string) => new Promise<number>((resolve, reject) => { const process_ = spawn(process.execPath, ['--import', 'tsx', path.resolve('scripts/test-semrush-live-service.ts'), 'instance', name], { env: { ...process.env, TEST_ROOT_PREFIX: run } }); let out = ''; let problem = ''; process_.stdout.on('data', data => { out += data; }); process_.stderr.on('data', data => { problem += data; }); process_.on('exit', code => (code ? reject(new Error(problem.slice(0, 400))) : resolve(Number(/reserved=(\d+)/.exec(out)![1])))); });
      const counts = await Promise.all(['a', 'b', 'c'].map(start)); assert.equal(counts.reduce((sum, value) => sum + value, 0), 7, counts.join()); assert.equal(await used(), 700);
    });
    await test('Five identical requests at the same moment send one', {}, async () => { await semrushLedger.init([]); provider.answer = () => ({ wait: 400 }); const results = await Promise.allSettled(Array.from({ length: 5 }, () => buy())); assert.equal(provider.paid, 1); assert.equal(results.filter(item => item.status === 'fulfilled').length, 1); assert.equal(await used(), 10); });
    await test('Uncertain charges keep the full amount and are not repeated; a clear refusal costs nothing', {}, async () => {
      await semrushLedger.init([]); provider.answer = () => ({ drop: true }); await assert.rejects(buy(), live('provider')); assert.equal(await used(), 10); await assert.rejects(buy(), live('budget'), 'not sent again'); assert.equal(provider.paid, 1);
      provider.answer = () => ({ units: null }); await retrieveSemrush({ report: 'resource_organic', confirmedUnits: 50 }); assert.equal(await used(), 60, 'an answer without a cost counts in full'); provider.answer = () => ({ status: 403 }); await assert.rejects(buy({ period: month, confirmedUnits: 50 }), live('permission')); assert.equal(await used(), 60);
      provider.answer = () => ({ error: "parameter 'x' is invalid", units: 0 }); await assert.rejects(buy({ period: semrushPeriods()[3], confirmedUnits: 50 }), live('provider')); assert.equal(await used(), 60); assert.deepEqual((await semrushLedger.read()).entries.map(item => item.status), ['uncertain', 'uncertain', 'released', 'settled']);
    });
    await test('A higher charge than expected stops everything until an administrator resumes', {}, async () => { await semrushLedger.init([]); provider.answer = () => ({ units: 400 }); await buy(); assert.equal(await used(), 400); await assert.rejects(buy({ period: month, confirmedUnits: 50 }), live('budget')); assert.match((await semrushRefreshStatus()).reason!, /stopped/); assert.equal(await semrushLedger.resume('checked in the test'), true); assert.equal(await used(), 400); assert.equal((await semrushLedger.read()).audit!.at(-1)!.action, 'resumed'); await buy({ period: month, confirmedUnits: 50 }); });
    await test('Fail closed: store not reachable, lost reply, wrong token, damaged ledger, no store', {}, async () => {
      await semrushLedger.init([]); down = true; await assert.rejects(reserve('x', 10), budget(/shared budget storage/)); down = false; lose = true; await assert.rejects(buy(), live('budget')); assert.equal(provider.paid, 0); assert.equal(await used(), 10, 'counted although nothing was sent');
      const token = environment.KV_REST_API_TOKEN; environment.KV_REST_API_TOKEN = 'wrong'; await assert.rejects(reserve('y', 10), budget(/refused \(401/)); environment.KV_REST_API_TOKEN = token; await command('SET', semrushLedgerKey(), '{"version":1,"entries":"x"}'); await assert.rejects(reserve('z', 10), budget(/damaged/)); environment.SHARED_STORAGE = ''; await assert.rejects(reserve('w', 10), budget(/not available/)); assert.equal(provider.paid, 0);
    });
  } finally {
    await provider.close(); down = false; lose = false; environment.SHARED_STORAGE = 'redis';
    if (real) { const mine = await keys(`${run}:*`); if (mine.length) await command('DEL', ...mine); const left = await keys(`${ROOT}:*`); const after = await production(); const same = JSON.stringify(after) === JSON.stringify(before); console.log(`Removed ${mine.length} test keys; ${left.length} left. Production ledger records ${same ? 'unchanged' : 'CHANGED'}. ${commands} commands.`); if (!same || left.length) failures += 1; }
    await local?.close(); await fs.rm(root, { recursive: true, force: true });
  }
  console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1;
}
(child ? instance() : main()).catch(error => { console.error(error instanceof Error ? error.message : 'Failed.'); process.exitCode = 1; });
