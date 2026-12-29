/** Claude budget, answers and provider separation in shared storage. Local stand-in; `--real` uses the real store under a test prefix. No AI request. */
import './no-local-data';
import assert from 'node:assert/strict';
import { connectTestStore } from './test-store';

const MODEL = 'claude-haiku-5-5'; const environment = process.env as Record<string, string | undefined>; let passed = 0; let failures = 0;
async function test(name: string, fn: () => Promise<void>) { const start = Date.now(); try { await fn(); passed += 1; console.log(`  ok   ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`); } }

async function main() {
  const store = await connectTestStore('claude-budget', process.argv.includes('--real'));
  Object.assign(environment, { ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_TESTING_CAP_USD: '0.50', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_DAILY_REQUEST_LIMIT: '1000' });
  const budget = await import('../lib/anthropic-budget'); const admin = await import('../lib/ledger-admin'); const { upperBoundCostUsd } = await import('../lib/anthropic-pricing'); const bound = upperBoundCostUsd(MODEL, 1000, 200).costUsd;
  const reserve = () => budget.reserveAnthropicCall(new budget.InteractionBudget(), MODEL, 1000, 200); const blocked = (pattern: RegExp) => (error: unknown) => error instanceof budget.BudgetBlockedError && pattern.test(error.reason);
  const ledgerKeys = () => store.keys(`${store.prefix}*`);
  try {
    await test('Without a ledger every AI request is refused and none is created', async () => { await assert.rejects(reserve(), budget.BudgetBlockedError); assert.equal((await ledgerKeys()).length, 0); });
    await test('A new ledger starts from the spend already made and is not created twice', async () => { await admin.initializeLedger(0.4); assert.equal((await budget.readLedger()).uncertainUsd + (await budget.readLedger()).spentUsd, 0.4); await assert.rejects(admin.initializeLedger(0)); assert((await budget.budgetSnapshot()).remainingUsd <= 0.1 + 1e-9); });
    await test('Reservations at the same moment never pass the testing limit', async () => {
      environment.ANTHROPIC_TESTING_CAP_USD = String(0.4 + bound * 5 + 1e-9); const results = await Promise.allSettled(Array.from({ length: 12 }, reserve)); const made = results.filter(item => item.status === 'fulfilled').length; const ledger = await budget.readLedger();
      assert(made > 0 && made <= 5, `${made} reserved`); assert.equal(ledger.calls.filter(call => call.status === 'reserved').length, made); assert(budget.committedUsd(ledger) <= 0.4 + bound * 5 + 1e-9);
      while ((await budget.readLedger()).calls.filter(call => call.status === 'reserved').length < 5) await reserve(); await assert.rejects(reserve(), blocked(/cap/)); environment.ANTHROPIC_TESTING_CAP_USD = '0.50';
    });
    await test('A paid answer is settled at its real cost; one without a reply stays counted', async () => {
      const interaction = new budget.InteractionBudget(); const before = budget.committedUsd(await budget.readLedger()); const call = await budget.reserveAnthropicCall(interaction, MODEL, 1000, 200); const cost = await budget.settleAnthropicCall(interaction, call, { kind: 'success', usage: { input_tokens: 1000, output_tokens: 200 } as never }); assert(cost! > 0 && cost! <= bound); assert(Math.abs(budget.committedUsd(await budget.readLedger()) - before - cost!) < 1e-9);
      const lost = await budget.reserveAnthropicCall(interaction, MODEL, 1000, 200); await budget.settleAnthropicCall(interaction, lost, { kind: 'uncertain', failure: 'no reply' }); assert(Math.abs(budget.committedUsd(await budget.readLedger()) - before - cost! - bound) < 1e-9);
    });
    await test('The limits of Claude, Ahrefs and Semrush are separate records', async () => {
      const ahrefs = await import('../lib/ahrefs/budget'); const semrush = await import('../lib/semrush-budget'); assert.notEqual(ahrefs.ledgerKey(), `${store.prefix}:ledger`); await assert.rejects(ahrefs.readAhrefsLedger()); await assert.rejects((semrush as unknown as { semrushLedger: { read(): Promise<unknown> } }).semrushLedger.read()); assert((await budget.readLedger()).calls.length >= 7);
    });
    await test('An answer is stored for its own session only', async () => {
      const shared = await import('../lib/shared-answers'); const contexts = await import('../lib/ai-context-store'); const id = contexts.saveContext({ owner: 'session-a', prompt: 'test question', range: { start: '2026-11-01', end: '2026-11-30' }, outcomes: [], evidence: [], summaries: [], intent: null, primaryKey: '', deck: null } as never); await shared.shareAnswerSafely('session-a', id, []); contexts.clearContextsForTests();
      await shared.loadSharedContext(id, 'session-b', { datasets: true }); assert.equal(contexts.loadContext(id, 'session-b'), null); contexts.clearContextsForTests(); await shared.loadSharedContext(id, 'session-a', { datasets: true }); assert.equal(contexts.loadContext(id, 'session-a')?.prompt, 'test question');
    });
    await test('An unreachable store refuses AI requests', async () => { store.down = true; try { await assert.rejects(reserve(), budget.BudgetBlockedError); } finally { store.down = false; } });
  } finally { if (!await store.close()) { failures += 1; console.log('  FAIL test keys were left or a production ledger changed'); } }
  console.log(`${passed} passed, ${failures} failed`); process.exit(failures ? 1 : 0);
}
void main();
