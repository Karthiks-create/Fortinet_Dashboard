/**
 * Offline functional tests for the remaining GSC tools and conversational
 * follow-ups: keyword rankings, page comparison, device and country breakdowns,
 * monthly history and a follow-up answered from the previous answer's data.
 *
 * No network: GSC is a synthetic transport, Claude is a scripted client, the
 * budget ledger is a temporary file. Input size per request is estimated with a
 * ratio calibrated on the live run (5,084 counted tokens for the November
 * search-performance round) and must stay under the 8,000-token limit.
 */
import './no-local-data';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type Anthropic from '@anthropic-ai/sdk';
import { answerWithClaude, type ClaudeAnswer } from '../lib/anthropic-ask';
import { GSC_AI_TOOLS, clearGscCacheForTests, cutoffDate, monthlyRows, setGscTransportForTests, type GscRawRow } from '../lib/gsc-ai-tools';
import { loadDatasetRows } from '../lib/gsc-rows';
import { comparisonPolicy, requestedMonthRange } from '../lib/reporting-periods';
import { clearContextsForTests, loadContext } from '../lib/ai-context-store';
import { countryLabel, countryName } from '../lib/country-names';
import { getDataset, datasetToCsv } from '../lib/ai-dataset-store';
import { sectionDefaultOpen } from '../components/UnifiedAssistantResponse';
import { AskAiAnswer } from '../components/approved/AskAiAnswer';
import type { ResolvedSlide } from '../lib/report-types';
import { SPEECH_MAX_CHARS, deckSummaryForSpeech, speechText, speak, stopSpeaking } from '../components/VoiceInput';

(globalThis as { React?: typeof React }).React = React;

let passed = 0;
function assert(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(`FAIL: ${message}`); }
async function test(name: string, fn: () => unknown) { await fn(); passed += 1; console.log(`  ok - ${name}`); }

const NOV = { start: '2026-11-01', end: '2026-11-30' };
const TIMELINE = { start: NOV.start, end: NOV.end, grain: 'Monthly' };
const PROMPTS = {
  A: 'Show the top 100 keywords for Fortinet in November 2026, sorted by clicks, including impressions, CTR, average position and ranking distribution.',
  B: "Compare Fortinet's page performance in November 2026 against October 2026. Show the top 20 pages that gained clicks and the top 20 pages that lost clicks.",
  C: "Show Fortinet's November 2026 search performance by device.",
  D: 'Show the top 20 countries by organic search clicks for November 2026.',
  E: "Show Fortinet's monthly clicks, impressions, CTR and average position for the last 12 complete calendar months.",
  F: 'Which month had the highest clicks, and how did November compare with that month?',
};

// ------------------------------------------------------------ synthetic GSC

const COUNTRIES = ['usa', 'ind', 'gbr', 'deu', 'fra', 'can', 'aus', 'bra', 'jpn', 'mex', 'esp', 'ita', 'nld', 'sgp', 'are', 'zaf', 'kor', 'tur', 'pol', 'swe', 'che', 'bel', 'irl', 'isr', 'phl', 'idn', 'mys', 'tha', 'vnm', 'arg', 'col', 'chl', 'per', 'egy', 'sau', 'pak', 'bgd', 'nga', 'ken', 'nzl', 'zzz'];
const day = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`); const weekday = d.getUTCDay(); const month = d.getUTCMonth();
  const clicks = Math.round((weekday === 0 || weekday === 6 ? 17_000 : 40_000) * (1 + 0.04 * Math.sin(month)) * (month === 2 ? 1.12 : 1));
  const impressions = clicks * 64 + (d.getUTCDate() * 911);
  return { clicks, impressions, ctr: clicks / impressions, position: 6.6 + 0.3 * Math.cos(month) + (weekday === 0 ? 0.4 : 0) };
};
const dates = (start: string, end: string) => { const out: string[] = []; for (let d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10)); return out; };
const total = (start: string, end: string) => {
  const rows = dates(start, end).map(day); const clicks = rows.reduce((s, r) => s + r.clicks, 0); const impressions = rows.reduce((s, r) => s + r.impressions, 0);
  return { clicks, impressions, ctr: clicks / impressions, position: rows.reduce((s, r) => s + r.position * r.impressions, 0) / impressions };
};
const PAGE = (i: number) => `https://www.fortinet.com/resources/cyberglossary/network-security-topic-${i}-overview-and-best-practices`;
type Body = { startDate: string; endDate: string; dimensions: string[]; rowLimit?: number; startRow?: number };
const gscLog: Body[] = [];
function installGsc() {
  clearGscCacheForTests(); gscLog.length = 0;
  setGscTransportForTests(async raw => {
    const b = raw as unknown as Body; gscLog.push(b);
    const prior = b.startDate < NOV.start;
    const page = (rows: GscRawRow[]) => rows.slice(b.startRow ?? 0, (b.startRow ?? 0) + (b.rowLimit ?? 25_000));
    if (!b.dimensions.length) return { rows: [{ keys: [], ...total(b.startDate, b.endDate) }] };
    if (b.dimensions[0] === 'date') return { rows: dates(b.startDate, b.endDate).map(date => ({ keys: [date], ...day(date) })) };
    if (b.dimensions[0] === 'query') return { rows: page(Array.from({ length: 3000 }, (_, i) => ({ keys: [`fortinet ${['firewall', 'fortigate', 'vpn', 'sase', 'ztna', 'siem'][i % 6]} topic ${i}`], clicks: Math.max(0, 5000 - i * 2 - (prior ? 7 : 0)), impressions: 60_000 - i * 15, ctr: 0.05, position: 1 + (i % 97) * 1.07 }))) };
    if (b.dimensions[0] === 'page') return { rows: page(Array.from({ length: 1500 }, (_, i) => ({ keys: [PAGE(i)], clicks: prior ? 4000 - i * 2 + ((i * 37) % 300) : 4000 - i * 2 + ((i * 53) % 300), impressions: 90_000 - i * 40, ctr: 0.04, position: 3 + (i % 40) / 3 }))) };
    if (b.dimensions[0] === 'device') return { rows: [['DESKTOP', 0.62], ['MOBILE', 0.36], ['TABLET', 0.02]].map(([key, share]) => ({ keys: [key as string], clicks: Math.round(1_150_000 * (share as number)), impressions: Math.round(77_000_000 * (share as number)), ctr: 0.0149, position: 7 })) };
    if (b.dimensions[0] === 'country') return { rows: COUNTRIES.map((code, i) => ({ keys: [code], clicks: 300_000 - i * 7000, impressions: 20_000_000 - i * 400_000, ctr: 0.01 + ((i * 7) % 11) / 1000, position: 6 + i / 10 })) };
    return { rows: [] };
  });
}

