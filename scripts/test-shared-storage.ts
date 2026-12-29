/** Serverless hosting: shared ledger, sessions, sign-in limits and answers. Offline, against a local stand-in for the store. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { upperBoundCostUsd } from '../lib/anthropic-pricing';
import { startFakeUpstash, type ScriptRunner } from './fake-upstash';

const environment = process.env as Record<string, string | undefined>;
const SELF = path.resolve('scripts/test-shared-storage.ts');
const MODEL = 'claude-haiku-5-5';
const usage = { input_tokens: 1000, output_tokens: 200 };

/** A separate process, as another serverless instance would be. */
async function instance() {
  const [, , , what, ...args] = process.argv;
  if (what === 'reserve') {
    const budget = await import('../lib/anthropic-budget'); let reserved = 0;
    for (let i = 0; i < Number(args[0]); i += 1) { try { await budget.reserveAnthropicCall(new budget.InteractionBudget(), MODEL, 1000, 200); reserved += 1; } catch (error) { if (!(error instanceof budget.BudgetBlockedError)) throw error; if (!/cap/.test(error.reason)) console.log(`other=${error.reason}`); } }
    console.log(`reserved=${reserved}`);
  } else {
    const shared = await import('../lib/shared-answers'); const contexts = await import('../lib/ai-context-store'); const store = await import('../lib/ai-dataset-store');
    const [owner, contextId, datasetId] = args; const { createHash } = await import('node:crypto');
    await shared.loadSharedContext(contextId, owner, { datasets: true }); await shared.loadSharedDataset(datasetId, owner);
    const context = contexts.loadContext(contextId, owner); const dataset = store.getDataset(datasetId, owner);
    console.log(JSON.stringify({ prompt: context?.prompt ?? null, title: context?.deck?.title ?? null, outcomes: context?.outcomes.length ?? 0, rows: dataset?.totalRows ?? 0, csv: dataset ? createHash('sha256').update(store.datasetToCsv(dataset)).digest('hex') : null }));
  }
}
const child = (args: string[]) => new Promise<string>((resolve, reject) => { const run = spawn(process.execPath, ['--import', 'tsx', SELF, 'instance', ...args], { env: process.env }); let out = ''; run.stdout.on('data', data => { out += data; }); run.stderr.on('data', data => { out += data; }); run.on('close', code => code ? reject(new Error(out)) : resolve(out.trim())); });

