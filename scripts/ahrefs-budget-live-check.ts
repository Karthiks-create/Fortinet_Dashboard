/**
 * The Ahrefs unit budget against the real Upstash store, with invented charges.
 *
 *   npm run ahrefs:budget-check
 *
 * Everything is written under a random test prefix and removed at the end. A guard around every network
 * request refuses writes to any other key and any host except the store and a local stand-in for Ahrefs,
 * so neither production data nor Ahrefs can be reached by mistake. Production keys are only read, to
 * show that they are the same afterwards; neither their contents nor the address of the store is printed.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import { AhrefsBudgetError, initLedger, ledgerKey, parseLedger, readAhrefsLedger, reserveUnits, settleUnits, unitMonth, unitsUsed } from '../lib/ahrefs/budget';
import { ahrefsPaid, AhrefsError, resetAhrefsClient } from '../lib/ahrefs/client';
import { journalEntries } from './ahrefs';

const environment = process.env as Record<string, string | undefined>; const ROOT = 'test-ahrefs-budget'; const childName = process.argv[2] === 'instance' ? process.argv[3] : null;
const realFetch = globalThis.fetch; const writes = new Set(['SET', 'DEL', 'UNLINK', 'INCR', 'DECR', 'EXPIRE', 'EVAL', 'SADD']); const reads = new Set(['GET', 'MGET', 'SCAN', 'PING', 'TTL', 'EXISTS']);
let storeUrl = ''; let prefix = environment.AHREFS_BUDGET_CHECK_PREFIX ?? ''; let commands = 0; let loseReplyOf: string | null = null; let storeDown = false;

function guard(command: unknown[]) {
  const name = String(command[0]).toUpperCase(); commands += 1;
  if (reads.has(name)) return; if (!writes.has(name)) throw new Error(`guard: ${name} is not allowed`);
  const keys = name === 'EVAL' ? command.slice(3, 3 + Number(command[2])) : name === 'DEL' || name === 'UNLINK' ? command.slice(1) : [command[1]];
  if (!keys.length || !prefix.startsWith(`${ROOT}:`) || prefix.length < ROOT.length + 13 || !keys.every(key => String(key).startsWith(prefix))) throw new Error(`guard: ${name} outside the test prefix`);
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return realFetch(input, init);
  if (!storeUrl || !url.startsWith(storeUrl)) throw new Error('guard: this host is not allowed');
  const body = JSON.parse(String(init?.body)) as unknown[]; const list = (Array.isArray(body[0]) ? body : [body]) as unknown[][]; list.forEach(guard);
  if (storeDown) throw new Error('simulated: store not reachable');
  const response = await realFetch(input, init);
  if (loseReplyOf && list.some(command => String(command[0]).toUpperCase() === loseReplyOf)) { loseReplyOf = null; await response.text(); throw new Error('simulated: reply lost'); }
  return response;
}) as typeof fetch;

async function connect() {
  const known: Record<string, string> = {}; for (const file of ['.env.local', '.env.shared.local']) Object.assign(known, dotenv.parse(await fs.readFile(file, 'utf8').catch(() => '')));
  for (const name of Object.keys(environment)) if (/^(AHREFS_|GA4_|SEMRUSH_|ANTHROPIC_|VERCEL|UPSTASH_)/.test(name) && !(childName && name === 'AHREFS_MONTHLY_UNIT_LIMIT') && name !== 'AHREFS_BUDGET_CHECK_PREFIX') delete environment[name];
  if (!known.KV_REST_API_URL || !known.KV_REST_API_TOKEN) throw new Error('KV_REST_API_URL and KV_REST_API_TOKEN are needed in .env.shared.local.');
  storeUrl = known.KV_REST_API_URL.trim().replace(/\/+$/, ''); if (!/^https:\/\/[\w-]+\.upstash\.io$/.test(storeUrl)) throw new Error('The configured store is not an Upstash database.');
  Object.assign(environment, { KV_REST_API_URL: storeUrl, KV_REST_API_TOKEN: known.KV_REST_API_TOKEN.trim(), SHARED_STORAGE: 'redis' });
}
async function command(...parts: (string | number)[]) {
  const response = await fetch(storeUrl, { method: 'POST', headers: { authorization: `Bearer ${environment.KV_REST_API_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(parts) }); const reply = await response.json() as { result?: unknown; error?: string };
  if (reply.error) throw new Error('the store refused a command'); return reply.result;
}
async function keys(match: string) { const found: string[] = []; let cursor = '0'; do { const [next, page] = await command('SCAN', cursor, 'MATCH', match, 'COUNT', 1000) as [string, string[]]; cursor = String(next); found.push(...page); } while (cursor !== '0'); return [...new Set(found)].sort(); }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
/** Names of all other keys, and a fingerprint of every record without an expiry date that is plain text (the ledgers). */
async function production() {
  const names = (await keys('*')).filter(key => !key.startsWith(`${ROOT}:`)); const ledgers = names.filter(key => /ledger|budget|guard/i.test(key)); const prints: string[] = [];
  for (const key of ledgers) prints.push(digest([key, await command('GET', key).catch(() => 'not text')]));
  return { names, ledgers: ledgers.length, print: digest(prints), ahrefs: names.filter(key => /:ahrefs:/.test(key)).length };
}

