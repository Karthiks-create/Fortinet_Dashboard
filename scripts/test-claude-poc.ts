/**
 * Offline regression tests for the Claude + GSC proof of concept.
 * No network: Claude and GSC are replaced by deterministic fakes, and the
 * budget ledger lives in a temporary directory.
 */
import './no-local-data';
import { interpretQuestion } from '../lib/query-intent';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type Anthropic from '@anthropic-ai/sdk';
import { answerWithClaude, buildDeck, deckTitle, findUngroundedNumbers, isAnthropicCreditError } from '../lib/anthropic-ask';
import { BudgetBlockedError, InteractionBudget, budgetSnapshot, classifyAnthropicFailure, readLedger, reserveAnthropicCall, settleAnthropicCall } from '../lib/anthropic-budget';
import { actualCostUsd, upperBoundCostUsd } from '../lib/anthropic-pricing';
import { GSC_AI_TOOLS, GscToolSession, aggregateRows, weeklyRows, clearGscCacheForTests, setGscTransportForTests, type GscRawRow } from '../lib/gsc-ai-tools';
import { loadDatasetRows } from '../lib/gsc-rows';
import { getDataset, pageDataset, datasetToCsv } from '../lib/ai-dataset-store';

const run = promisify(execFile);
const MODEL = 'claude-haiku-5-5';
const RANGE = { start: '2026-11-01', end: '2026-11-30' };
let passed = 0;
function assert(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(`FAIL: ${message}`); }
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed += 1; console.log(`  ok - ${name}`); }

// ------------------------------------------------------------ fake GSC

const PROPERTY = { clicks: 1_000_000, impressions: 50_000_000, ctr: 0.02, position: 12.5 };
const QUERY_ROWS = 60_000;
type Body = { startDate: string; endDate: string; dimensions: string[]; rowLimit?: number; startRow?: number; dimensionFilterGroups?: { filters: { expression: string }[] }[] };
const gscLog: Body[] = [];
function fakeGsc(body: Record<string, unknown>): Promise<{ rows?: GscRawRow[] }> {
  const b = body as unknown as Body; gscLog.push(b);
  const previous = b.startDate < RANGE.start;
  const dims = b.dimensions.join(',');
  const page = <T,>(all: (i: number) => T, total: number) => { const start = b.startRow ?? 0; const end = Math.min(start + (b.rowLimit ?? 25000), total); return Array.from({ length: Math.max(end - start, 0) }, (_, k) => all(start + k)); };
  if (dims === '') return Promise.resolve({ rows: [{ keys: [], ...(previous ? { clicks: 900_000, impressions: 48_000_000, ctr: 0.01875, position: 13.1 } : PROPERTY) }] });
  if (dims === 'date') {
    const days: GscRawRow[] = [];
    for (let d = new Date(`${b.startDate}T00:00:00Z`); d.toISOString().slice(0, 10) <= b.endDate; d.setUTCDate(d.getUTCDate() + 1)) { const i = days.length; days.push({ keys: [d.toISOString().slice(0, 10)], clicks: 30_000 + i * 100, impressions: 1_500_000 + i * 1000, ctr: (30_000 + i * 100) / (1_500_000 + i * 1000), position: 10 + (i % 5) }); }
    return Promise.resolve({ rows: days });
  }
  if (dims === 'query') {
    const filter = b.dimensionFilterGroups?.[0]?.filters[0]?.expression;
    const total = filter ? 40 : QUERY_ROWS;
    return Promise.resolve({ rows: page(i => ({ keys: [filter ? `${filter} term ${i}` : `fortinet keyword ${i}`], clicks: Math.max(5000 - i, 0), impressions: 20_000 - (i % 1000), ctr: 0.01, position: previous ? 2 + (i % 120) : 1 + (i % 120) }), total) });
  }
  if (dims === 'page') return Promise.resolve({ rows: page(i => ({ keys: [`https://www.fortinet.com/products/item-${i}`], clicks: previous ? 900 - (i % 50) * 3 : 900 - (i % 70) * 2, impressions: 40_000, ctr: 0.02, position: 8 }), 3_000) });
  if (dims === 'device') return Promise.resolve({ rows: [{ keys: ['DESKTOP'], clicks: 600_000, impressions: 30_000_000, ctr: 0.02, position: 11 }, { keys: ['MOBILE'], clicks: 380_000, impressions: 19_000_000, ctr: 0.02, position: 14 }, { keys: ['TABLET'], clicks: 20_000, impressions: 1_000_000, ctr: 0.02, position: 15 }] });
  return Promise.resolve({ rows: [] });
}

// ------------------------------------------------------------ fake Claude