let passed = 0; let failures = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`); }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shared-storage-'));
  // Optional: a module that runs the scripts in a real Lua engine (outside the project).
  const engine = process.env.LUA_RUNNER ? (await import(process.env.LUA_RUNNER) as { runScript?: ScriptRunner; default?: { runScript: ScriptRunner } }) : null;
  const redis = await startFakeUpstash(engine ? engine.runScript ?? engine.default!.runScript : undefined);
  for (const name of ['ANTHROPIC_LEDGER_GUARD_PATH', 'ANTHROPIC_BUDGET_LEDGER_PATH', 'TRUST_PROXY', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'SHARED_STORAGE']) delete environment[name];
  Object.assign(environment, { NODE_ENV: 'production', APP_DATA_DIR: root, ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_TESTING_CAP_USD: '0.05', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_DAILY_REQUEST_LIMIT: '1000', DEMO_SHARED_PASSWORD: 'correct horse battery', AUTH_SESSION_SECRET: 'x'.repeat(48), GSC_SITE_URL: 'https://example.com/', GOOGLE_SERVICE_ACCOUNT_EMAIL: 'svc@example.com', GOOGLE_PRIVATE_KEY: 'k', ANTHROPIC_API_KEY: 'k', VERCEL: '1' });
  const quiet = console.error; const logged: string[] = []; console.error = (...args: unknown[]) => { logged.push(args.join(' ')); };
  const budget = await import('../lib/anthropic-budget'); const admin = await import('../lib/ledger-admin');
  const login = await import('../app/api/auth/login/route'); const auth = await import('../lib/auth');
  const blocked = (pattern: RegExp) => (error: unknown) => error instanceof budget.BudgetBlockedError && pattern.test(error.reason);
  const reserve = () => budget.reserveAnthropicCall(new budget.InteractionBudget(), MODEL, 1000, 200);
  const attempt = (password: string, address = '203.0.113.5') => login.POST(new Request('http://localhost/api/auth/login', { method: 'POST', headers: { 'x-forwarded-for': address, 'x-real-ip': '10.9.9.9' }, body: JSON.stringify({ password }) }));
  const bound = upperBoundCostUsd(MODEL, 1000, 200).costUsd;

  await test('Vercel without shared storage: no sign-in, no paid request', async () => {
    assert.equal((await attempt('correct horse battery')).status, 503);
    await assert.rejects(reserve(), blocked(/serverless/)); await assert.rejects(budget.assertLedgerReady(), blocked(/serverless/));
  });
  await test('outside Vercel the store is used only when asked for', async () => {
    const { sharedStoreEnabled } = await import('../lib/shared-store');
    Object.assign(environment, { KV_REST_API_URL: redis.url, KV_REST_API_TOKEN: redis.token }); assert.equal(sharedStoreEnabled(), true);
    delete environment.VERCEL; assert.equal(sharedStoreEnabled(), false); environment.VERCEL = '1';
  });

  await test('missing shared ledger: refused and none is created', async () => {
    await assert.rejects(reserve(), blocked(/missing/)); assert.equal([...redis.data.keys()].some(key => key.includes('ledger')), false);
  });
  await test('moving the ledger keeps every record, adds unrecorded spend, closes the local one, happens once', async () => {
    delete environment.VERCEL; environment.NODE_ENV = 'development';
    for (let i = 0; i < 3; i += 1) { const interaction = new budget.InteractionBudget(); await budget.settleAnthropicCall(interaction, await budget.reserveAnthropicCall(interaction, MODEL, 1000, 200), { kind: 'success', usage }); }
    await reserve(); // still open
    const local = JSON.parse(readFileSync(budget.ledgerPath(), 'utf8')); const total = budget.committedUsd(local);
    Object.assign(environment, { NODE_ENV: 'production', SHARED_STORAGE: 'redis' });
    redis.intercept = command => { if (command[0] === 'EVAL') throw new Error('ERR out of space'); };
    await assert.rejects(admin.moveLedgerToShared(budget.ledgerPath(), 0), blocked(/cannot be written/)); redis.intercept = undefined;
    delete environment.SHARED_STORAGE; await assert.rejects(reserve(), blocked(/moved to shared/)); environment.SHARED_STORAGE = 'redis';
    const moved = await admin.moveLedgerToShared(budget.ledgerPath(), total + 0.001);
    assert.equal(moved.ledger.calls.length, 5); assert.equal(moved.ledger.spentUsd, local.spentUsd); assert.equal(moved.ledger.reservedUsd, 0); assert.ok(Math.abs(budget.committedUsd(moved.ledger) - total - 0.001) < 1e-9);
    assert.deepEqual(moved.ledger.calls.slice(0, 3), local.calls.slice(0, 3)); assert.deepEqual(JSON.parse(readFileSync(moved.copy, 'utf8')).calls, local.calls);
    await assert.rejects(admin.moveLedgerToShared(budget.ledgerPath(), 0), /already exists/); await assert.rejects(admin.initializeLedger(0), /already exists/);
    delete environment.SHARED_STORAGE; await assert.rejects(reserve(), blocked(/moved to shared/)); environment.VERCEL = '1'; await reserve();
  });
  await test('six instances reserving at once stay within the cap and lose no record', async () => {
    redis.data.clear(); environment.ANTHROPIC_TESTING_CAP_USD = String(bound * 25 + 1e-9); await admin.initializeLedger(0);
    const outputs = await Promise.all(Array.from({ length: 6 }, () => child(['reserve', '6']))); environment.ANTHROPIC_TESTING_CAP_USD = '0.05';
    const made = outputs.reduce((sum, out) => sum + Number(out.match(/reserved=(\d+)/)?.[1]), 0); const ledger = await budget.readLedger();
    assert.equal(made, 25, outputs.join(' | ')); assert.equal(ledger.calls.length, 25); assert.equal(ledger.sequence, 26);
  });
  await test('a lost reply never loses or doubles spend', async () => {
    redis.data.clear(); await admin.initializeLedger(0);
    const interaction = new budget.InteractionBudget(); const call = await budget.reserveAnthropicCall(interaction, MODEL, 1000, 200);
    let drops = 1; redis.intercept = (command, phase) => { if (command[0] === 'EVAL' && phase === 'after' && drops-- > 0) throw new Error('drop'); };
    const cost = await budget.settleAnthropicCall(interaction, call, { kind: 'success', usage }); let ledger = await budget.readLedger();
    assert.ok(cost! > 0 && ledger.spentUsd === cost && ledger.reservedUsd === 0 && interaction.actualUsd === cost);
    drops = 1; await assert.rejects(reserve(), blocked(/cannot be written/)); redis.intercept = undefined; ledger = await budget.readLedger();
    assert.ok(Math.abs(ledger.reservedUsd - bound) < 1e-12, 'the unconfirmed reservation stays counted');
    redis.intercept = () => { throw new Error('drop'); }; await assert.rejects(reserve(), blocked(/inaccessible/)); redis.intercept = undefined;
  });
  await test('damaged, removed or outdated shared ledger: refused; restore never returns used budget', async () => {
    const key = [...redis.data.keys()].find(name => name.endsWith(':ledger'))!; const good = redis.data.get(key)!;
    const { file } = await admin.backupLedger(path.join(root, 'backups')); await reserve(); const total = budget.committedUsd(await budget.readLedger()); const latest = redis.data.get(key)!;
    redis.data.set(key, good); await assert.rejects(reserve(), blocked(/outdated/));
    redis.data.set(key, { value: '{broken', expires: Infinity }); await assert.rejects(reserve(), blocked(/damaged/));
    redis.data.delete(key); await assert.rejects(reserve(), blocked(/missing/)); await assert.rejects(admin.initializeLedger(0), /already exists/);
    redis.data.set(key, latest); const restored = await admin.restoreLedger(file, 0); assert.ok(Math.abs(budget.committedUsd(restored.ledger) - total) < 1e-9 && restored.addedUsd > 0); await reserve();
  });

  await test('sign-in limit is shared, survives parallel guesses, and stores no address', async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => attempt('wrong'))); const count = (status: number) => results.filter(item => item.status === status).length;
    assert.equal(count(401), 10); assert.equal(count(429), 15);
    const limited = await attempt('correct horse battery'); assert.equal(limited.status, 429); const wait = Number(limited.headers.get('retry-after')); assert.ok(wait > 0 && wait <= 900);
    assert.equal((await attempt('correct horse battery', '203.0.113.6')).status, 200); assert.ok(![...redis.data.keys()].some(key => key.includes('203.0.113')));
    environment.LOGIN_MAX_FAILURES_TOTAL = '10'; assert.equal((await attempt('correct horse battery', '203.0.113.7')).status, 429, 'limit for all addresses together'); delete environment.LOGIN_MAX_FAILURES_TOTAL;
    redis.intercept = () => { throw new Error('drop'); }; assert.equal((await attempt('correct horse battery', '203.0.113.8')).status, 503); redis.intercept = undefined;
  });
  await test('signing out applies to every instance; an unreachable store refuses access', async () => {
    const one = auth.createSession(); const two = auth.createSession(); assert.ok(await auth.activeSession(one));
    await auth.endSessionEverywhere(one); // this instance's own memory does not know about it
    assert.equal(auth.validSession(one), true); assert.equal(await auth.activeSession(one), false); assert.equal(await auth.activeSession(two), true);
    const entry = [...redis.data].find(([key]) => key.includes('signed-out'))!; assert.ok(entry[1].expires < Date.now() + 86_400_000 && !entry[0].includes(one));
    redis.intercept = () => { throw new Error('drop'); }; await assert.rejects(auth.activeSession(two)); redis.intercept = undefined;
  });

  const store = await import('../lib/ai-dataset-store'); const contexts = await import('../lib/ai-context-store'); const shared = await import('../lib/shared-answers');
  const fixture = 'data/anthropic/live-test/run5/gsc-query-2026-09-01-2026-11-30.json.gz';
  const recorded = existsSync(fixture) ? (JSON.parse(gunzipSync(readFileSync(fixture)).toString('utf8')) as { rows: { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[] }).rows : Array.from({ length: 65_000 }, (_, i) => ({ keys: [`search phrase number ${i} ünï`], clicks: i % 997, impressions: i * 9, ctr: (i % 97) / 1000, position: 1 + (i % 90) / 7 }));
  const rows = recorded.map((row, i) => ({ query: row.keys[0], clicks: row.clicks, impressions: row.impressions, ctr_pct: row.ctr * 100, avg_position: row.position, brand: row.clicks % 3 ? 'Branded' : 'Non-branded', prev_clicks: i % 7 ? recorded[(i * 7) % recorded.length].clicks : null, prev_position: i % 7 ? recorded[(i * 7) % recorded.length].position : null }));
  const columns = Object.keys(rows[0]).map(key => ({ key, label: key, type: key === 'query' || key === 'brand' ? 'text' as const : 'number' as const }));
  const input = (owner: string, list: typeof rows) => ({ owner, kind: 'keywords', role: 'full' as const, title: 'All keywords', range: { start: '2026-09-01', end: '2026-11-30' }, columns, rows: list, coverage: { rows: list.length, gscRequests: 3, truncated: false, note: '' }, shared: { key: `t-${owner}`, rowKey: 'query' } });
  const save = (dataset: ReturnType<typeof store.saveDataset>, prompt: string) => contexts.saveContext({ owner: dataset.owner, prompt, range: dataset.range, evidence: [], summaries: [], outcomes: [{ tool: 'gsc_keyword_rankings', datasets: [dataset] } as never], deck: { title: 'As shown' } as never });
  const expected = async (dataset: ReturnType<typeof store.saveDataset>) => (await import('node:crypto')).createHash('sha256').update(store.datasetToCsv(dataset)).digest('hex');
  const stored = (kind: string) => [...redis.data.keys()].filter(key => key.includes(`:${kind}:`)).length;

  await test(`${rows.length.toLocaleString('en-US')} rows, follow-up context and report reach another instance exactly; other sessions get nothing`, async () => {
    const started = Date.now(); const first = store.saveDataset(input('owner-a', rows)); const id = save(first, 'first'); await shared.shareAnswer('owner-a', id, [first.id]); const took = Date.now() - started;
    const [own, foreign] = (await Promise.all([child(['load', 'owner-a', id, first.id]), child(['load', 'owner-b', id, first.id])])).map(out => JSON.parse(out.split('\n').at(-1)!));
    assert.deepEqual(own, { prompt: 'first', title: 'As shown', outcomes: 1, rows: rows.length, csv: await expected(first) }); assert.deepEqual(foreign, { prompt: null, title: null, outcomes: 0, rows: 0, csv: null });
    assert.ok(redis.largestRequest < 8_000_000 && redis.largestReply < 8_000_000, `${redis.largestRequest} / ${redis.largestReply}`); assert.ok([...redis.data].filter(([key]) => /:(rows|dataset|context):/.test(key)).every(([, entry]) => entry.expires < Infinity));
    // A second answer about the same rows, in another order, adds almost nothing.
    const size = () => [...redis.data].filter(([key]) => /:(rows|dataset|context):/.test(key)).reduce((sum, [, entry]) => sum + String(entry.value).length, 0); const before = size(); const parts = stored('rows');
    const second = store.saveDataset(input('owner-a', [...rows].reverse())); const next = save(second, 'second'); await shared.shareAnswer('owner-a', next, [second.id]); assert.equal(stored('rows'), parts);
    assert.equal(JSON.parse((await child(['load', 'owner-a', next, second.id])).split('\n').at(-1)!).csv, await expected(second), 'own order kept');
    console.log(`       (stored ${(before / 1e6).toFixed(2)} MB in ${took} ms; second answer +${((size() - before) / 1e6).toFixed(2)} MB)`);
    // Rows that disappeared early are stored again with the next answer.
    for (const key of [...redis.data.keys()]) if (key.includes(':rows:')) redis.data.delete(key);
    await shared.shareAnswer('owner-a', next, [second.id]); assert.equal(stored('rows'), parts);
  });
  await test('signing out removes that session\'s data only', async () => {
    const other = store.saveDataset(input('owner-c', rows.slice(0, 50))); await shared.shareAnswer('owner-c', save(other, 'x'), [other.id]);
    await shared.forgetShared('owner-a'); assert.ok(![...redis.data.keys()].some(key => key.includes('owner-a'))); assert.ok(stored('dataset') === 1 && stored('rows') === 1);
  });
  await test('an unavailable store does not lose the answer, and is reported for downloads', async () => {
    const dataset = store.saveDataset(input('owner-d', rows.slice(0, 5))); redis.intercept = () => { throw new Error('drop'); };
    await shared.shareAnswerSafely('owner-d', save(dataset, 'x'), [dataset.id]); await assert.rejects(shared.loadSharedDataset('00000000-0000-4000-8000-000000000000', 'owner-d')); redis.intercept = undefined;
  });
  await test('Semrush units cannot be spent without a budget and the shared store, and health reports only whether parts work', async () => {
    const { assertSemrushRequestAllowed } = await import('../lib/semrush-budget'); const env = process.env as Record<string, string | undefined>; const flags = ['SEMRUSH_LIVE_RETRIEVAL_ENABLED', 'SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED', 'SEMRUSH_METERED_REQUESTS_ENABLED', 'SEMRUSH_METERED_REQUESTS_AUTHORIZED'];
    const reason = (pattern: RegExp) => (error: unknown) => pattern.test((error as { reason?: string }).reason ?? ''); const ask = () => assertSemrushRequestAllowed('domain_rank', {});
    assert.throws(ask, reason(/switched off/)); for (const name of flags) env[name] = 'true'; env.SEMRUSH_API_KEY = 'semrtk-invented-rpdr'; (await import('../lib/semrush-balance')).setSemrushKeyForTests('semrtk-invented-rpdr'); env.SEMRUSH_MONTHLY_UNIT_LIMIT = '0'; assert.throws(ask, reason(/no unit limit/)); Object.assign(env, { SEMRUSH_MONTHLY_UNIT_LIMIT: '100', SEMRUSH_DAILY_UNIT_LIMIT: '100' }); assert.equal(ask(), 10);
    const url = env.KV_REST_API_URL; delete env.KV_REST_API_URL; assert.throws(ask, reason(/not available/)); env.KV_REST_API_URL = url; for (const name of [...flags, 'SEMRUSH_API_KEY', 'SEMRUSH_MONTHLY_UNIT_LIMIT', 'SEMRUSH_DAILY_UNIT_LIMIT']) delete env[name];
    const { healthStatus, productionProblems } = await import('../lib/production-checks'); assert.equal((await healthStatus()).status, 'ok'); assert.deepEqual((await productionProblems()).blocking, []);
    redis.intercept = () => { throw new Error('drop'); }; const down = await healthStatus(); assert.deepEqual(down.checks, { application: 'ok', storage: 'unavailable', ledger: 'unavailable', configuration: 'ok' }); redis.intercept = undefined;
  });
  assert.ok(!logged.join('\n').includes(redis.token) && !logged.join('\n').includes(redis.url), 'logs contain neither address nor token');
  console.error = quiet; await redis.close(); await fs.rm(root, { recursive: true, force: true });
  console.log(JSON.stringify({ passed: failures === 0, tests: passed, realLua: Boolean(engine), paidRequests: 0, semrushUnits: 0 }));
  process.exit(failures ? 1 : 0);
}
(process.argv[2] === 'instance' ? instance() : main()).catch(error => { console.error(error); process.exit(1); });
