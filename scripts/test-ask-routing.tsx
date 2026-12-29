/** Ask AI: plain-language retrieval without AI, periods, clarifications and failures. No network and no paid request. */
import './no-local-data';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { answerWithClaude, needsClaude } from '../lib/anthropic-ask';
import { clearGscCacheForTests, DataSourceError, setGscTransportForTests, type GscRawRow } from '../lib/gsc-ai-tools';
import { interpretQuestion, normalizeQuestion } from '../lib/query-intent';
import { AskAiAnswer } from '../components/approved/AskAiAnswer';
import { createCsv, createWorkbook } from '../lib/xlsx';

(globalThis as { React?: typeof React }).React = React;
process.env.GSC_REPORTING_LAG_DAYS = '3';
const FINAL = '2026-12-20'; // today: Wednesday, December 23, 2026
let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) { await fn(); passed += 1; console.log(`  ok - ${name}`); }
const ask = (prompt: string, finalizedThrough = FINAL, prior?: ReturnType<typeof interpretQuestion>) => interpretQuestion(prompt, { finalizedThrough, prior: prior ? { range: prior.period.range, intent: prior } : null });
const dates = (prompt: string, finalizedThrough = FINAL) => { const { range } = ask(prompt, finalizedThrough).period; return `${range.start}..${range.end}`; };

