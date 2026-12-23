/** Production protections: ledger, sessions, sign-in limits, memory and health. Offline; uses temporary folders only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { upperBoundCostUsd } from '../lib/anthropic-pricing';

const environment = process.env as Record<string, string | undefined>;
const SELF = path.resolve('scripts/test-production-hardening.ts');
const MODEL = 'claude-haiku-5-5';
const usage = { input_tokens: 1000, output_tokens: 200 };

/** Child process: reserves (and optionally settles) a number of calls, as a separate server process would. */
async function worker() {
  const budget = await import('../lib/anthropic-budget');
  let reserved = 0;
  for (let i = 0; i < Number(process.argv[3]); i += 1) {
    const interaction = new budget.InteractionBudget();
    try { const call = await budget.reserveAnthropicCall(interaction, MODEL, 1000, 200); reserved += 1; if (process.argv[4] === 'settle') await budget.settleAnthropicCall(interaction, call, { kind: 'success', usage }); }
    catch (error) { if (!(error instanceof budget.BudgetBlockedError)) throw error; }
  }
  console.log(`reserved=${reserved}`);
}
const child = (args: string[]) => new Promise<string>((resolve, reject) => { const run = spawn(process.execPath, ['--import', 'tsx', SELF, ...args], { env: process.env }); let out = ''; run.stdout.on('data', data => { out += data; }); run.stderr.on('data', data => { out += data; }); run.on('close', code => code ? reject(new Error(out)) : resolve(out)); });