// ------------------------------------------------------------ scripted Claude

type Script = { tool?: { name: string; input: Record<string, unknown> }; tools?: { name: string; input: Record<string, unknown> }[]; answer: string; finalStop?: string };
const calls: { round: number; chars: number; body: Record<string, unknown> }[] = [];
function scriptedClient(script: Script) {
  let round = 0;
  const msg = (content: unknown[], stop: string) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 4000, output_tokens: 400 } }) as unknown as Anthropic.Message;
  return {
    messages: {
      async countTokens(body: unknown) { const chars = JSON.stringify(body).length; calls.push({ round, chars, body: body as Record<string, unknown> }); return { input_tokens: Math.ceil(chars / CHARS_PER_TOKEN) }; },
      async create() { const first = round++ === 0; const tools = script.tools ?? (script.tool ? [script.tool] : []); return first && tools.length ? msg(tools.map((tool, i) => ({ type: 'tool_use', id: `toolu_${i + 1}`, name: tool.name, input: tool.input })), 'tool_use') : msg([{ type: 'text', text: script.answer }], script.finalStop ?? 'end_turn'); },
    },
  };
}
// Calibrated below from the live November request; 3.5 is only the starting value.
let CHARS_PER_TOKEN = 3.5;

async function run(prompt: string, script: Script, extra: { contextId?: string; conversation?: { role: 'user' | 'assistant'; content: string }[]; owner?: string } = {}): Promise<ClaudeAnswer & { requests: Body[]; rounds: typeof calls }> {
  const before = gscLog.length; calls.length = 0;
  const result = await answerWithClaude({ owner: extra.owner ?? 'owner-a', prompt, timeline: TIMELINE, conversation: extra.conversation, contextId: extra.contextId }, { alwaysAskClaude: true, client: scriptedClient(script) as never });
  return { ...result, requests: gscLog.slice(before), rounds: [...calls] };
}
/** The data code retrieved and sent with the question (first user message). */
const sentData = (answer: { rounds: typeof calls }) => {
  const first = String((answer.rounds.at(-1)!.body.messages as { role: string; content: unknown }[]).filter(m => m.role === 'user' && typeof m.content === 'string').at(-1)!.content);
  return JSON.parse(first.split('\n').find(line => line.startsWith('[{"tool"'))!) as { tool: string; summary: Record<string, unknown> }[];
};
const role = (answer: ClaudeAnswer, r: string) => answer.datasets.find(dataset => dataset.role === r)!;
const primary = (answer: ClaudeAnswer) => answer.deck.layout!.primary.map(index => answer.deck.slides[index]);
const detail = (answer: ClaudeAnswer, label: string) => answer.deck.details?.find(item => item.label === label)?.value ?? '';
const slides = (answer: ClaudeAnswer, type: ResolvedSlide['type']) => answer.deck.slides.filter(slide => slide.type === type);
const issues = (answer: ClaudeAnswer) => answer.telemetry.narrativeIssues;
const noIssues = (answer: ClaudeAnswer) => Object.values(issues(answer)).every(list => list.length === 0);
/** Largest request actually sent: the last count in each round (earlier counts may precede shortening). */
const maxTokens = (answer: { rounds: typeof calls }) => Math.max(...answer.rounds.filter((call, i, all) => all[i + 1]?.round !== call.round).map(call => Math.ceil(call.chars / CHARS_PER_TOKEN)));