type Script = (round: number, body: Anthropic.MessageCreateParamsNonStreaming) => Anthropic.Message;
function message(content: unknown[], stop: string, input = 2000, output = 120): Anthropic.Message {
  return { id: 'msg_test', type: 'message', role: 'assistant', model: MODEL, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: input, output_tokens: output } } as unknown as Anthropic.Message;
}
const toolUse = (name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id: `toolu_${name}`, name, input });
function fakeClient(script: Script, options: { counted?: (body: unknown) => number; fail?: unknown } = {}) {
  const calls = { create: 0, count: 0, countedBodies: [] as unknown[] };
  let round = 0;
  return {
    calls,
    messages: {
      async countTokens(body: Anthropic.MessageCountTokensParams) { calls.count += 1; calls.countedBodies.push(body); return { input_tokens: options.counted ? options.counted(body) : Math.ceil(JSON.stringify(body).length / 3.5) }; },
      async create(body: Anthropic.MessageCreateParamsNonStreaming) { calls.create += 1; if (options.fail) throw options.fail; return script(round++, body); },
    },
  };
}
/** Picks the tool a question needs, standing in for Claude's selection. */
function selectingClaude(answer: (toolResult: string) => string): Script {
  return (round, body) => {
    if (round === 0) {
      const question = String((body.messages[body.messages.length - 1] as { content: string }).content).toLowerCase();
      if (question.includes('keyword')) return message([toolUse('gsc_keyword_rankings', { comparison: 'previous_period' })], 'tool_use');
      if (question.includes('page')) return message([toolUse('gsc_page_performance', { comparison: 'previous_period' })], 'tool_use');
      if (question.includes('device')) return message([toolUse('gsc_breakdown', { dimension: 'device' })], 'tool_use');
      return message([toolUse('gsc_search_performance', {})], 'tool_use');
    }
    const last = body.messages[body.messages.length - 1] as { content: { content: string }[] };
    return message([{ type: 'text', text: answer(last.content[0].content) }], 'end_turn');
  };
}

// ------------------------------------------------------------ child process mode (cross-process concurrency)

async function child() {
  const interaction = new InteractionBudget();
  let ok = 0;
  for (let i = 0; i < 5; i += 1) { try { await reserveAnthropicCall(interaction, MODEL, 1000, 1000); ok += 1; } catch (error) { if (!(error instanceof BudgetBlockedError)) throw error; } }
  console.log(JSON.stringify({ ok }));
}