let failures = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); console.log(`  ok   ${name}`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.message : error}`); }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hardening-'));
  Object.assign(environment, { APP_DATA_DIR: root, ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_TESTING_CAP_USD: '0.05', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_DAILY_REQUEST_LIMIT: '1000', DEMO_SHARED_PASSWORD: 'correct horse battery', AUTH_SESSION_SECRET: 'x'.repeat(48), GSC_SITE_URL: 'https://example.com/', GOOGLE_SERVICE_ACCOUNT_EMAIL: 'svc@example.com', GOOGLE_PRIVATE_KEY: 'secret-key-value', ANTHROPIC_API_KEY: 'secret-api-key' });
  for (const name of ['ANTHROPIC_BUDGET_LEDGER_PATH', 'ANTHROPIC_LEDGER_GUARD_PATH', 'VERCEL', 'TRUST_PROXY']) delete environment[name];
  const mode = (value: string) => { environment.NODE_ENV = value; };
  let count = 0;
  const freshFolder = async () => { const folder = path.join(root, `case-${count += 1}`); await fs.mkdir(folder); environment.APP_DATA_DIR = folder; return folder; };
  const budget = await import('../lib/anthropic-budget');
  const admin = await import('../lib/ledger-admin');
  const { markServerStopping } = await import('../lib/shutdown');
  const bound = upperBoundCostUsd(MODEL, 1000, 200);
  const blocked = (pattern: RegExp) => (error: unknown) => error instanceof budget.BudgetBlockedError && pattern.test(error.reason);
  const reserve = () => budget.reserveAnthropicCall(new budget.InteractionBudget(), MODEL, 1000, 200);
  const spend = async () => { const interaction = new budget.InteractionBudget(); const call = await budget.reserveAnthropicCall(interaction, MODEL, 1000, 200); await budget.settleAnthropicCall(interaction, call, { kind: 'success', usage }); };

  console.log('1. budget ledger');
  await test('missing production ledger: refused, and none is created', async () => {
    const folder = await freshFolder(); mode('production');
    await assert.rejects(reserve(), (error: unknown) => error instanceof budget.BudgetBlockedError);
    await fs.mkdir(path.join(folder, 'anthropic'));
    await assert.rejects(reserve(), blocked(/missing/)); await assert.rejects(budget.assertLedgerReady(), blocked(/missing/));
    assert.equal(existsSync(budget.ledgerPath()), false);
  });
  await test('damaged, inconsistent, inaccessible or unprepared ledger: refused and left as it is', async () => {
    await freshFolder(); mode('production'); await admin.initializeLedger(0.01); await spend();
    const good = readFileSync(budget.ledgerPath(), 'utf8');
    for (const [content, reason] of [['', /damaged/], ['{"version":2,', /damaged/], ['{}', /damaged/], ['null', /damaged/], [good.replace(/"spentUsd": [\d.e-]+/, '"spentUsd": 0'), /damaged/], [good.replace(/"ledgerId": "[^"]+"/, '"ledgerId": ""'), /not prepared/]] as const) {
      await fs.writeFile(budget.ledgerPath(), content);
      await assert.rejects(reserve(), blocked(reason)); assert.equal(readFileSync(budget.ledgerPath(), 'utf8'), content);
    }
    await fs.rm(budget.ledgerPath()); await fs.mkdir(budget.ledgerPath());
    await assert.rejects(reserve(), blocked(/inaccessible/));
  });
  await test('initialization is explicit, counts earlier spend and never replaces a ledger', async () => {
    await freshFolder(); mode('production');
    await assert.rejects(admin.initializeLedger(NaN)); await admin.initializeLedger(0.02);
    assert.ok(Math.abs((await budget.readLedger()).uncertainUsd - 0.02) < 1e-9);
    await assert.rejects(admin.initializeLedger(0), /already exists/);
    await fs.rm(budget.ledgerPath()); await assert.rejects(admin.initializeLedger(0), /existed here before/);
  });
  await test('seal and migrate keep every record and leave the source unchanged', async () => {
    const source = await freshFolder(); mode('development'); await spend(); await spend();
    const file = budget.ledgerPath(); const before = readFileSync(file, 'utf8');
    await freshFolder(); mode('production');
    const migrated = await admin.migrateLedger(file);
    assert.equal(readFileSync(file, 'utf8'), before); assert.equal(migrated.calls.length, 2); assert.equal(migrated.spentUsd, JSON.parse(before).spentUsd);
    await assert.rejects(admin.migrateLedger(file), /already exists/); await spend();
    environment.APP_DATA_DIR = source; await assert.rejects(reserve(), blocked(/not prepared/));
    const sealed = await admin.sealLedger(); assert.equal(sealed.calls.length, 2); assert.equal(sealed.spentUsd, JSON.parse(before).spentUsd); await spend();
    await assert.rejects(admin.sealLedger(), /already prepared/);
  });
  await test('an outdated or different ledger is refused; restore never returns used budget', async () => {
    const folder = await freshFolder(); mode('production'); await admin.initializeLedger(0); await spend();
    const { file } = await admin.backupLedger(path.join(folder, 'backups'));
    await spend(); await spend(); const committed = budget.committedUsd(await budget.readLedger());
    await fs.copyFile(file, budget.ledgerPath()); await assert.rejects(reserve(), blocked(/outdated/));
    const { ledger, addedUsd } = await admin.restoreLedger(file, 0);
    assert.ok(addedUsd > 0 && Math.abs(budget.committedUsd(ledger) - committed) < 1e-9, 'spend after the backup is added back'); await spend();
    assert.ok(budget.committedUsd((await admin.restoreLedger(file, 0.04)).ledger) >= 0.04 - 1e-9, 'confirmed spend is respected');
    await fs.rm(budget.guardPath()); await assert.rejects(reserve(), blocked(/guard missing/));
    await admin.restoreLedger(file, 0.04); const other = JSON.parse(readFileSync(budget.ledgerPath(), 'utf8')); other.ledgerId = 'another'; await fs.writeFile(budget.ledgerPath(), JSON.stringify(other));
    await assert.rejects(reserve(), blocked(/different ledger/));
  });
  await test('four processes reserving at once stay within the cap and lose no record', async () => {
    await freshFolder(); mode('production'); environment.ANTHROPIC_TESTING_CAP_USD = '0.03'; await admin.initializeLedger(0);
    const made = (await Promise.all(Array.from({ length: 4 }, () => child(['worker', '10'])))).reduce((sum, out) => sum + Number(out.match(/reserved=(\d+)/)?.[1]), 0);
    environment.ANTHROPIC_TESTING_CAP_USD = '0.05';
    const ledger = await budget.readLedger();
    assert.equal(ledger.calls.length, made); assert.equal(made, Math.min(Math.floor(0.03 / bound.costUsd + 1e-9), 40)); assert.ok(budget.committedUsd(ledger) <= 0.03 + 1e-9);
  });
  await test('restart: spend persists; a request cut off by a crash stays counted; a crashed lock is taken over', async () => {
    await freshFolder(); mode('production'); await admin.initializeLedger(0);
    await child(['worker', '2', 'settle']); await child(['worker', '1']); // the second process stops without settling
    const ledger = JSON.parse(readFileSync(budget.ledgerPath(), 'utf8')); const committed = budget.committedUsd(ledger);
    assert.equal(ledger.calls.filter((call: { status: string }) => call.status === 'reserved').length, 1);
    ledger.calls.at(-1).createdAt = new Date(Date.now() - 20 * 60_000).toISOString(); await fs.writeFile(budget.ledgerPath(), JSON.stringify(ledger));
    const dead = spawn(process.execPath, ['-e', '']); await new Promise(resolve => dead.on('close', resolve));
    await fs.writeFile(`${budget.ledgerPath()}.lock`, `${dead.pid} crashed`);
    const started = Date.now(); await reserve(); assert.ok(Date.now() - started < 5000, 'no long wait');
    const after = await budget.readLedger(); assert.ok(after.uncertainUsd > 0); assert.ok(Math.abs(budget.committedUsd(after) - committed - bound.costUsd) < 1e-9);
  });
  await test('no new paid request once the server is stopping, or on serverless hosting', async () => {
    await freshFolder(); mode('production'); await admin.initializeLedger(0);
    markServerStopping(); await assert.rejects(reserve(), blocked(/stopping/)); markServerStopping(false);
    Object.assign(environment, { VERCEL: '1', ANTHROPIC_BUDGET_STORAGE: 'shared' }); await assert.rejects(reserve(), blocked(/serverless/)); delete environment.VERCEL; delete environment.ANTHROPIC_BUDGET_STORAGE;
    await reserve();
  });

  console.log('2. sessions and sign-in');
  const auth = await import('../lib/auth');
  const { reloadRevokedSessionsForTests } = await import('../lib/session-revocation');
  await test('signing out ends that session only, also after a restart; cookies are HttpOnly and Secure', async () => {
    const folder = await freshFolder(); mode('production'); reloadRevokedSessionsForTests();
    const one = auth.createSession(); const two = auth.createSession();
    assert.ok(auth.validSession(one) && auth.validSession(two)); assert.equal(auth.endSession(one), auth.sessionOwnerKey(one));
    assert.equal(auth.validSession(one), false); assert.equal(auth.validSession(two), true);
    reloadRevokedSessionsForTests(); assert.equal(auth.validSession(one), false); assert.equal(auth.validSession(two), true);
    const file = path.join(folder, 'auth', 'revoked-sessions.json'); assert.ok(!readFileSync(file, 'utf8').includes(one));
    const quiet = console.error; console.error = () => undefined; await fs.writeFile(file, '{broken'); reloadRevokedSessionsForTests();
    assert.equal(auth.validSession(two), false, 'unreadable list: sign in again'); console.error = quiet;
    assert.ok(auth.sessionCookieOptions().httpOnly && auth.sessionCookieOptions().secure);
    assert.ok(auth.verifyPassword('correct horse battery') && !auth.verifyPassword('correct horse') && !auth.verifyPassword(''));
  });
  const login = await import('../app/api/auth/login/route');
  const limiter = await import('../lib/login-limiter');
  await test('repeated failures are limited per address (429) and cannot be avoided with forged headers', async () => {
    await freshFolder(); reloadRevokedSessionsForTests(); limiter.resetLoginLimiterForTests();
    const attempt = (password: string, headers: Record<string, string> = {}) => login.POST(new Request('http://localhost/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password }) }));
    environment.TRUST_PROXY = 'true';
    for (let i = 0; i < 10; i += 1) assert.equal((await attempt('wrong', { 'x-real-ip': '203.0.113.5', 'x-forwarded-for': `10.0.0.${i}` })).status, 401);
    const limited = await attempt('correct horse battery', { 'x-real-ip': '203.0.113.5' });
    assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) > 0); assert.match((await limited.json()).error, /Too many sign-in attempts/);
    assert.equal((await attempt('correct horse battery', { 'x-real-ip': '203.0.113.6' })).status, 200);
    delete environment.TRUST_PROXY; assert.equal(limiter.clientAddress(new Headers({ 'x-real-ip': '1.2.3.4' })), 'direct'); environment.TRUST_PROXY = 'true';
    assert.equal(limiter.clientAddress(new Headers({ 'x-real-ip': '2001:db8:1:2:aaaa::1' })), limiter.clientAddress(new Headers({ 'x-real-ip': '2001:0db8:0001:0002::9' })));
    assert.ok(limiter.loginWaitSeconds('203.0.113.5') > 0); assert.equal(limiter.loginWaitSeconds('203.0.113.5', Date.now() + 16 * 60_000), 0, 'allowed again later');
    limiter.resetLoginLimiterForTests(); for (let i = 0; i < 10_050; i += 1) limiter.recordLoginFailure(`198.51.${i}`);
    assert.ok(limiter.trackedClients() <= 10_001); assert.ok(limiter.loginWaitSeconds('unseen') > 0, 'limit for all addresses together'); limiter.resetLoginLimiterForTests(); delete environment.TRUST_PROXY;
  });

  console.log('3. memory');
  const { BoundedStore, MB, storeUsage, sweepAll } = await import('../lib/memory-budget');
  const store = await import('../lib/ai-dataset-store');
  const contexts = await import('../lib/ai-context-store');
  await test('entries expire, the least recently used are evicted by size, active ones are kept', () => {
    const small = new BoundedStore<string>('t', { maxBytes: () => 100, maxEntries: 10, ttlMs: () => 1000 });
    small.set('a', 'a', 40, { now: 0 }); small.set('b', 'b', 40, { now: 0 }); small.get('a', { now: 1 }); small.set('c', 'c', 40, { now: 2 });
    assert.ok(small.get('a', { now: 3 }) && !small.get('b', { now: 3 }) && small.get('c', { now: 3 })); assert.equal(small.bytes, 80);
    const release = small.lease('a'); small.set('d', 'd', 60, { now: 4 }); assert.ok(small.get('a', { now: 5 }));
    small.sweep(5000); assert.equal(small.size, 1, 'only the active entry remains'); release(); release(); small.sweep(5000); assert.equal(small.bytes, 0);
    assert.equal(small.set('huge', 'x', 101), false);
  });
  const fixture = 'data/anthropic/live-test/run5/gsc-query-2026-09-01-2026-11-30.json.gz';
  const recorded = existsSync(fixture) ? JSON.parse(gunzipSync(readFileSync(fixture)).toString('utf8')) : null;
  const raw = ((Array.isArray(recorded) ? recorded : recorded?.rows) ?? Array.from({ length: 65_000 }, (_, i) => ({ keys: [`search phrase number ${i}`], clicks: i, impressions: i * 9, ctr: 0.11, position: 1 + (i % 90) }))) as { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[];
  const rows = raw.map(row => ({ query: row.keys[0], clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, avg_position: row.position, brand: row.clicks % 3 ? 'Branded' : 'Non-branded', prev_clicks: row.clicks % 7 ? row.clicks : null }));
  const input = (owner: string, list = rows, key: string | null = 'same') => ({ owner, kind: 'keywords', role: 'full' as const, title: 'All keywords', range: { start: '2026-09-01', end: '2026-11-30' }, columns: [{ key: 'query', label: 'Keyword', type: 'text' as const }, { key: 'clicks', label: 'Clicks', type: 'integer' as const }], rows: list, coverage: { rows: list.length, gscRequests: 3, truncated: false, note: '' }, ...(key ? { shared: { key, rowKey: 'query' } } : {}) });
  const megabytes = () => storeUsage().find(item => item.name === 'datasets')!.megabytes;
  await test(`${rows.length.toLocaleString('en-US')} ${recorded ? 'recorded' : 'generated'} rows are stored exactly, once, and shared between answers with their own order`, () => {
    store.clearDatasetsForTests(); const first = store.saveDataset(input('a')); const one = megabytes();
    const reversed = [...rows].reverse(); const second = store.saveDataset(input('b', reversed));
    assert.ok(megabytes() - one < 1, `second answer adds ${(megabytes() - one).toFixed(1)} MB to ${one} MB`);
    assert.deepEqual(first.rows, rows); assert.deepEqual(second.rowAt(0), reversed[0]); assert.deepEqual(second.rows.slice(-3), reversed.slice(-3));
    assert.equal(store.getDataset(first.id, 'b'), null, 'ownership is still checked'); assert.equal(store.getDataset(second.id, null), null);
    store.deleteDatasetsOf('a'); assert.ok(store.getDataset(second.id, 'b')); assert.ok(Math.abs(megabytes() - one) < 1);
    store.deleteDatasetsOf('b'); assert.equal(megabytes(), 0);
    console.log(`       (${one} MB per copy)`);
  });
  await test('the dataset limit holds with large datasets; an active download completes; expiry releases everything', () => {
    environment.DATASET_STORE_MAX_MB = '40'; store.clearDatasetsForTests();
    const first = store.saveDataset(input('a', rows, 'k0')); const release = store.leaseDataset(first.id);
    const download = store.csvChunks(first); let csv = download.next().value as string; csv += download.next().value;
    for (let i = 1; i <= 8; i += 1) store.saveDataset(input('a', rows, `k${i}`));
    assert.ok(megabytes() <= 40, `${megabytes()} MB`); assert.ok(store.getDataset(first.id, 'a'), 'being downloaded: kept');
    for (const chunk of download) csv += chunk; assert.equal(csv, store.datasetToCsv(first)); assert.equal(csv.split('\r\n').length, rows.length + 1); release();
    sweepAll(Date.now() + 61 * 60_000); assert.equal(megabytes(), 0); assert.equal(store.getDataset(first.id, 'a'), null);
    environment.DATASET_STORE_MAX_MB = '1'; assert.throws(() => store.saveDataset(input('a')), store.DatasetTooLargeError); delete environment.DATASET_STORE_MAX_MB;
  });
  await test('follow-up context refers to datasets; after eviction it keeps the question but asks for new data', () => {
    store.clearDatasetsForTests(); contexts.clearContextsForTests(); const dataset = store.saveDataset(input('a'));
    const id = contexts.saveContext({ owner: 'a', prompt: 'q', range: dataset.range, evidence: [], summaries: [], primaryKey: 'p', outcomes: [{ tool: 'gsc_keyword_rankings', datasets: [dataset] } as never] });
    assert.ok(storeUsage().find(item => item.name === 'contexts')!.megabytes < 1); assert.equal(contexts.loadContext(id, 'a')!.outcomes[0].datasets[0], dataset); assert.equal(contexts.loadContext(id, 'b'), null);
    store.clearDatasetsForTests(); const later = contexts.loadContext(id, 'a')!; assert.equal(later.outcomes.length, 0); assert.equal(later.primaryKey, undefined); assert.equal(later.prompt, 'q');
    sweepAll(Date.now() + 31 * 60_000); assert.equal(contexts.loadContext(id, 'a'), null);
  });
  const { gateUsage, ServerBusyError, withLargeRequestSlot } = await import('../lib/request-gate');
  await test('large requests: two at a time, a short queue, then a clear message; failures free their place', async () => {
    Object.assign(environment, { LARGE_REQUEST_QUEUE: '2', LARGE_REQUEST_WAIT_SECONDS: '5' }); let active = 0; let most = 0;
    const work = () => withLargeRequestSlot(async () => { active += 1; most = Math.max(most, active); await new Promise(resolve => setTimeout(resolve, 40)); active -= 1; throw new Error('x'); });
    const results = await Promise.allSettled(Array.from({ length: 5 }, work));
    assert.equal(most, 2); assert.equal(results.filter(item => item.status === 'rejected' && item.reason instanceof ServerBusyError).length, 1); assert.deepEqual(gateUsage(), { active: 0, waiting: 0 });
    environment.LARGE_REQUEST_WAIT_SECONDS = '0'; const slow = [1, 2].map(() => withLargeRequestSlot(() => new Promise(resolve => setTimeout(resolve, 60))));
    await assert.rejects(withLargeRequestSlot(async () => 1), ServerBusyError); await Promise.all(slow); assert.deepEqual(gateUsage(), { active: 0, waiting: 0 });
  });

  console.log('4. health');
  await test('health: 200 when ready, 503 otherwise, and nothing confidential in the response', async () => {
    const { healthStatus, productionProblems } = await import('../lib/production-checks');
    const folder = await freshFolder(); mode('production'); await admin.initializeLedger(0.0123);
    const route = await import('../app/api/health/route'); const response = await route.GET(); const text = await response.text();
    assert.equal(response.status, 200); assert.deepEqual(JSON.parse(text), { status: 'ok', checks: { application: 'ok', storage: 'ok', ledger: 'ok', configuration: 'ok' } });
    for (const secret of ['0.0123', 'secret', 'example', folder, 'correct horse']) assert.ok(!text.includes(secret));
    await fs.writeFile(budget.ledgerPath(), 'broken'); assert.deepEqual((await healthStatus()).checks, { application: 'ok', storage: 'ok', ledger: 'unavailable', configuration: 'ok' });
    delete environment.GOOGLE_PRIVATE_KEY; environment.APP_DATA_DIR = path.join(folder, 'absent');
    const health = await healthStatus(); assert.equal(health.status, 'unavailable'); assert.equal(health.checks.storage, 'unavailable'); assert.equal(health.checks.configuration, 'unavailable');
    const report = JSON.stringify(await productionProblems()); assert.match(report, /GOOGLE_PRIVATE_KEY/); assert.ok(!report.includes('secret-'));
  });

  await fs.rm(root, { recursive: true, force: true });
  console.log(failures ? `\n${failures} failed` : '\nall production-hardening tests passed'); if (failures) process.exit(1);
}
(process.argv[2] === 'worker' ? worker() : main()).catch(error => { console.error(error); process.exit(1); });