const reserve = (fingerprint: string, maximum = 100, extra: Partial<Parameters<typeof reserveUnits>[0]> = {}) => reserveUnits({ fingerprint, endpoint: '/site-explorer/anchors', maximum, providerUsed: 0, providerReadAt: new Date().toISOString(), ...extra });
const blocked = (pattern: RegExp) => (error: unknown) => error instanceof AhrefsBudgetError && pattern.test(error.reason);

/** A second server: reserves until the monthly limit stops it. */
async function instance() {
  await connect(); environment.SHARED_STORAGE_PREFIX = prefix; let reserved = 0;
  for (let index = 0; index < 5; index += 1) try { await reserve(`${childName}-${index}`); reserved += 1; } catch (error) { if (!blocked(/monthly ceiling/)(error)) throw error; }
  console.log(`reserved=${reserved}`);
}

type Answer = { status?: number; actual?: number | null; drop?: boolean };
async function standIn() {
  const fake = { url: '', paid: 0, keyUsed: 0, answer: (() => ({})) as () => Answer, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
  const server = http.createServer((request, response) => {
    const reply = (body: unknown, units: number | null, status = 200) => response.writeHead(status, { 'content-type': 'application/json', ...(units === null ? {} : { 'x-api-units-cost-total-actual': String(units) }) }).end(JSON.stringify(body));
    if (request.url!.includes('/limits-and-usage')) return reply({ limits_and_usage: { units_limit_workspace: 2_000_000, units_usage_workspace: 0, units_usage_api_key: fake.keyUsed, units_limit_api_key: null } }, 0);
    fake.paid += 1; const answer = fake.answer(); if (answer.drop) return request.socket.destroy(); const actual = answer.actual === undefined ? 50 : answer.actual; fake.keyUsed += actual ?? 0; return reply({ ok: true }, actual, answer.status);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); fake.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`; return fake;
}

async function main() {
  await connect(); const run = `${ROOT}:${randomBytes(8).toString('hex')}`; prefix = run; const started = Date.now(); let passed = 0; let failures = 0; let part = 0;
  const before = await production(); const ahrefs = await standIn(); console.log(`Real store reached. ${before.names.length} production keys, ${before.ledgers} of them ledger records. Test prefix ${run}`);
  const stats = { target: 'example.com', mode: 'subdomains', date: '2026-12-22' }; const buy = (date = stats.date) => ahrefsPaid('/site-explorer/backlinks-stats', { ...stats, date }, { confirmedUnits: 50 });
  async function test(name: string, settings: Record<string, string>, fn: () => Promise<void>) {
    for (const key of Object.keys(environment)) if (/^AHREFS_/.test(key)) delete environment[key];
    Object.assign(environment, { SHARED_STORAGE_PREFIX: `${run}:${part += 1}`, AHREFS_API_KEY: 'invented', AHREFS_TEST_BASE_URL: ahrefs.url, AHREFS_LIVE_REQUESTS_ENABLED: 'true', AHREFS_PAID_REQUESTS_ENABLED: 'true', AHREFS_PAID_REQUESTS_AUTHORIZED: 'true', ...settings });
    Object.assign(ahrefs, { paid: 0, keyUsed: 0, answer: () => ({}) }); resetAhrefsClient(); loseReplyOf = null; storeDown = false; const from = Date.now();
    try { await fn(); passed += 1; console.log(`  ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`); } finally { loseReplyOf = null; storeDown = false; }
  }
  const status = async () => (await readAhrefsLedger()).entries.map(item => item.status);
  try {
    await test('Guard: a write outside the test prefix and a request to Ahrefs are both refused', {}, async () => { await assert.rejects(command('SET', 'fortinet:probe', '1'), /outside the test prefix/); await assert.rejects(fetch('https://api.ahrefs.com/v3/x'), /host is not allowed/); assert.equal(await command('GET', 'fortinet:probe'), null); });
    await test('No ledger: a paid request is refused and never sent', {}, async () => { await assert.rejects(buy(), blocked(/ledger missing/)); assert.equal(ahrefs.paid, 0); });
    await test('Earlier use: the 19 recorded requests count as 2,082 units once, also when booked three times at once', {}, async () => {
      const entries = journalEntries(JSON.parse(await fs.readFile(path.join('data', 'fortinet', 'ahrefs', 'paid-requests.json'), 'utf8'))); const month = entries[0].month; const results = await Promise.all([initLedger(entries), initLedger(entries), initLedger(entries)]); assert.equal(results.reduce((sum, item) => sum + item!.added, 0), 19); await initLedger(entries);
      const ledger = await readAhrefsLedger(); assert.equal(ledger.entries.length, 19); assert.equal(unitsUsed(ledger, month), 2082); if (month === unitMonth()) { environment.AHREFS_MONTHLY_UNIT_LIMIT = '2182'; await reserve('fits'); await assert.rejects(reserve('over', 1), blocked(/monthly ceiling: 2182 \+ 1/)); }
    });
    await test('Atomic reservations: ten at the same moment, all recorded, none lost', {}, async () => { await initLedger([]); const results = await Promise.all(Array.from({ length: 10 }, (_, index) => reserve(`parallel-${index}`, 10 + index))); const ledger = await readAhrefsLedger(); assert.equal(new Set(ledger.entries.map(item => item.id)).size, 10); assert.deepEqual(ledger.entries.map(item => item.id).sort(), results.map(item => item.id).sort()); assert.equal(unitsUsed(ledger), 145); });
    await test('Monthly limit: three servers at once stop together at exactly 700 of 700 units', { AHREFS_MONTHLY_UNIT_LIMIT: '700' }, async () => {
      await initLedger([]); const child = (name: string) => new Promise<number>((resolve, reject) => { const process_ = spawn(process.execPath, ['--import', 'tsx', path.resolve('scripts/ahrefs-budget-live-check.ts'), 'instance', name], { env: { ...process.env, AHREFS_BUDGET_CHECK_PREFIX: environment.SHARED_STORAGE_PREFIX } }); let out = ''; let problem = ''; process_.stdout.on('data', data => { out += data; }); process_.stderr.on('data', data => { problem += data; }); process_.on('exit', code => (code ? reject(new Error(problem.slice(0, 400))) : resolve(Number(/reserved=(\d+)/.exec(out)![1])))); });
      const counts = await Promise.all(['a', 'b', 'c'].map(child)); assert.equal(counts.reduce((sum, value) => sum + value, 0), 7, counts.join()); assert.equal(unitsUsed(await readAhrefsLedger()), 700);
    });
    await test('Actual cost: the reservation of 50 is replaced by the 32 units charged; a higher charge stops everything', {}, async () => { await initLedger([]); ahrefs.answer = () => ({ actual: 32 }); assert.equal((await buy()).units, 32); assert.equal(unitsUsed(await readAhrefsLedger()), 32); ahrefs.answer = () => ({ actual: 90 }); await buy('2026-12-21'); assert.equal(unitsUsed(await readAhrefsLedger()), 122); await assert.rejects(buy('2026-12-20'), blocked(/stopped/)); assert.equal(ahrefs.paid, 2); });
    await test('Duplicates: five identical requests at once send one', {}, async () => { await initLedger([]); const results = await Promise.allSettled(Array.from({ length: 5 }, () => buy())); assert.equal(results.filter(item => item.status === 'fulfilled').length, 1); await assert.rejects(buy(), blocked(/already made/)); assert.equal(ahrefs.paid, 1); assert.equal(unitsUsed(await readAhrefsLedger()), 50); });
    await test('Uncertain charge: without an answer the full 50 units stay booked and nothing is repeated', {}, async () => { await initLedger([]); ahrefs.answer = () => ({ drop: true }); await assert.rejects(buy(), (error: unknown) => error instanceof AhrefsError && error.kind === 'unavailable'); ahrefs.answer = () => ({ status: 500, actual: null }); await assert.rejects(buy('2026-12-21')); assert.deepEqual(await status(), ['uncertain', 'uncertain']); assert.equal(unitsUsed(await readAhrefsLedger()), 100); await assert.rejects(buy(), blocked(/already made/)); assert.equal(ahrefs.paid, 2); ahrefs.answer = () => ({ status: 403, actual: null }); await assert.rejects(buy('2026-12-20')); assert.equal(unitsUsed(await readAhrefsLedger()), 100, 'a clear refusal is not charged'); });
    await test('Lost replies of the store: a reservation blocks the request, a settlement is made once', {}, async () => { await initLedger([]); loseReplyOf = 'EVAL'; await assert.rejects(buy(), blocked(/shared budget storage/)); assert.equal(ahrefs.paid, 0); assert.deepEqual(await status(), ['reserved']); assert.equal(unitsUsed(await readAhrefsLedger()), 50, 'counted although nothing was sent'); const next = await reserve('second', 60); loseReplyOf = 'EVAL'; await settleUnits(next.id, { kind: 'settled', units: 41 }); assert.deepEqual(await status(), ['reserved', 'settled']); assert.equal(unitsUsed(await readAhrefsLedger()), 91); });
    await test('Fail closed: store not reachable, wrong token, damaged ledger, switched-off store', {}, async () => {
      await initLedger([]); storeDown = true; await assert.rejects(reserve('down'), blocked(/shared budget storage/)); storeDown = false; const token = environment.KV_REST_API_TOKEN; environment.KV_REST_API_TOKEN = 'wrong'; await assert.rejects(reserve('token'), blocked(/shared budget storage: refused \(401/)); environment.KV_REST_API_TOKEN = token;
      await command('SET', ledgerKey(), '{"version":1,"entries":"x"}'); await assert.rejects(buy(), blocked(/damaged/)); environment.SHARED_STORAGE = ''; await assert.rejects(reserve('none'), blocked(/not available/)); environment.SHARED_STORAGE = 'redis'; assert.equal(ahrefs.paid, 0); assert.throws(() => parseLedger(null), blocked(/missing/));
    });
  } finally {
    await ahrefs.close(); storeDown = false; loseReplyOf = null; const mine = await keys(`${run}:*`); assert(mine.every(key => key.startsWith(`${run}:`))); if (mine.length) await command('DEL', ...mine);
    const left = await keys(`${ROOT}:*`); const after = await production(); const same = after.print === before.print && after.ledgers === before.ledgers && after.ahrefs === before.ahrefs; const gone = before.names.filter(key => !after.names.includes(key)).length; const added = after.names.filter(key => !before.names.includes(key)).length;
    console.log(`Removed ${mine.length} test keys; ${left.length} left. Production ledger records ${same ? 'unchanged' : 'CHANGED'}; other keys: ${added} new, ${gone} expired or removed meanwhile. ${commands} commands, ${Math.round((Date.now() - started) / 1000)} s.`); if (!same || left.length) failures += 1;
  }
  console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1;
}
(childName ? instance() : main()).catch(error => { console.error(error instanceof Error ? error.message : 'Failed.'); process.exitCode = 1; });