// ------------------------------------------------------------ tests

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fortinet-claude-test-'));
  const previousEnv = { ...process.env };
  const setLedger = async (name: string) => { process.env.ANTHROPIC_BUDGET_LEDGER_PATH = path.join(dir, `${name}.json`); };
  await setLedger('start');
  try {
    Object.assign(process.env, { AI_PRIMARY_PROVIDER: 'anthropic', AI_CLIENT_DATA_AUTHORIZED: 'true', AI_FALLBACK_ENABLED: 'false', ANTHROPIC_MODEL: MODEL, ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_MAX_INPUT_TOKENS: '8000', ANTHROPIC_MAX_OUTPUT_TOKENS: '1500', ANTHROPIC_MAX_TOOL_ROUNDS: '3', ANTHROPIC_DAILY_REQUEST_LIMIT: '1000', GSC_SITE_URL: 'https://www.fortinet.com/', GSC_REPORTING_LAG_DAYS: '3' });
    delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_TESTING_CAP_USD; delete process.env.VERCEL; delete process.env.GSC_MAX_PAGES;
    setGscTransportForTests(fakeGsc);

    console.log('pricing and safety rails');
    await test('Haiku 5.5 pricing tiers and upper bound', async () => {
      assert(near(actualCostUsd(MODEL, { input_tokens: 10_000, output_tokens: 1_000 }).costUsd, 0.0015), 'base tier cost');
      assert(near(actualCostUsd(MODEL, { input_tokens: 150_000, output_tokens: 1_000 }).costUsd, 0.0775), 'long-context tier applies to input and output');
      const bound = upperBoundCostUsd(MODEL, 2000, 1500);
      assert(bound.inputBound === 2164 && near(bound.costUsd, (2164 * 0.1 + 1500 * 0.5) / 1e6), 'upper bound uses counted input + margin and full max_tokens');
      assert(upperBoundCostUsd(MODEL, 96_000, 1500).longContext, 'margin can push the bound into the long-context tier');
      let refused = false; try { upperBoundCostUsd('claude-unknown', 10, 10); } catch { refused = true; }
      assert(refused, 'unknown model pricing is refused');
    });
    await test('fails closed without client-data authorization; credit errors; GSC-only tools; no SDK retries', async () => {
      process.env.AI_CLIENT_DATA_AUTHORIZED = 'false';
      const unauthorized = fakeClient(selectingClaude(() => 'x'));
      const closed = await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { client: unauthorized });
      assert(unauthorized.calls.create === 0 && unauthorized.calls.count === 0, 'nothing is sent to Claude without authorization');
      assert(closed.telemetry.ai === 'not_configured' && closed.deck.answer?.includes('1,000,000 clicks') && /without written insights/.test(closed.deck.notice ?? '') && !/switched off|budget/.test(closed.deck.notice ?? ''), 'the calculated data is still shown');
      process.env.AI_CLIENT_DATA_AUTHORIZED = 'true';
      assert(isAnthropicCreditError({ status: 402, message: 'credit balance is too low' }) && !isAnthropicCreditError({ status: 500, message: 'x' }), 'credit detection');
      assert(GSC_AI_TOOLS.length === 6 && GSC_AI_TOOLS.every(tool => tool.name.startsWith('gsc_')), 'six read-only GSC tools (the stored-snapshot Semrush tool is offered only for Semrush questions)');
      assert((await fs.readFile(path.join(process.cwd(), 'lib', 'anthropic-ask.ts'), 'utf8')).includes('maxRetries: 0'), 'SDK client keeps maxRetries: 0');
      assert((await fs.readFile(path.join(process.cwd(), 'lib', 'anthropic-ask.ts'), 'utf8')).includes('fetch: (url, init) => fetch(url, init)'), "the client uses the runtime's own fetch, which Cloudflare Workers need");
    });

    console.log('1. oversized input prevention');
    await test('request above ANTHROPIC_MAX_INPUT_TOKENS is refused before any paid call', async () => {
      await setLedger('oversized');
      const client = fakeClient(selectingClaude(() => 'x'), { counted: () => 9_000 });
      await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client }).then(result => assert(result.telemetry.ai === 'input_limit' && result.deck.answer?.includes('1,000,000 clicks'), 'calculated answer without a paid call'));
      // Counting is free and repeats while the prefetched lists are shortened; no paid request is made.
      assert(client.calls.create === 0 && client.calls.count >= 1, 'no paid request was made');
      assert((await readLedger()).calls.length === 0, 'nothing reserved');
    });
    await test('when the tool definitions do not fit, the data already retrieved is answered without them', async () => {
      await setLedger('withouttools');
      const client = fakeClient(() => message([{ type: 'text', text: 'Clicks were {{clicks:total}}.' }], 'end_turn'), { counted: body => ('tools' in (body as object) ? 9_000 : 2_000) });
      const result = await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client });
      const last = client.calls.countedBodies.at(-1) as Anthropic.MessageCountTokensParams;
      assert(result.telemetry.ai === 'used' && client.calls.create === 1 && !last.tools && !last.tool_choice && !String(last.system).includes('Tool parameters'), 'one paid request, without tools');
      assert((await readLedger()).calls.length === 1, 'reserved and recorded as usual');
    });
    await test('token count covers system prompt, tool definitions, conversation and tool results', async () => {
      await setLedger('countbody');
      const client = fakeClient(selectingClaude(() => 'Clicks were 1,000,000.'));
      await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE, conversation: [{ role: 'user', content: 'earlier question' }, { role: 'assistant', content: 'earlier answer' }] }, { alwaysAskClaude: true, client });
      const second = client.calls.countedBodies[1] as Anthropic.MessageCountTokensParams;
      const json = JSON.stringify(second);
      assert(typeof second.system === 'string' && second.tools?.length === 6 && json.includes('earlier answer') && json.includes('tool_result') && json.includes('"tool_use"'), 'count request includes every input component');
      assert(!('max_tokens' in second), 'count request has no max_tokens');
    });

    console.log('2. cumulative interaction cost limit');
    await test('second round is blocked when the whole interaction would exceed the limit', async () => {
      await setLedger('interaction');
      const firstBound = upperBoundCostUsd(MODEL, 2000, 1500).costUsd; // 0.0009664
      const firstActual = actualCostUsd(MODEL, { input_tokens: 2000, output_tokens: 120 }).costUsd; // 0.00026
      process.env.ANTHROPIC_MAX_COST_PER_INTERACTION_USD = String(firstBound + 0.0001); // fits one round, not one actual + one bound
      assert(firstActual + firstBound > firstBound + 0.0001, 'scenario sanity');
      const client = fakeClient(selectingClaude(() => 'x'), { counted: () => 2000 });
      await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client }).then(result => assert(result.telemetry.ai === 'budget' && /without written insights/.test(result.deck.notice ?? '') && result.deck.slides.length > 0, 'interaction limit: data shown, insights paused'));
      assert(client.calls.create === 1, 'only the first round was sent');
      const ledger = await readLedger();
      assert(ledger.calls.length === 1 && near(ledger.spentUsd, firstActual) && ledger.reservedUsd === 0, 'first round reconciled to actual usage');
      const dailyBefore = process.env.ANTHROPIC_DAILY_REQUEST_LIMIT; process.env.ANTHROPIC_DAILY_REQUEST_LIMIT = '1';
      const limited = await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client });
      assert(limited.telemetry.ai === 'daily' && /daily limit for written insights/.test(limited.deck.notice ?? '') && limited.deck.slides.length > 0 && client.calls.create === 1, 'daily limit: data shown, the notice says when insights return, nothing sent');
      if (dailyBefore === undefined) delete process.env.ANTHROPIC_DAILY_REQUEST_LIMIT; else process.env.ANTHROPIC_DAILY_REQUEST_LIMIT = dailyBefore;
      process.env.ANTHROPIC_MAX_COST_PER_INTERACTION_USD = '0.02';
    });

    console.log('3. concurrent reservations');
    await test('parallel in-process reservations never exceed the cap', async () => {
      await setLedger('concurrent');
      const bound = upperBoundCostUsd(MODEL, 1000, 1000).costUsd;
      process.env.ANTHROPIC_TESTING_CAP_USD = String(bound * 3 + bound / 2);
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => reserveAnthropicCall(new InteractionBudget(), MODEL, 1000, 1000)));
      assert(results.filter(result => result.status === 'fulfilled').length === 3, 'exactly three fit');
      assert(near((await readLedger()).reservedUsd, bound * 3), 'reserved total');
    });
    await test('reservations from separate processes never exceed the cap', async () => {
      await setLedger('cross-process');
      const bound = upperBoundCostUsd(MODEL, 1000, 1000).costUsd;
      const env = { ...process.env, ANTHROPIC_TESTING_CAP_USD: String(bound * 6 + bound / 2), CLAUDE_TEST_CHILD: '1' };
      const tsx = path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
      const outputs = await Promise.all(Array.from({ length: 4 }, () => run(process.execPath, [tsx, __filename], { env })));
      const total = outputs.reduce((sum, output) => sum + JSON.parse(output.stdout.trim().split('\n').pop()!).ok, 0);
      const ledger = await readLedger();
      assert(total === 6 && ledger.calls.length === 6 && near(ledger.reservedUsd, bound * 6), `exactly six reservations across processes (got ${total})`);
      delete process.env.ANTHROPIC_TESTING_CAP_USD;
    });

    console.log('4. uncertain billing failures');
    await test('5xx/529/timeouts keep the reservation; 4xx releases it', async () => {
      assert(classifyAnthropicFailure({ status: 529 }).kind === 'uncertain' && classifyAnthropicFailure({ status: 500 }).kind === 'uncertain' && classifyAnthropicFailure(new Error('Request timed out.')).kind === 'uncertain' && classifyAnthropicFailure({ status: 408 }).kind === 'uncertain', 'uncertain classes');
      assert(classifyAnthropicFailure({ status: 400 }).kind === 'not_billed' && classifyAnthropicFailure({ status: 429 }).kind === 'not_billed', 'definitive rejections');
      await setLedger('uncertain');
      const overloaded = Object.assign(new Error('Overloaded'), { status: 529 });
      const client = fakeClient(selectingClaude(() => 'x'), { counted: () => 2000, fail: overloaded });
      await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client }).then(result => assert(result.telemetry.ai === 'failed' && result.deck.slides.length > 0, 'data shown after a failed AI request'));
      assert(client.calls.create === 1, 'no automatic retry');
      let ledger = await readLedger();
      const bound = upperBoundCostUsd(MODEL, 2000, 1500).costUsd;
      assert(ledger.calls[0].status === 'uncertain' && near(ledger.uncertainUsd, bound) && ledger.reservedUsd === 0, 'reservation kept as uncertain spend');
      assert(near((await budgetSnapshot()).remainingUsd, 5 - bound), 'uncertain spend reduces remaining budget');
      const rejected = Object.assign(new Error('Bad request'), { status: 400 });
      await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client: fakeClient(selectingClaude(() => 'x'), { counted: () => 2000, fail: rejected }) }).catch(() => undefined);
      ledger = await readLedger();
      assert(ledger.calls[1].status === 'released' && near(ledger.uncertainUsd, bound), '4xx released its reservation');
    });

    console.log('5. budget changes on an existing ledger');
    await test('ANTHROPIC_BUDGET_USD changes apply without resetting spend; v1 ledgers migrate', async () => {
      await setLedger('budget-change');
      const interaction = new InteractionBudget();
      const reservation = await reserveAnthropicCall(interaction, MODEL, 1000, 100);
      await settleAnthropicCall(interaction, reservation, { kind: 'success', usage: { input_tokens: 1000, output_tokens: 100 } });
      const spent = (await readLedger()).spentUsd;
      process.env.ANTHROPIC_BUDGET_USD = '7';
      await reserveAnthropicCall(new InteractionBudget(), MODEL, 1000, 100);
      let ledger = await readLedger();
      assert(ledger.budgetUsd === 7 && near(ledger.spentUsd, spent) && ledger.calls.length === 2 && ledger.budgetHistory.some(item => item.budgetUsd === 7), 'budget raised, spend and history preserved');
      process.env.ANTHROPIC_BUDGET_USD = String(spent / 2);
      await reserveAnthropicCall(new InteractionBudget(), MODEL, 1000, 100).then(() => assert(false, 'lowered budget must block'), error => assert(error instanceof BudgetBlockedError, 'blocked by lowered budget'));
      process.env.ANTHROPIC_BUDGET_USD = '5';
      await fs.writeFile(process.env.ANTHROPIC_BUDGET_LEDGER_PATH!, JSON.stringify({ version: 1, budgetUsd: 5, reservedUsd: 0.001, spentUsd: 0.0000038, calls: [{ id: 'a', reservedUsd: 0.00017, actualUsd: 0.0000038, status: 'reconciled', createdAt: '2026-12-22T00:00:00Z' }, { id: 'b', reservedUsd: 0.001, actualUsd: null, status: 'reserved', createdAt: '2026-12-22T00:00:01Z' }] }));
      ledger = await readLedger();
      assert(ledger.version === 2 && near(ledger.spentUsd, 0.0000038) && near(ledger.uncertainUsd, 0.001) && ledger.calls.length === 2, 'v1 spend preserved; interrupted reservation kept as uncertain');
    });

    console.log('6. accurate GSC property totals');
    await test('KPI totals come from the property-level query, not summed rows', async () => {
      clearGscCacheForTests(); gscLog.length = 0;
      const session = new GscToolSession(RANGE, 'owner-a');
      const outcome = await session.execute('gsc_search_performance', {});
      const data = outcome.deckData as { totals: typeof PROPERTY; dateAggregate: typeof PROPERTY };
      assert(data.totals.clicks === PROPERTY.clicks && data.totals.impressions === PROPERTY.impressions && data.totals.ctr === PROPERTY.ctr && data.totals.position === PROPERTY.position, 'property totals used');
      const summary = outcome.summary as { totals: { cite: string; values: number[] } };
      assert(summary.totals.cite === 'total' && JSON.stringify(summary.totals.values) === JSON.stringify([1_000_000, 50_000_000, 2, 12.5]), 'summary carries property totals');
      assert(session.evidence.get('clicks:total')?.value === 1_000_000 && session.evidence.get('position:total')?.value === 12.5, 'property totals registered as evidence');
      assert(gscLog.some(body => body.dimensions.length === 0) && !gscLog.some(body => body.dimensions.includes('query')), 'dimensionless totals request; no query rows needed');
      const days = [{ clicks: 10, impressions: 100, ctr: 0.1, position: 2 }, { clicks: 30, impressions: 900, ctr: 0.0333, position: 10 }];
      const aggregate = aggregateRows(days);
      assert(aggregate.clicks === 40 && aggregate.impressions === 1000 && near(aggregate.ctr, 0.04) && near(aggregate.position, 9.2), 'CTR = clicks/impressions, position impression-weighted (not averaged)');
      const deck = buildDeck(session.outcomes, 'Clicks were 1,000,000.', 'q', 'month');
      // A summary answer shows the property totals as its primary table (no duplicate KPI cards).
      const table = deck.slides[deck.layout!.primary[0]];
      assert(table?.type === 'data_table' && table.rows[0].current === '1,000,000' && table.rows[2].current === '2.00%' && table.rows[3].current === '12.50', 'summary table shows property totals');
      const metricDeck = buildDeck(session.outcomes, 'Clicks were 1,000,000.', 'q', 'month', [], { intent: interpretQuestion('How many clicks did we get in November 2026?', { finalizedThrough: '2026-12-19' }) });
      const kpi = metricDeck.slides.find(slide => slide.type === 'kpi_tiles');
      assert(kpi && kpi.type === 'kpi_tiles' && kpi.totals.find(total => total.key === 'gsc_clicks')?.current === 1_000_000 && kpi.totals.find(total => total.key === 'gsc_ctr')?.current === 2, 'KPI cards (collapsed) show property totals');
    });

    await test('weekly trend: Monday-start weeks, partial weeks flagged, weighted metrics', async () => {
      const days = Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, clicks: 100 + i, impressions: 1000 + 10 * i, ctr: 0, position: 5 + (i % 3) }));
      const weeks = weeklyRows(days);
      assert(weeks.length === 6 && weeks[0].first === '2026-11-01' && weeks[0].days === 1 && !weeks[0].complete && weeks[5].first === '2026-11-30' && !weeks[5].complete, 'Nov 2026: partial first and last weeks');
      const full = weeks.filter(week => week.complete);
      assert(full.length === 4 && full.every(week => week.days === 7) && full[0].weekStart === '2026-11-02', 'four full Monday weeks');
      assert(weeks.reduce((sum, week) => sum + week.clicks, 0) === days.reduce((sum, day) => sum + day.clicks, 0), 'weeks sum to the daily data');
      const w = aggregateRows(days.slice(1, 8));
      assert(near(full[0].ctr, w.ctr) && near(full[0].position, w.position), 'week CTR and position recalculated, not averaged');
      clearGscCacheForTests();
      const outcome = await new GscToolSession(RANGE, 'owner-a').execute('gsc_search_performance', {});
      const deck = buildDeck([outcome], 'x', 'q', 'week');
      const weekly = deck.slides.find(slide => slide.title === 'Weekly trend');
      assert(weekly?.type === 'trend_chart' && weekly.series.length === 6 && weekly.series.filter(point => point.partial === 1).length === 2, 'weekly chart keeps partial weeks, flagged');
      assert(weekly?.type === 'trend_chart' && weekly.series[0].label === 'Nov 1*' && String(weekly.series[0].detail).includes('partial week: 1 of 7 days') && /Partial periods/.test(weekly.subtitle ?? ''), 'partial weeks labelled in chart and subtitle');
      assert(deck.slides.filter(slide => slide.type === 'trend_chart').length === 1, 'one trend chart, no duplicate daily/weekly charts');
      assert(outcome.datasets.some(dataset => dataset.kind === 'weekly_trend' && dataset.rows.length === 6), 'weekly table keeps partial weeks');
      const changes = (outcome.summary.weekly_trend as { changes: { week_over_week_cites: string[]; first_to_last_full_week_cite: string } }).changes;
      const fullWeeks = (outcome.deckData as { weekly: { complete: boolean; weekStart: string; clicks: number }[] }).weekly.filter(week => week.complete);
      const session = new GscToolSession(RANGE, 'owner-a'); await session.execute('gsc_search_performance', {});
      const firstToLast = session.evidence.get(`clicks_change_pct:${changes.first_to_last_full_week_cite}`);
      assert(changes.week_over_week_cites.length === 3 && firstToLast && near(firstToLast.value, ((fullWeeks[3].clicks - fullWeeks[0].clicks) / fullWeeks[0].clicks) * 100) && firstToLast.comparison?.period.start === fullWeeks[0].weekStart, 'week-over-week and first-to-last changes computed in code, with their periods');
    });

    console.log('7. distinct tool selection and responses');
    await test('each tool requests its own GSC dimensions and returns its own summary', async () => {
      const expectations: [string, Record<string, unknown>, string[], string][] = [
        ['gsc_search_performance', {}, ['', 'date'], 'totals'],
        ['gsc_keyword_rankings', {}, ['query'], 'top_keywords'],
        ['gsc_page_performance', {}, ['page'], 'top_pages'],
        ['gsc_breakdown', { dimension: 'device' }, ['device'], 'breakdown'],
      ];
      for (const [tool, input, dims, key] of expectations) {
        clearGscCacheForTests(); gscLog.length = 0;
        const outcome = await new GscToolSession(RANGE, 'owner-a').execute(tool, input);
        const requested = [...new Set(gscLog.map(body => body.dimensions.join(',')))].sort();
        assert(JSON.stringify(requested) === JSON.stringify([...dims].sort()), `${tool} requested only ${dims.join('+')} (got ${requested.join('+')})`);
        assert(key in outcome.summary && outcome.summary.tool === tool, `${tool} summary has ${key}`);
      }
      gscLog.length = 0;
      const repeat = await new GscToolSession(RANGE, 'owner-a').execute('gsc_breakdown', { dimension: 'device' });
      assert(repeat.gscRequests === 0 && repeat.cacheHits === 1 && gscLog.length === 0, 'repeat request served from cache');
      let invalid = false; try { await new GscToolSession(RANGE, 'owner-a').execute('gsc_breakdown', { dimension: 'browser' }); } catch { invalid = true; }
      assert(invalid, 'invalid input rejected');
    });
    await test('code selects the tool from the question; Claude repeating it costs no extra GSC request; the response reflects it', async () => {
      const cases: [string, string, string][] = [['Summarize clicks and CTR', 'gsc_search_performance', 'Search performance'], ['Which keywords moved?', 'gsc_keyword_rankings', 'keywords'], ['Which pages gained clicks?', 'gsc_page_performance', 'pages_result'], ['Split by device', 'gsc_breakdown', 'breakdown_device_result']];
      for (const [prompt, tool, marker] of cases) {
        await setLedger(`select-${tool}`);
        clearGscCacheForTests(); gscLog.length = 0;
        const result = await answerWithClaude({ owner: 'owner-a', prompt, timeline: RANGE }, { alwaysAskClaude: true, client: fakeClient(selectingClaude(() => 'Done.')) });
        const [first, ...rest] = result.telemetry.toolCalls;
        assert(first?.name === tool && first.prefetched && first.ok, `${prompt} → ${tool} (prefetched by code)`);
        assert(rest.every(call => call.duplicate || call.name !== tool), `${prompt}: Claude repeating ${tool} is answered from the same data`);
        assert(rest.filter(call => call.duplicate).every(call => call.gscRequests === 0), 'duplicates make no GSC request');
        assert(result.deck.slides.some(slide => slide.title === marker) || result.datasets.some(dataset => dataset.kind === marker), `${tool} response contains ${marker}`);
        assert(!(result.deck.answerKind === 'summary' && result.deck.slides.some(slide => slide.type === 'kpi_tiles')), 'summary answers do not repeat the totals as KPI cards');
      }
    });

    console.log('8. large datasets without excessive Claude input');
    await test('60,000 keyword rows reach the frontend; Claude receives a compact summary', async () => {
      clearGscCacheForTests(); gscLog.length = 0;
      await setLedger('large');
      const client = fakeClient(selectingClaude(() => 'Observed keywords: 60,000.'));
      const result = await answerWithClaude({ owner: 'owner-a', prompt: 'Show keyword rankings', timeline: RANGE }, { alwaysAskClaude: true, client });
      const keywords = result.datasets.find(dataset => dataset.kind === 'keywords');
      assert(keywords && keywords.totalRows === QUERY_ROWS && !keywords.coverage.truncated && keywords.preview.length === 25, 'complete dataset available with preview');
      // The question does not ask for change, so the comparison Claude requested is not retrieved.
      assert(result.telemetry.recordsRetrieved === QUERY_ROWS && result.telemetry.gscRequests === 3, `current period only, 3 pages (${result.telemetry.gscRequests} requests)`);
      assert(result.deck.details?.some(item => item.label === 'Comparison' && item.value.includes('not retrieved')), 'skipped comparison disclosed in the report details');
      const call = result.telemetry.toolCalls[0];
      assert(call.recordsSentToClaude <= 35 && call.summaryChars < 12_000, `compact summary (${call.recordsSentToClaude} records, ${call.summaryChars} chars)`);
      assert(Math.max(...result.telemetry.countedInputTokens) < 8000, `round input stays under the limit (${result.telemetry.countedInputTokens.join(', ')})`);
      const stored = await loadDatasetRows(getDataset(keywords.id, 'owner-a')!);
      assert(getDataset(keywords.id, 'owner-b') === null && getDataset(keywords.id, null) === null, 'datasets are visible only to the session that created them');
      assert(pageDataset(stored, 59_990, 25).rows.length === 10 && datasetToCsv(stored).split('\r\n').length === QUERY_ROWS + 1, 'paging and CSV cover every row');
    });
    await test('retrieval limits are disclosed, never silent', async () => {
      clearGscCacheForTests();
      process.env.GSC_MAX_PAGES = '2';
      const outcome = await new GscToolSession(RANGE, 'owner-a').execute('gsc_keyword_rankings', {});
      const coverage = outcome.summary.coverage as { truncated: boolean; note: string };
      assert(outcome.truncated && coverage.truncated && /^Showing [\d,]+ available keywords\.$/.test(coverage.note) && outcome.datasets[0].coverage.truncated, 'truncation flagged to Claude and frontend');
      const truncatedDeck = buildDeck([outcome], 'x', 'q', 'month');
      assert(!truncatedDeck.notice && truncatedDeck.details?.some(item => item.label === 'Coverage' && /available keywords/.test(item.value)) && !/limit|Incomplete/.test(JSON.stringify([truncatedDeck.details, outcome.datasets.map(item => item.coverage.note)])), `the most clicked keywords are not affected, so only the details and the table say it (${truncatedDeck.notice})`);
      const lowest = buildDeck([await new GscToolSession(RANGE, 'owner-a').execute('gsc_keyword_rankings', { sort_by: 'position', sort_direction: 'asc' })], 'x', 'q', 'month');
      assert(/^This ranking covers the [\d,]+ available keywords\.$/.test(lowest.notice ?? ''), `another order can miss keywords, so the answer says so (${lowest.notice})`);
      delete process.env.GSC_MAX_PAGES; clearGscCacheForTests();
    });

    await test('datasets saved by the ask route bundle are readable by the dataset route bundle', async () => {
      // Next.js inlines lib modules into each route bundle; simulate two module copies.
      const modulePath = require.resolve('../lib/ai-dataset-store');
      const copyA = require(modulePath) as typeof import('../lib/ai-dataset-store');
      delete require.cache[modulePath];
      const copyB = require(modulePath) as typeof import('../lib/ai-dataset-store');
      assert(copyA !== copyB, 'two distinct module instances');
      const saved = copyA.saveDataset({ owner: 'owner-a', kind: 'probe', title: 'probe', range: RANGE, columns: [], rows: [{ x: 1 }], coverage: { rows: 1, gscRequests: 0, truncated: false, note: '' } });
      assert(copyB.getDataset(saved.id, 'owner-a')?.id === saved.id, 'shared store across bundles');
      assert(copyB.getDataset(saved.id, 'owner-b') === null, 'ownership still enforced across bundles');
    });

    await test('long prompts become titles cut at a word boundary', async () => {
      const prompt = "Show Fortinet's overall organic search performance for November 2026, including total clicks, impressions, CTR, average position and weekly performance trends.";
      const title = deckTitle(prompt);
      assert(title.length <= 120 && title.endsWith('…') && !/\s…$/.test(title) && prompt.startsWith(title.slice(0, -1)) && title === "Show Fortinet's overall organic search performance for November 2026, including total clicks, impressions, CTR…", title);
    });

    console.log('9. fabricated metrics');
    await test('a figure typed without data is never shown as fact; the data is always retrieved by code', async () => {
      await setLedger('no-tool');
      const client = fakeClient(() => message([{ type: 'text', text: 'Clicks were about 2,500,000.' }], 'end_turn'));
      const result = await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client });
      assert(result.telemetry.toolCalls[0]?.prefetched && result.telemetry.ungroundedNumbers.includes('2,500,000'), 'data retrieved by code; typed figure flagged');
      assert(!result.deck.answer?.includes('2,500,000') && result.deck.answer?.includes('1,000,000 clicks'), `typed figure omitted; deterministic answer instead (${result.deck.answer})`);
      assert(!result.deck.details?.some(item => item.label === 'Omitted statements') && Object.values(result.telemetry.narrativeIssues ?? {}).some(list => list.length), 'omission recorded for diagnostics, not shown');
    });
    await test('figures not present in tool results are flagged and omitted; tables stay GSC-derived', async () => {
      await setLedger('fabricated');
      const result = await answerWithClaude({ owner: 'owner-a', prompt: 'Summarize performance', timeline: RANGE }, { alwaysAskClaude: true, client: fakeClient(selectingClaude(() => 'Clicks were {{clicks:total}} at a {{ctr:total}} CTR and position {{position:total}}.\n\nKey findings:\n- Impressions hit 73,400,000 and CTR rose 4.7%.\n- Clicks were {{clicks:total}}.')) });
      assert(result.telemetry.ungroundedNumbers.includes('73,400,000') && result.telemetry.ungroundedNumbers.includes('4.7%'), `fabricated figures flagged (${result.telemetry.ungroundedNumbers.join(', ')})`);
      assert(result.telemetry.citations === 4 && result.deck.answer?.includes('1,000,000') && result.deck.answer.includes('2.00%') && result.deck.answer.includes('12.50'), `cited figures rendered from evidence (${result.deck.answer})`);
      assert(!JSON.stringify([result.deck.answer, result.deck.findings]).includes('73,400,000') && result.deck.findings?.length === 1, 'the unverified statement is omitted, the verified one kept');
      assert(!result.deck.details?.some(item => item.label === 'Omitted statements') && Object.values(result.telemetry.narrativeIssues ?? {}).some(list => list.length), 'omission recorded for diagnostics');
      assert(result.deck.details?.some(item => item.label === 'Reference figures' && item.value.includes('1,000,000 clicks') && item.value.includes('average position 12.50')), 'key figures generated deterministically (report details)');
      const table = result.deck.slides[result.deck.layout!.primary[0]];
      assert(table?.type === 'data_table' && table.rows[1].current === PROPERTY.impressions.toLocaleString('en-US'), 'summary table unaffected by narrative');
      assert(findUngroundedNumbers('In 2026 the top 10 keywords on 2026-11-30 held 7 positions.', []).length === 0, 'years, dates and small counts are not flagged');
      assert(findUngroundedNumbers('Clicks fell 10.0% to 1.2M.', [-10, 1_201_000]).length === 0, 'rounded and abbreviated figures match');
    });

    console.log(JSON.stringify({ passed: true, tests: passed, networkRequests: 0, providerCalls: 0 }));
  } finally {
    setGscTransportForTests(null);
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, previousEnv);
    await fs.rm(dir, { recursive: true, force: true });
  }
}

if (process.env.CLAUDE_TEST_CHILD === '1') void child();
else main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