async function main() {
  const previousEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-functional-'));
  Object.assign(process.env, { AI_PRIMARY_PROVIDER: 'anthropic', AI_CLIENT_DATA_AUTHORIZED: 'true', AI_FALLBACK_ENABLED: 'false', ANTHROPIC_MODEL: 'claude-haiku-5-5', ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_TESTING_CAP_USD: '0.05', ANTHROPIC_MAX_INPUT_TOKENS: '8000', ANTHROPIC_MAX_OUTPUT_TOKENS: '1500', ANTHROPIC_BUDGET_STORAGE: 'local', ANTHROPIC_BUDGET_LEDGER_PATH: path.join(dir, 'ledger.json'), GSC_SITE_URL: 'sc-domain:example.test' });
  delete process.env.ANTHROPIC_API_KEY; delete process.env.VERCEL;
  clearContextsForTests();
  try {
    console.log('0. calibration and periods');
    await test('input-size ratio calibrated on the live November request (5,084 tokens counted)', async () => {
      installGsc();
      const nov = await run("Show Fortinet's overall organic search performance for November 2026, including total clicks, impressions, CTR, average position and weekly performance trends.", { tool: { name: 'gsc_search_performance', input: { comparison: 'none' } }, answer: 'Clicks were {{clicks:total}}.' });
      // Round 2 of the live run counted 5,084 input tokens for this request shape.
      CHARS_PER_TOKEN = nov.rounds[1].chars / 5084;
      assert(CHARS_PER_TOKEN > 2 && CHARS_PER_TOKEN < 5, `plausible ratio ${CHARS_PER_TOKEN.toFixed(2)} chars/token`);
      console.log(`    (${CHARS_PER_TOKEN.toFixed(2)} characters per token)`);
    });
    await test('"last 12 complete calendar months" resolves by code; named months and comparisons as before', () => {
      const r = requestedMonthRange(PROMPTS.E, '2026-12-19')!;
      assert(r.range.start === '2025-12-01' && r.range.end === '2026-11-30' && r.months === 12, `12 months Dec 2025–Nov 2026 (${JSON.stringify(r.range)})`);
      assert(requestedMonthRange('last 3 months', '2026-11-30')!.range.start === '2026-09-01', 'a finalized month end counts as complete');
      assert(requestedMonthRange('past twelve full months', '2026-12-19')!.months === 12 && requestedMonthRange('last 40 months', '2026-12-19')!.months === 16, 'number words; capped at 16 (GSC retention)');
      assert(requestedMonthRange(PROMPTS.A, '2026-12-19') === null && requestedMonthRange(PROMPTS.F, '2026-12-19') === null, 'no relative period in A or F');
      const b = comparisonPolicy(PROMPTS.B, NOV);
      assert(b.requested && (b.kind === 'previous_month' || (b.kind === 'custom' && b.custom?.start === '2026-10-01' && b.custom.end === '2026-10-31')), `B compares with October 2026 (${JSON.stringify(b)})`);
      for (const key of ['A', 'C', 'D', 'E'] as const) assert(!comparisonPolicy(PROMPTS[key], NOV).requested, `${key}: no comparison requested`);
      // Live Test F regression: "November" inside a 12-month report is a sub-period, not November 2025.
      const f = comparisonPolicy(PROMPTS.F, { start: '2025-12-01', end: '2026-11-30' });
      assert(f.kind !== 'custom' && !/2025/.test(f.reason), `F: no November 2025 comparison (${f.reason})`);
      const named = comparisonPolicy('Compare the last 12 months with January 2025', { start: '2025-12-01', end: '2026-11-30' });
      assert(named.kind === 'custom' && named.custom?.start === '2025-01-01', `a month outside the period is still a comparison (${named.reason})`);
    });
    await test('country codes are shown as names, unknown codes stay visible', () => {
      assert(countryName('usa') === 'United States' && countryLabel('gbr') === 'United Kingdom (GBR)' && countryName('zzz') === 'Unknown region' && countryName('xyz') === 'XYZ', 'names');
    });

    console.log('A. keyword rankings');
    await test('top 100 keywords by clicks with ranking distribution', async () => {
      installGsc();
      const a = await run(PROMPTS.A, { tool: { name: 'gsc_keyword_rankings', input: { sort_by: 'clicks', limit: 100 } }, answer: 'Fortinet had {{keywords_observed:total}} observed queries; {{keywords_position_1:total}} ranked at exact position 1 and {{keywords_in_positions:2-3}} sat in positions 1-3. The top query drew {{clicks:q1}} clicks at position {{position:q1}}.' });
      assert(a.rounds.every(round => (round.body.thinking as { type?: string } | undefined)?.type === 'disabled') && a.telemetry.outputCutOff === false, 'thinking disabled on every request (output budget goes to the answer)');
      const call = a.telemetry.toolCalls[0];
      assert(call.prefetched && call.name === 'gsc_keyword_rankings' && call.input.limit === 100 && call.input.comparison === 'none' && call.input.include_distribution === true, 'keyword data prefetched by code: limit 100, distribution, no comparison');
      assert(a.telemetry.toolCalls.slice(1).every(item => item.duplicate), "Claude's identical call is de-duplicated");
      assert(a.requests.length === 1 && a.requests[0].dimensions[0] === 'query' && a.requests[0].startDate === NOV.start && a.requests[0].endDate === NOV.end, 'one GSC query request for November');
      const ds = await loadDatasetRows(getDataset(role(a, 'full').id, 'owner-a')!);
      assert(ds.rows.length === 3000 && ds.coverage.truncated === false, 'complete dataset (optional): all 3,000 query rows');
      const result = getDataset(role(a, 'result').id, 'owner-a')!;
      assert(result.rows.length === 100 && a.datasets[0].role === 'result', 'result dataset: exactly the 100 requested rows, listed first');
      const table = primary(a)[0];
      assert(table?.type === 'data_table' && table.rows.length === 100 && table.columns.find(column => column.highlight)?.key === 'clicks', 'primary table: the 100 rows, sorted metric highlighted');
      const clicks = ds.rows.map(row => Number(row.clicks));
      assert(clicks.every((value, i) => i === 0 || clicks[i - 1] >= value), 'sorted by clicks, descending');
      const top = a.telemetry.toolCalls[0].recordsSentToClaude;
      assert(top === 100, `100 keyword rows sent to Claude (${top})`);
      const chart = slides(a, 'share_chart');
      const dist = chart.find(slide => slide.title === 'Keywords by average position');
      assert(dist?.type === 'share_chart' && dist.chart === 'bar' && dist.rows.reduce((s, r) => s + r.value, 0) === 3000, 'ranking distribution bar chart; buckets sum to all observed queries');
      // Independent recount of the buckets.
      const positions = ds.rows.map(row => Number(row.avg_position));
      assert(dist.rows[0].value === positions.filter(p => p === 1).length && dist.rows[1].value === positions.filter(p => p > 1 && p <= 3).length && dist.rows[2].value === positions.filter(p => p > 3 && p <= 10).length, 'bucket counts match a recount');
      assert(!chart.some(slide => slide.title.startsWith('Top 100')), 'no unreadable 100-bar chart (the table shows them)');
      assert(!chart.some(slide => slide.type === 'share_chart' && slide.chart !== 'bar'), 'no pie/donut for rankings');
      assert(noIssues(a) && a.telemetry.citations === 5 && !a.text.includes('{{'), `citations resolve (${a.telemetry.citations}: ${a.text})`);
      assert(/Keywords, November 2026/.test(detail(a, 'Reference figures')), 'reference figures cover keywords');
      assert(maxTokens(a) < 8000, `input under 8,000 tokens (est. ${maxTokens(a)})`);
      console.log(`    (est. ${maxTokens(a)} input tokens in the largest round)`);
    });

    await test('regression (live Test A, 413): several tool calls over 8,000 tokens are shortened to fit, not failed', async () => {
      installGsc();
      // Claude's repeat keyword calls are de-duplicated now, so a lower limit recreates the overflow.
      const limit = process.env.ANTHROPIC_MAX_INPUT_TOKENS; process.env.ANTHROPIC_MAX_INPUT_TOKENS = '6000';
      const a = await run(PROMPTS.A, { tools: [
        { name: 'gsc_keyword_rankings', input: { sort_by: 'clicks', limit: 100 } },
        { name: 'gsc_keyword_rankings', input: { sort_by: 'impressions', limit: 100 } },
        { name: 'gsc_search_performance', input: {} },
      ], answer: 'Fortinet had {{keywords_observed:total}} observed queries and {{clicks:total}} clicks in total.' });
      const unshortened = a.telemetry.toolCalls.reduce((sum, call) => sum + call.summaryChars, 0) / CHARS_PER_TOKEN;
      assert(unshortened + 3500 > Number(process.env.ANTHROPIC_MAX_INPUT_TOKENS), `scenario exceeds the limit before shortening (est. ${Math.round(unshortened + 3500)})`);
      assert(a.telemetry.shortenedForTokenLimit > 0 && maxTokens(a) <= 6000, `shortened ${a.telemetry.shortenedForTokenLimit}x; final est. ${maxTokens(a)} tokens`);
      process.env.ANTHROPIC_MAX_INPUT_TOKENS = limit;
      const firstUser = String((a.rounds.at(-1)!.body.messages as { role: string; content: unknown }[]).find(m => m.role === 'user' && typeof m.content === 'string')!.content);
      const sent = (JSON.parse(firstUser.split('\n').find(line => line.startsWith('[{"tool"'))!) as { summary: { top_keywords: { rows: unknown[]; showing: string }; input_limit_note?: string } }[])[0].summary;
      assert(/ of 3000$/.test(sent.top_keywords.showing) && Number(sent.top_keywords.showing.split(' ')[0]) < 100 && sent.input_limit_note, `explicit coverage after shortening (${sent.top_keywords.showing})`);
      assert(!a.deck.details?.some(item => item.label === 'Analysis scope') && (await loadDatasetRows(getDataset(role(a, 'full').id, 'owner-a')!)).rows.length === 3000 && getDataset(role(a, 'result').id, 'owner-a')!.rows.length === 100, 'shortening is a diagnostic only; result and full datasets stay complete');
      assert(noIssues(a), JSON.stringify(issues(a)));
    });

    await test('an answer cut off at the output limit says so', async () => {
      installGsc();
      const cut = await run(PROMPTS.C, { tool: { name: 'gsc_breakdown', input: { dimension: 'device' } }, answer: 'Desktop drew {{clicks:device:DESKTOP}} clicks. Recommendations: 1. Protect the', finalStop: 'max_tokens' });
      assert(cut.telemetry.outputCutOff && /written analysis is shortened/.test(cut.deck.notice ?? ''), 'visible cut-off notice');
    });

    console.log('B. page comparison');
    await test('November vs October: top 20 gainers and losers ranked by click change', async () => {
      installGsc();
      const b = await run(PROMPTS.B, { tool: { name: 'gsc_page_performance', input: { comparison: 'previous_month', sort_by: 'click_change', limit: 20 } }, answer: 'The biggest gain was {{clicks:p1}} clicks on the top page, {{clicks_change_pct:p1}} than October.' });
      const outcome = b.telemetry.toolCalls[0];
      assert(outcome.name === 'gsc_page_performance' && outcome.input.sort_by === 'click_change' && b.requests.length === 2, 'one page retrieval sorted by click change; two GSC requests (November and October)');
      const ranges = b.requests.map(r => `${r.startDate}..${r.endDate}`).sort();
      assert(ranges.join() === '2026-10-01..2026-10-31,2026-11-01..2026-11-30', `periods are full October and November (${ranges})`);
      const tables = primary(b) as Extract<ResolvedSlide, { type: 'data_table' }>[];
      assert(tables.length === 2 && tables[0].title === 'Top 20 pages gaining clicks' && tables[1].title === 'Top 20 pages losing clicks' && tables.every(t => t.rows.length === 20), `two primary tables with 20 rows each (${tables.map(t => t.title)})`);
      const [gain, loss] = tables.map(t => ({ rows: t.rows.map(row => ({ change: Number(row.change) })) }));
      assert(gain.rows.every((row, i) => row.change > 0 && (i === 0 || gain.rows[i - 1].change >= row.change)) && loss.rows.every((row, i) => row.change < 0 && (i === 0 || loss.rows[i - 1].change <= row.change)), 'gainers descending, losers ascending, by absolute click change');
      assert(b.deck.subtitle === 'Top 20 pages gaining and losing clicks', `heading matches the question (${b.deck.subtitle})`);
      // Independent recomputation of the top gainer.
      const changes = Array.from({ length: 1500 }, (_, i) => ({ page: new URL(PAGE(i)).pathname, change: ((i * 53) % 300) - ((i * 37) % 300) }));
      const best = changes.reduce((a, c) => (c.change > a.change ? c : a));
      assert(gain.rows[0].change === best.change, `top gain recomputed (${best.change})`);
      assert(b.deck.comparisonLabel?.includes('October 2026') && noIssues(b), `comparison labelled October 2026; citations resolve (${JSON.stringify(issues(b))})`);
      const ds = getDataset(role(b, 'full').id, 'owner-a')!;
      assert(ds.rows.length === 1500 && datasetToCsv(ds).split('\n').length === 1501, 'complete page dataset and CSV');
      assert(maxTokens(b) < 8000, `input under 8,000 tokens (est. ${maxTokens(b)})`);
      console.log(`    (est. ${maxTokens(b)} input tokens in the largest round)`);
    });

    await test('recorded live Test B narrative: absolute changes cite, hedged hypothesis not flagged, wrong "similar scale" flagged', async () => {
      const file = path.join(process.cwd(), 'data', 'anthropic', 'live-test', 'run4', 'B-response.json');
      const raw = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { telemetry: { rawNarrative: string } }).telemetry.rawNarrative
        : 'The biggest decline fell {{clicks_change:p21}} clicks ({{clicks_change_pct:p21}}). The homepage lost {{clicks_change:p24}} clicks.\n- The largest single gain and largest single loss are of similar scale in clicks.\n- Possible explanation (not verified): a vulnerability news spike in October may have driven clicks.';
      installGsc();
      const b = await run(PROMPTS.B, { tool: { name: 'gsc_page_performance', input: { comparison: 'previous_month', sort_by: 'click_change', limit: 20 } }, answer: raw });
      const found = issues(b);
      assert(found.unknownCitations.length === 0, `clicks_change cites resolve (${found.unknownCitations})`);
      assert(!found.unsupportedWording.includes('spike') && found.unsupportedWording.some(word => /similar scale/.test(word)), `hedged "spike" allowed; "similar scale" flagged (${found.unsupportedWording})`);
      assert(/\d[\d,]* (fewer|more) clicks|fell [\d,]+ fewer/.test(b.deck.answer ?? ''), `absolute change renders with a direction word (${b.deck.answer})`);
    });

    console.log('C/D. breakdowns');
    await test('device: one donut (parts of one whole) and a readable table; shares sum to 100%', async () => {
      installGsc();
      const c = await run(PROMPTS.C, { tool: { name: 'gsc_breakdown', input: { dimension: 'device' } }, answer: 'Desktop drew {{clicks:device:DESKTOP}} clicks, {{click_share:device:DESKTOP}} of the total.' });
      assert(c.requests.length === 1 && c.requests[0].dimensions[0] === 'device', 'one GSC device request');
      const charts = slides(c, 'share_chart') as Extract<ResolvedSlide, { type: 'share_chart' }>[];
      assert(charts.map(chart => chart.chart).join() === 'donut', `one donut for parts of one whole; no duplicate pie/bar of the same data (${charts.map(chart => chart.chart)})`);
      const table = primary(c)[0];
      assert(table?.type === 'data_table' && table.rows.map(row => row.value).join() === 'Desktop,Mobile,Tablet', 'primary table with readable device names');
      assert(Math.abs(charts[0].rows.reduce((s, r) => s + (r.share ?? 0), 0) - 100) < 1e-9, 'click shares sum to 100%');
      assert(noIssues(c), JSON.stringify(issues(c)));
    });
    await test('country: top 20 by clicks as a bar chart with names; no pie for 41 categories', async () => {
      installGsc();
      const d = await run(PROMPTS.D, { tool: { name: 'gsc_breakdown', input: { dimension: 'country', limit: 20 } }, answer: 'The United States led with {{clicks:country:usa}} clicks ({{click_share:country:usa}}).' });
      const charts = slides(d, 'share_chart') as Extract<ResolvedSlide, { type: 'share_chart' }>[];
      assert(charts.length === 1 && charts[0].chart === 'bar' && charts[0].rows.length === 20 && charts[0].rows[0].label === 'United States (USA)', 'one bar chart, 20 named countries');
      const table = primary(d)[0];
      assert(table?.type === 'data_table' && table.rows.length === 20 && table.title === 'Top 20 countries by clicks' && JSON.stringify(table.rows.map(row => row.value)) === JSON.stringify(charts[0].rows.map(row => row.label)), 'table and chart show the same 20 countries');
      assert(/20 of 41 countries/.test(table.note ?? ''), `coverage: 20 of 41 (${table.note})`);
      const ds = getDataset(role(d, 'full').id, 'owner-a')!;
      assert(ds.rows.length === 41 && ds.rows.some(row => row.value === 'Unknown region (ZZZ)') && datasetToCsv(ds).split('\r\n').some(line => line.includes('United States (USA)') && /(^|,)"?usa"?(,|$)/.test(line)), 'all 41 rows in the table; GSC codes kept in the CSV');
      const sent = sentData(d)[0].summary as { rankings_within_list: Record<string, string[]>; breakdown: { rows: (string | number)[][] } };
      const listed = sent.breakdown.rows.map(row => ({ cite: String(row[0]), ctr: Number(row[4]), position: Number(row[5]) }));
      const expectCtr = [...listed].sort((x, y) => y.ctr - x.ctr).slice(0, 5).map(row => row.cite);
      assert(JSON.stringify(sent.rankings_within_list.ctr_highest_first) === JSON.stringify(expectCtr), `CTR ranking computed by code (${sent.rankings_within_list.ctr_highest_first})`);
      assert(sent.rankings_within_list.position_best_first[0] === [...listed].sort((x, y) => x.position - y.position)[0].cite, 'best position first');
      assert(d.telemetry.toolCalls[0].recordsSentToClaude === 20 && noIssues(d), `20 rows to Claude; citations resolve (${JSON.stringify(issues(d))})`);
    });

    await test('recorded live Test D rerun: typed ordinal "18th" flagged; cited rank renders', async () => {
      installGsc();
      const d = await run(PROMPTS.D, { tool: { name: 'gsc_breakdown', input: { dimension: 'country', limit: 20 } }, answer: 'Peru ranks only 18th by clicks. Peru is {{clicks_rank:country:per}} by clicks.' });
      assert(issues(d).uncitedNumbers.includes('18th') && !d.deck.answer?.includes('18th'), `typed ordinal flagged and omitted (${d.deck.answer})`);
      const expected = COUNTRIES.indexOf('per') + 1;
      assert(expected === 33 && d.deck.answer?.includes('Peru is 33rd by clicks'), `cited rank renders with the right ordinal suffix (${d.deck.answer})`);
    });

    await test('recorded live Test A rerun: product names and the question\'s own "100" not flagged; typed CTRs and a mislabelled rank flagged', async () => {
      installGsc();
      const a = await run(PROMPTS.A, { tool: { name: 'gsc_keyword_rankings', input: { sort_by: 'clicks', limit: 100 } }, answer: 'Here are the top 100 Fortinet keywords. "fortigate 120g datasheet" shows CTRs above 75%. "proxy" is {{clicks_rank:q8}} by impressions. The top query is {{clicks_rank:q1}} by clicks.' });
      const found = issues(a);
      assert(!found.uncitedNumbers.includes('100') && !found.uncitedNumbers.includes('120') && found.uncitedNumbers.includes('75%'), `typed figures (${found.uncitedNumbers})`);
      assert(found.metricMismatches.length === 1 && /clicks_rank:q8/.test(found.metricMismatches[0]), `rank attributed to the wrong metric is flagged (${found.metricMismatches})`);
    });

    console.log('Voice output (no browser, no microphone)');
    await test('spoken text drops markdown and audit notes, says units, avoids spelled-out caps, stops at a sentence', async () => {
      const text = speechText('**Desktop** drove 921K clicks (▲ 2.1 pp). DESKTOP led · MOBILE followed. [unverified figure] *(Unsupported wording: "sharply")* GSC data.');
      assert(!/[*_`#]|unverified|Unsupported/.test(text), `markup removed (${text})`);
      assert(/921 thousand/.test(text) && /up 2\.1 percentage points/.test(text), `units spoken (${text})`);
      assert(/Desktop led , Mobile followed/.test(text) && /GSC data/.test(text), `caps words softened, acronyms kept (${text})`);
      const long = speechText('A sentence about clicks. '.repeat(120));
      assert(long.length <= SPEECH_MAX_CHARS + 40 && /The full answer is on screen\.$/.test(long), `long answers cut at a sentence (${long.length})`);
      const summary = deckSummaryForSpeech({ title: 'Device performance.', slides: [{ type: 'insights', insights: [{ label: 'SUMMARY', body: 'Desktop led.' }] }] } as never);
      assert(summary === 'Device performance. Summary. Desktop led.', `no doubled period (${summary})`);
    });
    await test('speak and stop: cancels earlier speech, stop cancels playback, no engine is a no-op', async () => {
      const calls: string[] = [];
      const g = globalThis as Record<string, unknown>;
      const before = { window: g.window, utterance: g.SpeechSynthesisUtterance, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
      g.window = { speechSynthesis: { cancel: () => calls.push('cancel'), speak: (u: { text: string }) => calls.push(`speak:${u.text}`) } };
      g.SpeechSynthesisUtterance = class { constructor(public text: string) {} };
      try {
        speak('Hello.');
        stopSpeaking();
        assert(calls.join('|') === 'cancel|speak:Hello.|cancel', `engine calls (${calls.join('|')})`);
        g.window = {};
        speak('Ignored.');
        stopSpeaking();
      } finally {
        g.window = before.window; g.SpeechSynthesisUtterance = before.utterance;
      }
    });

    console.log('E/F. monthly history and follow-up');
    let contextId = ''; let answerE = '';
    await test('last 12 complete months: monthly totals, chart and table; weekly rows not sent', async () => {
      installGsc();
      const expected = requestedMonthRange(PROMPTS.E, cutoffDate())!.range;
      const e = await run(PROMPTS.E, { tool: { name: 'gsc_search_performance', input: {} }, answer: 'Across the 12 months Fortinet had {{clicks:total}} clicks. Clicks {{clicks_pattern:full-months}}; the highest month had {{clicks_max:full-months}} and the lowest {{clicks_min:full-months}}.' });
      assert(/12 complete calendar months/.test(e.telemetry.context.period) && e.deck.answerKind === 'history', `period resolved by code; history layout (${e.telemetry.context.period})`);
      assert(e.requests.length === 2 && e.requests.every(r => r.startDate === expected.start && r.endDate === expected.end), `two GSC requests for ${expected.start}..${expected.end}`);
      const months = slides(e, 'trend_chart').find(slide => slide.title === 'Monthly trend');
      assert(months?.type === 'trend_chart' && months.chart === 'line' && months.series.length === 12 && months.series.every(point => point.partial === 0), '12 full months in a line chart');
      assert(slides(e, 'trend_chart').length === 1, 'one trend chart (no duplicate daily chart)');
      const history = primary(e)[0];
      assert(history?.type === 'data_table' && history.title === 'Monthly performance' && history.rows.length === 12, 'primary table: 12 months');
      const monthly = getDataset(e.datasets.find(item => item.kind === 'monthly_trend')!.id, 'owner-a')!;
      assert(e.datasets[0].title === 'Monthly performance' && e.datasets[0].role === 'result' && monthly.rows.length === 12, 'the table shown comes first, 12 rows');
      const nov = monthly.rows.find(row => row.month === '2026-11')!;
      assert(nov.clicks === total('2026-11-01', '2026-11-30').clicks, 'November monthly clicks equal the sum of its days');
      const summary = (e.rounds[1].body.messages as { content: unknown }[]).map(m => JSON.stringify(m.content)).join('');
      assert(summary.includes('monthly_trend') && !summary.includes('"week:20'), 'Claude gets monthly rows, not 50+ weekly rows');
      assert(noIssues(e), JSON.stringify(issues(e)));
      assert(maxTokens(e) < 8000, `input under 8,000 tokens (est. ${maxTokens(e)})`);
      console.log(`    (est. ${maxTokens(e)} input tokens in the largest round)`);
      contextId = e.contextId; answerE = e.text;
    });
    await test('follow-up answered from the previous data: no tool call, no GSC request, cites still valid', async () => {
      const before = gscLog.length;
      const f = await run(PROMPTS.F, { answer: 'The highest-clicks month was {{clicks_max:full-months}}. November had {{clicks_change_pct:month:2026-11:vs-peak-clicks}} clicks than that month ({{clicks:month:2026-11}}).' }, { contextId, conversation: [{ role: 'user', content: PROMPTS.E }, { role: 'assistant', content: answerE }] });
      assert(gscLog.length === before && f.telemetry.gscRequests === 0 && f.telemetry.toolCalls.length === 0, `no tool call and no GSC request (${JSON.stringify(f.telemetry.toolCalls.map(c => [c.name, c.input]))} ${JSON.stringify(f.telemetry.intent)})`);
      assert(f.telemetry.context.answeredFromContext && f.telemetry.context.reusedFrom === contextId && f.telemetry.paidCalls === 1, 'one paid round, answered from context');
      const firstUser = JSON.stringify((f.rounds[0].body.messages as { role: string; content: unknown }[]).at(-1)!.content);
      assert(firstUser.includes('Data retrieved earlier in this conversation') && firstUser.includes('monthly_trend'), 'previous summaries sent once');
      assert(noIssues(f) && /lower|higher/.test(f.deck.answer ?? '') && !f.text.includes('{{'), `cites render (${JSON.stringify(issues(f))}): ${f.deck.answer}`);
      assert(!f.deck.details?.some(item => item.label === 'Data reuse') && slides(f, 'trend_chart').some(slide => slide.title === 'Monthly trend'), 'deck reuses the monthly data; the reuse is a diagnostic only');
      assert(loadContext(contextId, 'owner-b') === null && loadContext('not-an-id', 'owner-a') === null, 'context is owner-bound');
      assert(maxTokens(f) < 8000, `input under 8,000 tokens (est. ${maxTokens(f)})`);
      console.log(`    (est. ${maxTokens(f)} input tokens)`);
      // A different owner cannot reuse the context: the follow-up falls back to normal retrieval.
      installGsc();
      const other = await run(PROMPTS.F, { tool: { name: 'gsc_search_performance', input: {} }, answer: 'Clicks were {{clicks:total}}.' }, { contextId, owner: 'owner-b' });
      assert(other.telemetry.context.reusedFrom === null && other.telemetry.gscRequests > 0, 'other owner: no reuse');
    });

    await test('follow-up after a large answer: earlier context is shortened to fit, stored context unchanged', async () => {
      installGsc();
      const a = await run(PROMPTS.A, { tool: { name: 'gsc_keyword_rankings', input: { sort_by: 'clicks', limit: 100 } }, answer: 'Fortinet had {{keywords_observed:total}} observed queries.' });
      const previous = process.env.ANTHROPIC_MAX_INPUT_TOKENS;
      process.env.ANTHROPIC_MAX_INPUT_TOKENS = '4500'; // forces the earlier 100-row list to be shortened
      try {
        const f = await run('Which of those keywords had the best average position?', { answer: 'The best-positioned listed query was {{position:q1}}.' }, { contextId: a.contextId, conversation: [{ role: 'user', content: PROMPTS.A }, { role: 'assistant', content: a.text }] });
        // A re-ranking of the same keywords: recomputed by code from cached GSC data (no new request), earlier context shortened to fit.
        assert(f.telemetry.shortenedForTokenLimit > 0 && f.telemetry.gscRequests === 0 && maxTokens(f) <= 4500, `shortened ${f.telemetry.shortenedForTokenLimit}x to fit (est. ${maxTokens(f)}; ${f.telemetry.gscRequests} GSC requests)`);
        const ranked = primary(f)[0];
        assert(ranked?.type === 'data_table' && ranked.rows.every((row, i) => i === 0 || Number(ranked.rows[i - 1].avg_position) <= Number(row.avg_position)), 'follow-up table sorted by best average position');
        const stored = loadContext(a.contextId, 'owner-a')!.summaries[0].summary as { top_keywords: { rows: unknown[] } };
        assert(stored.top_keywords.rows.length === 100, 'stored context keeps all 100 rows');
      } finally { process.env.ANTHROPIC_MAX_INPUT_TOKENS = previous; }
    });

    console.log('layout');
    await test('section defaults: KPI cards, line charts and tables open; area, bar, pie, donut collapsed; insights open only in Ask AI', () => {
      const base = { section: 'traffic' as const, sectionLabel: 'Traffic', sectionIndex: '03' };
      const s = (slide: Record<string, unknown>) => ({ ...base, title: 't', ...slide }) as unknown as ResolvedSlide;
      const cases: [ResolvedSlide, boolean, boolean][] = [
        [s({ type: 'kpi_tiles' }), true, true], [s({ type: 'trend_chart', chart: 'line' }), true, true], [s({ type: 'page_table' }), true, true],
        [s({ type: 'trend_chart', chart: 'area' }), false, false], [s({ type: 'trend_chart', chart: 'bar' }), false, false], [s({ type: 'compare_bars' }), false, false],
        [s({ type: 'share_chart', chart: 'pie' }), false, false], [s({ type: 'share_chart', chart: 'donut' }), false, false], [s({ type: 'share_chart', chart: 'bar' }), false, false],
        [s({ type: 'insights' }), false, true],
      ];
      for (const [slide, standard, askAi] of cases) assert(sectionDefaultOpen(slide, 'standard') === standard && sectionDefaultOpen(slide, 'ask-ai') === askAi, `${slide.type}/${(slide as { chart?: string }).chart ?? ''}`);
      const dash = fs.readFileSync(path.join(process.cwd(), 'components', 'approved', 'ApprovedDashboard.tsx'), 'utf8');
      const open = [...dash.matchAll(/<CollapsibleSection title=\{([^\n]*?SECTION\.\w+)[^\n]*?\}( meta=\{compared\})?( defaultOpen)?>/g)].map(m => `${m[1].match(/SECTION\.(\w+)/)![1]}=${Boolean(m[3])}`);
      assert(open.join() === 'metrics=true,overview=true,details=true,insights=false', `dashboard sections: ${open}`);
    });
    await test('breakdown charts render in the response; tool limits allow 100 rows', async () => {
      installGsc();
      const c = await run(PROMPTS.C, { tool: { name: 'gsc_breakdown', input: { dimension: 'device' } }, answer: 'Desktop drew {{clicks:device:DESKTOP}} clicks.' });
      const html = renderToStaticMarkup(<AskAiAnswer deck={c.deck} datasets={c.datasets} contextId={c.contextId} />);
      assert(slides(c, 'share_chart').some(slide => slide.title === 'Click share by device') && html.includes('Performance Overview') && html.includes('Desktop'), 'chart in the collapsed Performance Overview section; table visible');
      const schema = GSC_AI_TOOLS.find(tool => tool.name === 'gsc_keyword_rankings')!.input_schema.properties as Record<string, { maximum?: number }>;
      assert(schema.limit.maximum === 100, 'limit up to 100');
      assert(monthlyRows([{ date: '2026-11-03', clicks: 1, impressions: 2, ctr: 0.5, position: 1 }], NOV)[0].complete === false, 'a month with missing days is partial');
    });
    console.log(JSON.stringify({ passed: true, tests: passed, networkRequests: 0, providerCalls: 0 }));
  } finally {
    setGscTransportForTests(null);
    process.env = previousEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