const requests: { startDate: string; endDate: string; dimensions: string[] }[] = [];
function gsc(body: Record<string, unknown>): Promise<{ rows?: GscRawRow[] }> {
  const { startDate, endDate, dimensions, startRow = 0 } = body as { startDate: string; endDate: string; dimensions: string[]; startRow?: number };
  requests.push({ startDate, endDate, dimensions });
  if (startRow) return Promise.resolve({ rows: [] });
  if (dimensions.join() === 'query') return Promise.resolve({ rows: Array.from({ length: 5000 }, (_, i) => ({ keys: [`keyword ${i}`], clicks: 5000 - i, impressions: 10_000 + i, ctr: (5000 - i) / (10_000 + i), position: 1 + (i % 90) + 0.456 })) });
  if (dimensions.join() === 'date') { const rows: GscRawRow[] = []; for (let d = new Date(`${startDate}T00:00:00Z`); d.toISOString().slice(0, 10) <= endDate; d.setUTCDate(d.getUTCDate() + 1)) rows.push({ keys: [d.toISOString().slice(0, 10)], clicks: 100, impressions: 1000, ctr: 0.1, position: 9 }); return Promise.resolve({ rows }); }
  return Promise.resolve({ rows: [{ keys: [], clicks: 700, impressions: 7000, ctr: 0.1, position: 9 }] });
}
const calls = { create: 0, count: 0, bodies: [] as { messages: { content: unknown }[] }[] };
let counted: (body: unknown) => number = body => Math.ceil(JSON.stringify(body).length / 3.5);
let respond: () => unknown = () => ({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Clicks were {{clicks:total}}.' }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 50 } });
const client = { messages: { async countTokens(body: unknown) { calls.count += 1; return { input_tokens: counted(body) }; }, async create(body: unknown) { calls.create += 1; calls.bodies.push(body as never); return respond(); } } } as never;
const reset = () => { calls.create = 0; calls.count = 0; calls.bodies = []; requests.length = 0; };

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-routing-')); const before = { ...process.env };
  try {
    Object.assign(process.env, { AI_PRIMARY_PROVIDER: 'anthropic', AI_CLIENT_DATA_AUTHORIZED: 'true', AI_FALLBACK_ENABLED: 'false', ANTHROPIC_MODEL: 'claude-haiku-5-5', ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_MAX_INPUT_TOKENS: '8000', ANTHROPIC_MAX_OUTPUT_TOKENS: '1500', ANTHROPIC_DAILY_REQUEST_LIMIT: '1000', ANTHROPIC_BUDGET_LEDGER_PATH: path.join(dir, 'ledger.json'), GSC_SITE_URL: 'https://www.fortinet.com/' });
    delete process.env.ANTHROPIC_TESTING_CAP_USD; delete process.env.ANTHROPIC_API_KEY; delete process.env.GSC_MAX_PAGES;
    setGscTransportForTests(gsc); clearGscCacheForTests();

    await test('abbreviations and misspellings mean the full words; quoted keywords are left alone', () => {
      assert.equal(normalizeQuestion('top 10 kws by pos and imps'), 'top 10 keywords by position and impressions');
      assert.equal(normalizeQuestion('kw containing "kw pos"'), 'keywords containing "kw pos"');
      for (const word of ['kws', 'kw', 'keywords', 'key words', 'keywrods', 'KWs']) assert.equal(ask(`top 10 ${word}`).entity, 'keywords', word);
      assert.equal(ask('top 10 kw by pos').sort.metric, 'position'); assert.equal(ask('top 10 kw by imps').sort.metric, 'impressions'); assert.equal(ask('top 10 kw by CTR').sort.metric, 'ctr');
    });
    await test('relative periods use complete Monday-to-Sunday weeks and calendar months', () => {
      assert.equal(dates('top 10 kws of last week'), '2026-12-14..2026-12-20');
      assert.equal(dates('previous week top pages'), '2026-12-14..2026-12-20');
      assert.equal(dates('top 10 keywords last month'), '2026-11-01..2026-11-30');
      assert.equal(dates('keywords for the last three months'), '2026-09-01..2026-11-30');
      assert.equal(dates('keywords in the last 7 days'), '2026-12-14..2026-12-20');
      assert.equal(dates('clicks from 2026-12-01 to 2026-12-10'), '2026-12-01..2026-12-10');
      assert.equal(dates('clicks 12/10/2026 to 12/16/2026'), '2026-12-10..2026-12-16');
      assert.equal(dates('top keywords on December 10'), '2026-12-10..2026-12-10');
      assert.equal(dates('Top 10 December keywords'), '2026-12-01..2026-12-20');
    });
    await test('dates without final data are disclosed, never replaced by another period', () => {
      // Monday, December 21: last week is known, but only its first five days are final.
      const partial = ask('top 10 kws of last week', '2026-12-18');
      assert.deepEqual([partial.period.range.start, partial.period.range.end, partial.period.partial, partial.period.requested?.end], ['2026-12-14', '2026-12-18', true, '2026-12-20']);
      const week = ask('top 10 keywords this week');
      assert.equal(week.issue?.kind, 'period_unavailable'); assert.match(week.clarification!, /available through Dec 20, 2026.*Dec 21–27, 2026/); assert.deepEqual(week.issue!.suggestions[0], 'Show the top 10 keywords by clicks for last week');
      assert.equal(ask('clicks yesterday').issue?.kind, 'period_unavailable');
      assert.equal(ask('clicks from 2026-12-10 to 2026-12-01').issue?.kind, 'invalid_period'); assert.equal(ask('clicks on November 31').issue?.kind, 'invalid_period'); assert.equal(ask('clicks on 05/06/2026').issue?.kind, 'invalid_period');
      assert.equal(ask('performance next month').issue?.kind, 'invalid_period');
    });
    await test('a period in the question replaces the one in the conversation; the subject carries over', () => {
      const prior = ask('Top 20 non-branded keywords by impressions in November 2026');
      for (const [question, range] of [['I need a keyword position for last week give me only top 10 keywords', '2026-12-14'], ['How did last week compare with the previous week?', '2026-12-14'], ['October 2026 keywords with more than 100 clicks', '2026-10-01']]) { const intent = ask(question, FINAL, prior); assert.equal(intent.period.range.start, range, question); assert.equal(intent.period.basis, 'question'); }
      const next = ask('And last week?', FINAL, prior);
      assert.deepEqual([next.entity, next.limit, next.sort.metric, next.filters.brand, next.period.range.start], ['keywords', 20, 'impressions', 'non_branded', '2026-12-14']);
      assert.equal(ask('Explain these results', FINAL, prior).sort.metric, 'impressions');
    });
    await test('ambiguous, unsupported and unavailable questions are told apart, with questions that work', () => {
      assert.equal(ask('hello').issue?.kind, 'ambiguous'); assert.equal(ask('write me a poem about cats and dogs please').issue?.kind, 'unsupported'); assert.equal(ask('Show GA4 sessions').issue?.kind, 'source_unavailable');
      for (const question of ['hello', 'write me a poem about cats and dogs please', 'Show GA4 sessions', 'clicks yesterday']) for (const suggestion of ask(question).issue!.suggestions) assert.equal(ask(suggestion).issue, null, suggestion);
      assert.match(ask('keyword position top 10').assumption!, /^Ranked by clicks/); assert.equal(ask('top 10 keywords by clicks').assumption, null);
      for (const question of ['How are we doing?', 'What should we improve?', 'Show search performance', 'Which countries bring traffic?']) assert.equal(ask(question).issue, null, question);
    });
    await test('only interpretation goes to Claude', () => {
      const route = (question: string) => needsClaude(question, ask(question));
      for (const question of ['Get me a top 10 kws data.', 'How many clicks did we get last week?', 'Show clicks by country for last month', 'Which pages lost the most clicks last month?', 'monthly clicks for the last three months']) assert.equal(route(question), false, question);
      for (const question of ['Why did clicks drop last month?', 'Explain the top 10 keywords', 'Summarize search performance last month', 'How did search performance change last month?', 'Which pages should we improve?', 'Full report for November']) assert.equal(route(question), true, question);
    });

    const failing = ['Get me a top 10 kws data.', 'Get me top 10 kws of last week.', 'I need a keyword position for last week give me only top 10 keywords'];
    await test('the three reported questions: ten rows, the right period, no Claude call, even after a long conversation', async () => {
      const long = 'x '.repeat(20_000);
      for (const prompt of failing) {
        reset(); clearGscCacheForTests();
        const result = await answerWithClaude({ owner: 'o', prompt, conversation: Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: long })) }, { client });
        const [table] = result.deck.layout!.primary.map(index => result.deck.slides[index]);
        assert.ok(table.type === 'data_table' && table.rows.length === 10 && result.deck.layout!.primary.length === 1, prompt);
        assert.equal(result.datasets[0].totalRows, 10); assert.deepEqual([calls.create, calls.count], [0, 0], 'no paid or counted request');
        assert.equal(result.telemetry.ai, 'not_needed'); assert.ok(requests.length <= 2);
        const { from, to } = result.deck.range; const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
        if (/last week/.test(prompt)) { assert.equal(new Date(from).getUTCDay(), 1, 'starts on a Monday'); assert.ok(days === 7 || result.deck.notice?.includes('not fully available'), 'a whole week, or the missing days are disclosed'); } else assert.ok(days >= 28 && from.endsWith('-01'));
        assert.match(result.deck.answer!, /“keyword 0” ranks first with 5,000 clicks/);
        const html = renderToStaticMarkup(<AskAiAnswer deck={result.deck} datasets={result.datasets} contextId={result.contextId} onAsk={() => undefined} />);
        assert.ok(html.includes('Explain these results') && html.includes('1.46') && !/token|AI request|budget/i.test(html));
      }
    });
    await test('analysis stays under the input limit: brief history first, no earlier report repeated', async () => {
      reset();
      const history = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `turn ${i} ${'long text '.repeat(500)}` }));
      const first = await answerWithClaude({ owner: 'o', prompt: 'Summarize search performance last month', conversation: history }, { client });
      assert.equal(first.telemetry.ai, 'used'); assert.ok(first.telemetry.countedInputTokens.every(tokens => tokens <= 8000)); assert.equal(calls.bodies[0].messages.length, 5); assert.ok(JSON.stringify(calls.bodies[0].messages.slice(0, 4)).length < 2000);
      // Too large with history: the history is dropped, not the question.
      counted = body => (body as { messages: unknown[] }).messages.length > 1 ? 9000 : 7000; reset();
      const trimmed = await answerWithClaude({ owner: 'o', prompt: 'Summarize search performance last month', conversation: history }, { client });
      assert.equal(trimmed.telemetry.ai, 'used'); assert.equal(calls.bodies[0].messages.length, 1); assert.equal(trimmed.telemetry.shortenedForTokenLimit, 0);
    });
    await test('AI limits and failures keep the calculated answer and never blame the question', async () => {
      const prompt = 'Summarize search performance last month';
      counted = () => 9000; reset();
      const large = await answerWithClaude({ owner: 'o', prompt }, { client });
      assert.deepEqual([large.telemetry.ai, calls.create], ['input_limit', 0]);
      counted = () => 1000; process.env.ANTHROPIC_MAX_COST_PER_INTERACTION_USD = '0.0000001';
      const budget = await answerWithClaude({ owner: 'o', prompt }, { client }); process.env.ANTHROPIC_MAX_COST_PER_INTERACTION_USD = '0.02';
      assert.deepEqual([budget.telemetry.ai, calls.create], ['budget', 0]);
      const good = respond; respond = () => { throw Object.assign(new Error('Overloaded secret detail'), { status: 529 }); };
      const failed = await answerWithClaude({ owner: 'o', prompt }, { client }); respond = good;
      assert.deepEqual([failed.telemetry.ai, calls.create], ['failed', 1], 'not retried');
      for (const result of [large, budget, failed]) { assert.match(result.deck.answer!, /700 clicks/); assert.match(result.deck.notice!, /written insights/i); assert.ok(!/secret|narrow|token|rephrase|budget|credit|switched off/i.test(JSON.stringify([result.deck.notice, result.deck.answer]))); }
    });
    await test('a plan that does not fit the input limit: the data code retrieved is explained instead', async () => {
      counted = body => (/reporting agent/.test(JSON.stringify((body as { system: unknown }).system)) ? 9000 : 3000); reset();
      const result = await answerWithClaude({ owner: 'o', prompt: 'Summarize the wobbling of search performance last month' }, { client });
      assert.deepEqual([result.telemetry.ai, calls.create], ['used', 1]); assert.ok(!/not available for this much data/.test(result.deck.notice ?? '')); assert.match(result.deck.notice!, /wobbling/); counted = () => 1000;
      const intent = ask('Which of these findings matters most and why?'); assert.deepEqual(intent.unresolved.words, []); assert.equal(needsClaude('Which of these findings matters most and why?', intent), true);
    });
    await test('a data source failure is reported as one', async () => {
      clearGscCacheForTests(); setGscTransportForTests(() => Promise.reject(new Error('GSC 500 internal')));
      await assert.rejects(answerWithClaude({ owner: 'o', prompt: 'top 10 kws of last week' }, { client }), error => error instanceof DataSourceError && !/500/.test(error.message));
      const route = fs.readFileSync('app/api/claude/ask/route.ts', 'utf8');
      assert.ok(!/narrow the question/.test(route) && /kind: 'data_source'/.test(route) && /kind: 'internal'/.test(route));
    });
    await test('Excel and CSV files: exact numbers, text never read as a formula', () => {
      const file = Buffer.from(createWorkbook([{ name: 'A/B: long name that goes past the limit', rows: [['Name', 'CTR (%)'], ['=1+1 & <x>', 1.23456789], ['b', null]] }, { name: 'Devices', rows: [['x'], [1]] }]));
      const text = file.toString('utf8');
      assert.equal(file.readUInt32LE(0), 0x04034b50); assert.equal(file.readUInt16LE(file.length - 12), 7);
      assert.ok(text.includes('<v>1.23456789</v>') && text.includes('=1+1 &amp; &lt;x&gt;') && !text.includes('<f>') && text.includes('name="A B  long name that goes past t"'));
      assert.equal(createCsv([['=SUM(A1)', -5]]), '\uFEFF"\'=SUM(A1)","-5"');
    });
    console.log(JSON.stringify({ passed: true, tests: passed, paidRequests: 0 }));
  } finally { setGscTransportForTests(null); process.env = before; fs.rmSync(dir, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exit(1); });
