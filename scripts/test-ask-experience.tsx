/**
 * Offline regression tests for the Ask AI experience: question interpretation,
 * deterministic filter → sort → top-N retrieval, configurable brand rules,
 * table/chart/narrative/export consistency, source routing, unavailable sources,
 * follow-ups, question-specific layouts, business terminology and ownership.
 *
 * No network and no paid requests: GSC is a recorded fixture or a synthetic
 * transport, Claude is a scripted client, Semrush uses stored snapshots only
 * (any fetch fails the test), the budget ledger is a temporary file.
 *
 * The recorded 65,687-row keyword fixture (data/anthropic/live-test/run5, gitignored)
 * is replayed when present; otherwise that test is skipped with a note.
 */
import './semrush-fixture';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type Anthropic from '@anthropic-ai/sdk';
import { answerWithClaude, presentNarrative, type ClaudeAnswer } from '../lib/anthropic-ask';
import { EvidenceRegistry, familyOf, issueCount, renderNarrative, type Evidence, type EvidenceUnit } from '../lib/ai-evidence';
import { clearGscCacheForTests, cutoffDate, setGscTransportForTests, sortRows, type GscRawRow, retainedSince } from '../lib/gsc-ai-tools';
import { loadDatasetRows } from '../lib/gsc-rows';
import { brandMatcherFor, loadClientConfig } from '../lib/client-config';
import { interpretQuestion, previousCompleteMonth } from '../lib/query-intent';
import { clearContextsForTests, loadContext } from '../lib/ai-context-store';
import { datasetToCsv, getDataset } from '../lib/ai-dataset-store';
import { AskAiAnswer } from '../components/approved/AskAiAnswer';
import type { ResolvedSlide } from '../lib/report-types';

(globalThis as { React?: typeof React }).React = React;

let passed = 0; let skipped = 0;
function assert(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(`FAIL: ${message}`); }
async function test(name: string, fn: () => unknown) { await fn(); passed += 1; console.log(`  ok - ${name}`); }

const FIXTURE = path.join(process.cwd(), 'data', 'anthropic', 'live-test', 'run5', 'gsc-query-2026-09-01-2026-11-30.json.gz');
const USER_QUESTION = 'Top 10 non-branded keywords from the last three months with more impressions';

// ------------------------------------------------------------ GSC transports

type Body = { startDate: string; endDate: string; dimensions: string[]; rowLimit?: number; startRow?: number; dimensionFilterGroups?: { filters: { dimension: string; operator: string; expression: string }[] }[] };
const gscLog: Body[] = [];
const page = (rows: GscRawRow[], b: Body) => rows.slice(b.startRow ?? 0, (b.startRow ?? 0) + (b.rowLimit ?? 25_000));
const KEYWORDS: GscRawRow[] = [
  ...Array.from({ length: 2000 }, (_, i) => ({ keys: [`fortinet ${['firewall', 'fortigate', 'vpn', 'support'][i % 4]} ${i}`], clicks: 9000 - i, impressions: 900_000 - i * 50, ctr: 0.01, position: 1 + (i % 9) })),
  ...Array.from({ length: 3000 }, (_, i) => ({ keys: [`${['what is a firewall', 'vpn download', 'zero trust', 'ssl vpn', 'proxy server'][i % 5]} ${i}`], clicks: 4000 - i, impressions: 400_000 - i * 40 + (i === 2999 ? 2_000_000 : 0), ctr: (4000 - i) / (400_000 - i * 40), position: 2 + (i % 30) })),
  { keys: ['fortnite vpn'], clicks: 50, impressions: 1_500_000, ctr: 0.0001, position: 8 },
  { keys: ['fotinet login'], clicks: 300, impressions: 1_400_000, ctr: 0.0002, position: 1 },
  { keys: ['fortibleed exploit'], clicks: 200, impressions: 1_300_000, ctr: 0.0002, position: 3 },
];
const day = (date: string) => ({ keys: [date], clicks: 30_000, impressions: 2_000_000, ctr: 0.015, position: 7 });
const dates = (start: string, end: string) => { const out: string[] = []; for (let d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10)); return out; };
function installSynthetic() {
  clearGscCacheForTests(); gscLog.length = 0;
  setGscTransportForTests(async raw => {
    const b = raw as unknown as Body; gscLog.push(b);
    if (!b.dimensions.length) { const n = dates(b.startDate, b.endDate).length; return { rows: [{ keys: [], clicks: 30_000 * n, impressions: 2_000_000 * n, ctr: 0.015, position: 7 }] }; }
    if (b.dimensions[0] === 'date') return { rows: dates(b.startDate, b.endDate).map(day) };
    if (b.dimensions[0] === 'query') return { rows: page(KEYWORDS, b) };
    if (b.dimensions[0] === 'page') return { rows: page(Array.from({ length: 300 }, (_, i) => ({ keys: [`https://www.fortinet.com/products/item-${i}`], clicks: (b.startDate >= '2026-11-01' ? 3000 - i * 7 : 3000 - i * 3), impressions: 90_000, ctr: 0.03, position: 4 })), b) };
    if (b.dimensions[0] === 'device') return { rows: [['DESKTOP', 600], ['MOBILE', 350], ['TABLET', 50]].map(([key, clicks]) => ({ keys: [key as string], clicks: clicks as number, impressions: (clicks as number) * 60, ctr: 1 / 60, position: 7 })) };
    if (b.dimensions[0] === 'country') return { rows: ['usa', 'ind', 'gbr', 'deu', 'jpn', 'fra', 'can'].map((code, i) => ({ keys: [code], clicks: 700 - i * 50, impressions: 70_000, ctr: 0.01, position: 6 })) };
    return { rows: [] };
  });
}
let fixtureRows: GscRawRow[] | null = null;
function installFixture() {
  clearGscCacheForTests(); gscLog.length = 0;
  setGscTransportForTests(async raw => {
    const b = raw as unknown as Body; gscLog.push(b);
    if (b.dimensions[0] === 'query' && !b.dimensionFilterGroups?.length) return { rows: page(fixtureRows!, b) };
    return { rows: [] };
  });
}

// ------------------------------------------------------------ scripted Claude

const created: { body: Anthropic.MessageCreateParamsNonStreaming }[] = [];
function claude(answer: string, tools: { name: string; input: Record<string, unknown> }[] = []) {
  let round = 0;
  const msg = (content: unknown[], stop: string) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 300 } }) as unknown as Anthropic.Message;
  return {
    messages: {
      async countTokens(body: unknown) { return { input_tokens: Math.ceil(JSON.stringify(body).length / 3.4) }; },
      async create(body: Anthropic.MessageCreateParamsNonStreaming) { created.push({ body }); return round++ === 0 && tools.length ? msg(tools.map((tool, i) => ({ type: 'tool_use', id: `toolu_${i}`, name: tool.name, input: tool.input })), 'tool_use') : msg([{ type: 'text', text: answer }], 'end_turn'); },
    },
  };
}
async function ask(prompt: string, answer = 'Here are the results.', options: { tools?: { name: string; input: Record<string, unknown> }[]; contextId?: string; owner?: string } = {}): Promise<ClaudeAnswer> {
  created.length = 0;
  return answerWithClaude({ owner: options.owner ?? 'owner-a', prompt, contextId: options.contextId }, { alwaysAskClaude: true, client: claude(answer, options.tools) as never });
}
const primary = (answer: ClaudeAnswer) => answer.deck.layout!.primary.map(index => answer.deck.slides[index]);
const table = (answer: ClaudeAnswer, index = 0) => primary(answer)[index] as Extract<ResolvedSlide, { type: 'data_table' }>;
const result = (answer: ClaudeAnswer) => getDataset(answer.deck.datasets!.result[0], 'owner-a')!;
const charts = (answer: ClaudeAnswer) => answer.deck.layout!.sections.filter(section => section.key === 'charts').flatMap(section => section.slides).map(index => answer.deck.slides[index]);

async function main() {
  const previousEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-experience-'));
  Object.assign(process.env, { AI_PRIMARY_PROVIDER: 'anthropic', AI_CLIENT_DATA_AUTHORIZED: 'true', AI_FALLBACK_ENABLED: 'false', ANTHROPIC_MODEL: 'claude-haiku-5-5', ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_TESTING_CAP_USD: '0.05', ANTHROPIC_MAX_INPUT_TOKENS: '8000', ANTHROPIC_MAX_OUTPUT_TOKENS: '1500', ANTHROPIC_BUDGET_STORAGE: 'local', ANTHROPIC_BUDGET_LEDGER_PATH: path.join(dir, 'ledger.json'), GSC_SITE_URL: 'sc-domain:example.test' });
  delete process.env.ANTHROPIC_API_KEY; delete process.env.VERCEL;
  // Any network request (live Semrush, live Claude) fails the test.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => { throw new Error(`FAIL: unexpected network request to ${String(input)}`); }) as typeof fetch;
  clearContextsForTests();
  const finalized = cutoffDate();
  try {
    console.log('1. the recorded 65,687-row question');
    if (fs.existsSync(FIXTURE)) {
      fixtureRows = (JSON.parse(gunzipSync(fs.readFileSync(FIXTURE)).toString()) as { rows: GscRawRow[] }).rows;
      await test(`"${USER_QUESTION}": exactly 10 non-branded keywords by impressions, from all ${fixtureRows.length.toLocaleString('en-US')} rows`, async () => {
        installFixture();
        const a = await ask(USER_QUESTION, '“proxy” leads with {{impressions:q1}} impressions.\n\nKey findings:\n- Generic security terms lead visibility.');
        const intent = a.telemetry.intent!;
        assert(intent.answerKind === 'ranking' && intent.limit === 10 && intent.sort === 'impressions desc' && intent.filters.join() === 'Non-branded keywords only', `interpreted (${JSON.stringify(intent)})`);
        // Independent recomputation: classify every row, drop branded, sort by impressions, take 10.
        const matcher = brandMatcherFor('fortinet');
        const expected = fixtureRows!.filter(row => !matcher.classify(row.keys![0]).branded).sort((x, y) => (y.impressions ?? 0) - (x.impressions ?? 0) || (y.clicks ?? 0) - (x.clicks ?? 0)).slice(0, 10).map(row => row.keys![0]);
        const t = table(a);
        assert(t.type === 'data_table' && t.rows.length === 10 && t.totalRows === 10, `exactly 10 rows shown (${t.rows.length})`);
        assert(JSON.stringify(t.rows.map(row => row.query)) === JSON.stringify(expected), `same 10 keywords as an independent recount (${t.rows.map(row => row.query)})`);
        assert(t.rows.every((row, i) => i === 0 || Number(t.rows[i - 1].impressions) >= Number(row.impressions)) && t.columns.find(column => column.highlight)?.key === 'impressions', 'sorted by impressions, impressions highlighted');
        assert(t.rows.every(row => !matcher.classify(String(row.query)).branded), 'no branded keyword in the result');
        const chart = charts(a).find(slide => slide.type === 'share_chart') as Extract<ResolvedSlide, { type: 'share_chart' }>;
        assert(chart && chart.title === t.title && chart.rows.length === 10 && JSON.stringify(chart.rows.map(row => row.label)) === JSON.stringify(expected) && chart.rows.every((row, i) => row.value === t.rows[i].impressions), 'chart: same 10 records, same order, impressions values');
        assert(t.title === 'Top 10 non-branded keywords by impressions' && a.deck.subtitle === t.title, `titles match the question (${t.title})`);
        assert(!a.deck.slides.some(slide => /distribution|average position/i.test(slide.title)), 'no unrelated ranking distribution');
        assert(!a.deck.slides.some(slide => /by clicks/i.test(slide.title)), 'no "by clicks" chart or table');
        assert(a.deck.answer?.includes('17,267,198 impressions') && a.deck.answer.includes('proxy'), `narrative cites the same leader (${a.deck.answer})`);
        const csv = datasetToCsv(result(a)).trim().split(/\r?\n/);
        assert(csv.length === 11 && csv.slice(1).every((line, i) => line.includes(expected[i].includes(',') ? `"${expected[i]}"` : expected[i])), 'default CSV: header plus the same 10 rows');
        const full = await loadDatasetRows(getDataset(a.deck.datasets!.full[0], 'owner-a')!);
        assert(full.rows.length === fixtureRows!.length && full.columns.some(column => column.key === 'brand'), 'complete dataset kept (optional) with a brand classification column');
        assert(a.telemetry.toolCalls[0].recordsSentToClaude === 10 && a.telemetry.toolCalls[0].recordsRetrieved === fixtureRows!.length, 'Claude receives 10 records, not thousands');
        assert(created.length === 1, 'one paid round (data prefetched by code)');
        const html = renderToStaticMarkup(<AskAiAnswer deck={a.deck} datasets={a.datasets} contextId={a.contextId} />);
        assert((html.match(/<tr /g) ?? []).length === 11 && /All retrieved keywords/.test(html), 'screen: 10 table rows; the full dataset only as an optional labelled section');
        // Screen-reader labels are absolutely positioned: the scroller must contain them, or narrow screens scroll sideways.
        assert(/class="relative [^"]*overflow-x-auto[^"]*" data-table-scroll/.test(html), 'table scroll container is a positioning context (no page-level sideways scroll on mobile)');
      });
      await test('"Which 5 keywords have high impressions but low CTR?" on the recorded data: exactly 5, recounted independently', async () => {
        installFixture();
        const a = await ask('Which 5 keywords have high impressions but low CTR in the last three months?');
        const rows = fixtureRows!; const average = rows.reduce((s, r) => s + r.clicks!, 0) / rows.reduce((s, r) => s + r.impressions!, 0);
        const minimum = rows.map(r => r.impressions!).sort((x, y) => y - x)[Math.ceil(rows.length * 0.01) - 1];
        const expected = rows.filter(r => r.impressions! >= minimum && r.ctr! < average).sort((x, y) => y.impressions! - x.impressions!).slice(0, 5).map(r => r.keys![0]);
        assert(table(a).rows.length === 5 && JSON.stringify(table(a).rows.map(r => r.query)) === JSON.stringify(expected) && result(a).rows.length === 5, `same 5 keywords (${table(a).rows.map(r => r.query)} / ${expected})`);
        assert(table(a).title === 'Top 5 keywords with high impressions and low CTR' && table(a).note!.includes(minimum.toLocaleString('en-US')), `criteria stated with the thresholds (${table(a).note})`);
      });
    } else { skipped += 1; console.log('  skip - recorded 65,687-row fixture absent (run scripts/record-gsc-fixture.ts to create it)'); }

    console.log('2. top-N, sorting and filtering before ranking');
    await test('top N returns exactly N for N = 5, 20 and 100', async () => {
      for (const n of [5, 20, 100]) {
        installSynthetic();
        const a = await ask(`Show the top ${n} keywords by clicks last month`);
        assert(table(a).rows.length === n && result(a).rows.length === n && a.telemetry.toolCalls[0].input.limit === n, `top ${n}`);
      }
    });
    await test('sorts by the requested metric and direction (CTR, best position)', async () => {
      installSynthetic();
      const ctr = await ask('Top 10 keywords by CTR last month');
      const values = table(ctr).rows.map(row => Number(row.ctr_pct));
      assert(values.every((v, i) => i === 0 || values[i - 1] >= v) && table(ctr).columns.find(c => c.highlight)?.key === 'ctr_pct', 'CTR descending');
      installSynthetic();
      const best = await ask('Which keywords have the best average position last month?');
      const positions = table(best).rows.map(row => Number(row.avg_position));
      assert(positions.every((v, i) => i === 0 || positions[i - 1] <= v) && positions[0] === 1, 'average position ascending (best first)');
      const sorted = sortRows([{ q: 'a', clicks: 1, impressions: null }, { q: 'b', clicks: 5, impressions: 3 }, { q: 'c', clicks: 2, impressions: 3 }], 'impressions');
      assert(sorted.map(row => row.q).join() === 'b,c,a', 'missing values last; ties broken by clicks');
    });
    await test('filters are applied to the complete dataset before ranking', async () => {
      installSynthetic();
      const a = await ask('Top 5 non-branded keywords containing "proxy" by impressions last month');
      const rows = table(a).rows;
      // Row 2999 has the largest boost and sits near the end of the retrieved list; it must still win.
      assert(rows.length === 5 && rows[0].query === 'proxy server 2999' && rows.every(row => String(row.query).includes('proxy')), `top-ranked match found at the end of the data (${rows.map(r => r.query)})`);
      installSynthetic();
      const m = await ask('Top 10 keywords on mobile in Japan with at least 1000 impressions in positions 4-10 last month');
      const body = gscLog.find(b => b.dimensions[0] === 'query')!;
      const filters = body.dimensionFilterGroups?.[0]?.filters ?? [];
      assert(filters.some(f => f.dimension === 'device' && f.expression === 'MOBILE') && filters.some(f => f.dimension === 'country' && f.expression === 'jpn'), `device and country filtered by Search Console (${JSON.stringify(filters)})`);
      assert(table(m).rows.every(row => Number(row.impressions) >= 1000 && Number(row.avg_position) >= 3.5 && Number(row.avg_position) < 10.5), 'position range and threshold applied');
      assert((m.deck.context?.filters ?? []).some(text => /Mobile/.test(text)) && m.deck.context!.filters.some(text => /Japan/.test(text)), 'filters shown in the context line');
    });

    console.log('3. brand rules (configured, not model-decided)');
    await test('configured terms, misspellings and inferred patterns are distinguished; exclusions respected', async () => {
      const matcher = brandMatcherFor('fortinet');
      const c = (query: string) => matcher.classify(query);
      assert(c('fortigate 60f').basis === 'configured' && c('fotinet login').basis === 'configured' && c('fortibleed exploit').basis === 'inferred' && c('fortnite vpn').branded === false && c('proxy server').basis === 'none', 'classification');
      installSynthetic();
      const a = await ask('Top 10 non-branded keywords by impressions last month');
      const queries = table(a).rows.map(row => String(row.query));
      assert(queries.includes('fortnite vpn') && !queries.includes('fotinet login') && !queries.includes('fortibleed exploit'), `fortnite kept; misspelling and inferred excluded (${queries.slice(0, 4)})`);
      const brand = a.deck.details?.find(item => item.label === 'Brand classification')?.value ?? '';
      assert(/configured terms/.test(brand) && /inferred pattern/.test(brand) && /not exhaustive/.test(brand), 'report details state configured vs inferred and that the list is not exhaustive');
      const row = (label: string) => a.deck.details?.find(item => item.label === label)?.value ?? '';
      assert(/^2,001 keywords excluded/.test(row('Configured brand matches')) && /fotinet login/.test(row('Configured brand matches')) && !/fortibleed/.test(row('Configured brand matches')), `configured matches listed on their own (${row('Configured brand matches')})`);
      assert(/^1 keywords excluded: not on the list/.test(row('Inferred brand matches')) && /fortibleed exploit/.test(row('Inferred brand matches')), `inferred matches listed on their own (${row('Inferred brand matches')})`);
    });
    await test('brand rules are maintained in configuration without code changes', async () => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'client-config-'));
      const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config', 'clients', 'fortinet.json'), 'utf8')) as { brand: { brandNames: string[] } };
      const previous = process.env.CLIENT_CONFIG_DIR;
      process.env.CLIENT_CONFIG_DIR = temp;
      try {
        fs.writeFileSync(path.join(temp, 'fortinet.json'), JSON.stringify(config));
        assert(!brandMatcherFor('fortinet').classify('acmesecure portal').branded, 'unknown term before the update');
        config.brand.brandNames.push('acmesecure');
        fs.writeFileSync(path.join(temp, 'fortinet.json'), JSON.stringify(config));
        const later = new Date(Date.now() + 5000); fs.utimesSync(path.join(temp, 'fortinet.json'), later, later);
        assert(brandMatcherFor('fortinet').classify('acmesecure portal').basis === 'configured', 'new term recognised after editing the config file');
      } finally { if (previous === undefined) delete process.env.CLIENT_CONFIG_DIR; else process.env.CLIENT_CONFIG_DIR = previous; fs.rmSync(temp, { recursive: true, force: true }); brandMatcherFor('fortinet'); }
    });

    console.log('4. periods and sources');
    await test('date resolution: default previous complete month, named month, relative months, partial current month', () => {
      const base = { finalizedThrough: '2026-12-19' };
      const none = interpretQuestion('How many clicks did we get?', base);
      assert(none.period.basis === 'default' && none.period.range.start === '2026-11-01' && none.period.range.end === '2026-11-30' && JSON.stringify(previousCompleteMonth('2026-12-19')) === JSON.stringify(none.period.range), 'default: previous complete month');
      assert(interpretQuestion('Show October 2026 performance', base).period.range.end === '2026-10-31', 'named month');
      const three = interpretQuestion(USER_QUESTION, base).period.range;
      assert(three.start === '2026-09-01' && three.end === '2026-11-30', 'last three months = Sep–Nov');
      const dec = interpretQuestion('Show December 2026 performance', base);
      assert(dec.period.partial && dec.period.range.end === '2026-12-19', 'current month is partial, clipped to finalized data');
    });
    await test('source selection: GSC by default, Semrush for Semrush questions (stored snapshot, no API units), both for overall performance', async () => {
      const base = { finalizedThrough: '2026-12-19' };
      assert(interpretQuestion('Top keywords last month', base).sources.selected.join() === 'gsc', 'GSC default');
      assert(interpretQuestion('Show Semrush keyword rankings', base).sources.selected.join() === 'semrush', 'Semrush when named');
      const overall = interpretQuestion('Show overall marketing performance', base);
      assert(overall.sources.selected.join() === 'gsc,semrush' && overall.answerKind === 'report' && overall.sources.unavailable.some(source => source.id === 'ga4'), 'overall: GSC and Semrush, GA4 reported as not connected');
      const semrushDir = path.join(process.cwd(), 'data', 'fortinet', 'semrush');
      if (!fs.existsSync(semrushDir) && !process.env.SEMRUSH_SNAPSHOT_JSON && !process.env.SEMRUSH_SNAPSHOT_JSON_GZIP_B64) { console.log('    (no stored Semrush snapshot; Semrush retrieval part skipped)'); return; }
      installSynthetic();
      const a = await ask('Show overall marketing performance last month', 'Search Console recorded {{clicks:total}} clicks; Semrush estimates {{semrush_estimated_traffic:snapshot}} visits.');
      const names = a.telemetry.toolCalls.map(call => call.name);
      assert(names.includes('gsc_search_performance') && names.includes('semrush_snapshot'), `both sources retrieved (${names})`);
      const titles = primary(a).map(slide => slide.title);
      assert(titles.includes('Search performance') && titles.includes('Semrush estimates'), `separate tables per source, never summed (${titles})`);
      const semrush = primary(a).find(slide => slide.title === 'Semrush estimates') as Extract<ResolvedSlide, { type: 'data_table' }>;
      assert(/not comparable with Search Console/.test(semrush.note ?? '') && a.deck.context!.sources.some(source => /Semrush \(estimates\)/.test(source)), 'Semrush labelled as estimates');
      const tools = (created[0].body.tools ?? []).map(tool => (tool as { name: string }).name);
      assert(!tools.includes('semrush_snapshot') && !JSON.stringify(created.map(call => call.body.messages)).includes('semrush_snapshot'), 'Semrush data and its tool stay away from Claude');
      assert(/GA4|Google Analytics 4/.test(a.deck.notice ?? ''), 'unconnected GA4 noted, not claimed');
    });
    await test('unavailable source: answered without any paid request; never claimed as connected', async () => {
      installSynthetic();
      const a = await ask('Show GA4 sessions for November');
      assert(created.length === 0 && a.telemetry.paidCalls === 0 && gscLog.length === 0, 'no Claude or GSC request');
      assert(a.deck.answerKind === 'unavailable' && /Google Analytics 4 is not connected/.test(a.deck.answer ?? '') && /Google Search Console/.test(a.deck.answer ?? ''), `explains and offers what is available (${a.deck.answer})`);
      assert(loadClientConfig('fortinet').sources.ga4.status === 'not_connected', 'config says not connected');
    });

    await test('Semrush: a snapshot from another period is never substituted; the latest one only when asked for', async () => {
      installSynthetic();
      const missing = await ask('Show Semrush keyword rankings for October 2026');
      assert(missing.deck.answerKind === 'clarification' && /No Semrush estimates are available for October 2026/.test(missing.deck.answer ?? '') && /November 2026/.test(missing.deck.answer ?? '') && created.length === 0, `gap stated, no paid request (${missing.deck.answer})`);
      const both = await ask('Show overall marketing performance for October 2026', 'Clicks were {{clicks:total}}.');
      assert(both.telemetry.toolCalls.every(call => call.name !== 'semrush_snapshot') && !JSON.stringify(both.deck.slides).includes('Semrush') && /No Semrush estimates are available for October 2026/.test(both.deck.notice ?? ''), `Search Console only, with the gap stated (${both.deck.notice})`);
      const latest = await ask('Show the latest Semrush estimates', 'Here are the estimates.');
      assert(latest.telemetry.toolCalls[0].input.snapshot === 'latest' && /^Updated [A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(String((table(latest) as { subtitle?: string }).subtitle)), 'latest snapshot when asked for, labelled with the date of its update');
    });

    console.log('5. follow-ups');
    await test('"Compare November performance with October" after a November answer: complete calendar months', async () => {
      installSynthetic();
      const first = await ask('Show overall performance for November 2026.', 'Clicks were {{clicks:total}}.');
      assert(first.telemetry.intent!.sources.join() === 'gsc' && first.deck.answerKind === 'summary' && primary(first).length === 1, 'overall performance: one source, one table');
      for (const question of ['Compare November performance with October.', 'Compare that with October', 'Why did clicks change?']) {
        gscLog.length = 0;
        const next = await ask(question, 'Clicks were {{clicks_change_pct:total}}.', { contextId: first.contextId });
        assert(next.telemetry.context.reusedFrom === first.contextId && next.deck.range.from === '2026-11-01' && next.deck.range.to === '2026-11-30', `${question}: November kept (${JSON.stringify(next.deck.range)})`);
        assert(next.deck.comparisonRange?.from === '2026-10-01' && next.deck.comparisonRange.to === '2026-10-31' && next.deck.comparisonLabel!.startsWith('previous calendar month, October 2026'), `${question}: October 1–31 (${next.deck.comparisonLabel})`);
        const headers = table(next).columns.map(column => column.label).join('|');
        assert(/November 2026/.test(headers) && /October 2026/.test(headers), `both months named in the table (${headers})`);
        assert(!gscLog.some(body => body.startDate === '2026-10-02'), 'no equal-length period requested');
        const csv = datasetToCsv(result(next)).trim().split(/\r?\n/);
        assert(next.deck.datasets!.result.length === 1 && csv.length === 5 && csv[0] === 'Metric,"November 2026 (Nov 1–30, 2026)","October 2026 (Oct 1–31, 2026)",Change,Change %' && csv[1].startsWith('Clicks,900000,930000,-30000,-3.2'), `default CSV: the comparison table, exact values (${csv.slice(0, 2)})`);
      }
    });
    await test('a month named after a longer report is reported on its own; three-month follow-ups fit the input limit', async () => {
      installSynthetic();
      const first = await ask(USER_QUESTION);
      const next = await ask('Show overall performance for November 2026.', 'Clicks were {{clicks:total}}.', { contextId: first.contextId });
      assert(next.deck.range.from === '2026-11-01' && next.deck.range.to === '2026-11-30' && next.telemetry.intent!.filters.length === 0, `November only, without the earlier filters (${JSON.stringify(next.deck.range)})`);
      const quarter = await ask('Summarize performance for the last three months', 'Clicks were {{clicks:total}}.', { contextId: next.contextId });
      assert(quarter.deck.range.from === '2026-09-01' && quarter.telemetry.countedInputTokens.at(-1)! <= 8000, 'three-month summary answered');
    });
    await test('high impressions but low CTR: defined thresholds, filtered and ranked by code', async () => {
      installSynthetic();
      const first = await ask('Show overall performance for November 2026.', 'Clicks were {{clicks:total}}.');
      const a = await ask('Which 5 keywords have high impressions but low CTR?', 'The leader has {{impressions:q1}} impressions; low CTR means below {{ctr_threshold:criteria}}.', { contextId: first.contextId });
      const clicks = KEYWORDS.reduce((s, r) => s + r.clicks!, 0); const impressions = KEYWORDS.reduce((s, r) => s + r.impressions!, 0);
      const minimum = KEYWORDS.map(r => r.impressions!).sort((x, y) => y - x)[Math.ceil(KEYWORDS.length * 0.01) - 1];
      const expected = KEYWORDS.filter(r => r.impressions! >= minimum && r.ctr! < clicks / impressions).sort((x, y) => y.impressions! - x.impressions! || y.clicks! - x.clicks!).slice(0, 5).map(r => r.keys![0]);
      const t = table(a);
      assert(expected.length >= 3 && JSON.stringify(t.rows.map(r => r.query)) === JSON.stringify(expected), `same rows as an independent recount (${t.rows.map(r => r.query)} / ${expected})`);
      assert(/eywords with high impressions and low CTR$/.test(t.title) && /top 1% of keywords/.test(t.note ?? '') && /the average for these keywords/.test(t.note ?? ''), `criteria visible under the table (${t.note})`);
      assert(a.deck.range.from === '2026-11-01' && /below \d+\.\d\d%/.test(a.deck.answer ?? ''), `period kept; threshold citable (${a.deck.answer})`);
      const stated = await ask('Which 5 keywords have high impressions but low CTR, with CTR below 0.5% last month?');
      assert(table(stated).rows.every(r => Number(r.ctr_pct) <= 0.5) && /from your question/.test(table(stated).note ?? ''), 'a threshold in the question replaces the default');
    });
    await test('a follow-up keeps the period and filters and re-ranks from the same data', async () => {
      installSynthetic();
      const first = await ask('Top 10 non-branded keywords by impressions last month');
      const before = gscLog.length;
      const next = await ask('Now show them by clicks', 'Done.', { contextId: first.contextId });
      const intent = next.telemetry.intent!;
      assert(intent.filters.join() === 'Non-branded keywords only' && intent.limit === 10 && intent.sort === 'clicks desc' && intent.period === first.telemetry.intent!.period, `filters, count and period kept; new sort (${JSON.stringify(intent)})`);
      assert(gscLog.length === before, 'no new Search Console request (cached data)');
      const rows = table(next).rows;
      assert(rows.length === 10 && rows.every((row, i) => i === 0 || Number(rows[i - 1].clicks) >= Number(row.clicks)), 're-ranked by clicks');
      assert(loadContext(next.contextId, 'owner-b') === null, 'context is owner-bound');
    });

    console.log('6. question-specific layouts');
    await test('metric, summary, ranking, comparison, history and breakdown answers each get their own layout', async () => {
      installSynthetic();
      const metric = await ask('How many clicks did we get last month?', 'You received {{clicks:total}} clicks.\n\nRecommendations:\n- Keep going.');
      assert(metric.deck.answerKind === 'metric' && primary(metric).length === 0 && (metric.deck.recommendations ?? []).length === 0 && metric.deck.layout!.sections.some(s => s.key === 'kpis'), 'metric: answer only; KPI cards collapsed; no recommendations');
      const summary = await ask('Summarize search performance last month');
      assert(summary.deck.answerKind === 'summary' && table(summary).title === 'Search performance' && !summary.deck.slides.some(slide => slide.type === 'kpi_tiles'), 'summary: totals table, no duplicate KPI cards');
      const comparison = await ask('Compare October and November 2026 performance');
      assert(comparison.deck.answerKind === 'comparison' && table(comparison).title === 'Period comparison' && table(comparison).columns.some(c => c.key === 'change'), 'comparison: table with changes');
      const history = await ask('Show monthly clicks for the last 6 complete months');
      assert(history.deck.answerKind === 'history' && table(history).title === 'Monthly performance' && table(history).rows.length === 6, 'history: one row per month');
      const device = await ask('Show performance by device last month');
      assert(device.deck.answerKind === 'breakdown' && table(device).rows.length === 3 && charts(device).length === 1, 'breakdown: table plus one chart');
      const both = await ask('Show the 5 pages that gained and the 5 pages that lost the most clicks last month');
      assert(both.deck.datasets!.result.length === primary(both).length && both.deck.datasets!.result.every((id, i) => getDataset(id, 'owner-a')!.rows.length === table(both, i).rows.length), 'one CSV per table shown, with the same rows');
      assert(result(history).rows.length === 6 && result(summary).rows.length === 4, 'history and summary CSVs contain the table shown');
      const pages = await ask('Which pages lost the most clicks last month?');
      assert(pages.deck.answerKind === 'comparison' && table(pages).rows.every((row, i) => Number(row.click_change) < 0 && (i === 0 || Number(table(pages).rows[i - 1].click_change) <= Number(row.click_change))), 'page losses: largest loss first');
      for (const a of [metric, summary, comparison, history, device, pages]) {
        const sections = a.deck.layout!.sections;
        assert(sections.every(section => section.slides.length > 0), 'no empty sections');
        const html = renderToStaticMarkup(<AskAiAnswer deck={a.deck} datasets={a.datasets} contextId={a.contextId} />);
        assert(!/aria-expanded="true"/.test(html), 'all secondary sections start collapsed');
      }
    });

    console.log('7. terminology and narrative presentation');
    await test('a period Search Console no longer has is not shown as zero; one it has in part says so', async () => {
      installSynthetic(); const label = (date: Date) => date.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); const monthsAgo = (count: number) => { const date = new Date(`${retainedSince().slice(0, 7)}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() - count); return date; };
      const gone = await ask(`Top 10 keywords by clicks in ${label(monthsAgo(3))}`); assert(/^No data is available for .*16 months/.test(gone.deck.answer!), gone.deck.answer!); assert(gone.deck.answerKind === 'clarification', `kind ${gone.deck.answerKind}`); assert(gscLog.length === 0, 'nothing is requested');
      const part = await ask(`Top 10 keywords by clicks in ${label(monthsAgo(0))}`); const old = retainedSince().slice(8) !== '01'; assert(/may not be included/.test(part.deck.notice ?? '') === old, `notice: ${part.deck.notice}`); assert(table(part).rows.length === 10, 'ten rows');
    });
    await test('business wording only; unverified statements omitted, causes qualified', async () => {
      installSynthetic();
      const a = await ask('Summarize search performance last month', 'Clicks were {{clicks:total}}. Clicks jumped 12% because of a holiday.\n\nKey findings:\n- CTR was {{ctr:total}}.\n- Traffic fell due to an algorithm update.');
      const text = JSON.stringify({ answer: a.deck.answer, findings: a.deck.findings, details: a.deck.details, notice: a.deck.notice, titles: a.deck.slides.map(slide => slide.title), context: a.deck.context });
      assert(!/GSC request|tokens|Claude|tool call|cite|citation|cache|VERIFIED FIGURES|CLAUDE ANALYSIS|finalized data ·|records sent/i.test(text.replace(/Google Search Console \(finalized data\)/, '')), `no technical jargon (${text.slice(0, 300)})`);
      assert(!a.deck.answer?.includes('12%') && a.deck.findings?.some(item => /^Possible explanation \(not confirmed by the data\)/.test(item)), 'typed figure omitted; cause qualified');
      const p = presentNarrative('Clicks were 5 [unverified]. Impressions were 10.\n\nRecommendations:\n- Act.');
      assert(p.answer === 'Impressions were 10.' && p.omitted === 1 && p.recommendations.join() === 'Act.', 'presentation rules');
    });

    await test('highest/lowest and threshold claims must match the listed rows; citations and phrasing are completed', () => {
      const registry = new EvidenceRegistry(); const period = { start: '2026-11-01', end: '2026-11-30' }; const october = { start: '2026-10-01', end: '2026-10-31' };
      const put = (key: string, metric: string, unit: EvidenceUnit, value: number, entity = { dimension: 'property', value: 'site', label: 'site' }, range = period, comparison?: Evidence['comparison']) => registry.add({ key, metric, family: familyOf(metric), unit, value, period: range, entity, source: 'test', ...(comparison ? { comparison } : {}) });
      ([['alpha', 500, 90000, 0.56, 4.5], ['beta', 40, 20000, 0.2, 6.6], ['alpha tool', 900, 10000, 9, 4.6]] as const).forEach(([name, clicks, impressions, ctr, position], index) => {
        const entity = { dimension: 'query', value: name, label: name }; const id = `q${index + 1}`;
        put(`clicks:${id}`, 'clicks', 'count', clicks, entity); put(`impressions:${id}`, 'impressions', 'count', impressions, entity); put(`ctr:${id}`, 'ctr', 'percent', ctr, entity); put(`position:${id}`, 'position', 'position', position, entity);
      });
      registry.markListed('query', ['q1', 'q2', 'q3']);
      put('ctr_threshold:criteria', 'ctr_threshold', 'percent', 12); put('clicks:total', 'clicks', 'count', 900); put('clicks:comparison', 'clicks', 'count', 1000, undefined, october);
      const versus = { kind: 'previous_month' as const, label: 'October', period: { ...october, label: 'Oct 1–31, 2026' }, currentValue: 900, previousValue: 1000 };
      put('clicks_change_pct:total', 'clicks_change_pct', 'percent_change', -10, undefined, period, versus); put('impressions_change_pct:total', 'impressions_change_pct', 'percent_change', -12.4, undefined, period, versus);
      const run = (text: string) => { const rendered = renderNarrative(text, registry, period); return { ...rendered, shown: presentNarrative(rendered.text) }; };
      // Claims of this shape were produced in live validation and were false.
      for (const wrong of ['"alpha" leads on impressions with {{impressions:q1}}, and it also has the most clicks among these keywords at {{clicks:q1}}.', 'Among these, "alpha" has the most impressions, while "alpha tool" is the only one with a CTR above the low-CTR threshold of {{ctr_threshold:criteria}}.', '"alpha" and "beta" have the best average positions.', 'The highest click-through rate is {{ctr:q1}}.']) {
        const result = run(wrong); assert(result.issues.falseRankings.length === 1 && result.shown.answer === '' && result.shown.omitted === 1, `omitted: ${wrong} → ${JSON.stringify(result.issues)}`);
      }
      for (const right of ['"alpha tool" has the highest click-through rate at {{ctr_pct:q3}}, the most clicks, and "beta" the fewest clicks.', '"alpha" and "alpha tool" have the best average positions.', '"alpha" has the second-most clicks.', '"beta" is not the highest CTR keyword.', 'The keywords with the highest impressions are led by "alpha".', 'All of them are below the low-CTR threshold of {{ctr_threshold:criteria}}.']) {
        const result = run(right); assert(issueCount(result.issues) === 0 && result.shown.omitted === 0, `kept: ${right} → ${JSON.stringify(result.issues)}`);
      }
      const phrased = run('Direct answer: November was lower than October. {{clicks_change_pct:total}} in clicks, while impressions {{impressions_change_pct:total}}.').shown.answer;
      assert(phrased === 'November was lower than October. Clicks were 10.0% lower (vs Oct 1–31, 2026), while impressions were 12.4% lower.', `complete sentences: ${phrased}`);
      const resolved = run('Total clicks were {{clicks:total}} compared with {{comparison:total}} in October.');
      assert(issueCount(resolved.issues) === 0 && resolved.shown.answer.includes('900 compared with 1,000 in October'), `earlier-period figure resolved: ${resolved.text}`);
      assert(run('Clicks were {{clicks:total}} and CTR was {{ctr:q1}} against {{comparison:total}}.').issues.unknownCitations.length === 1, 'an ambiguous earlier-period citation is not guessed');
      const moved = presentNarrative('Done.\n\nRecommendations:\n- Act.\n\nPossible explanation (not verified): demand may have changed.');
      assert(moved.recommendations.join() === 'Act.' && moved.findings.length === 1, 'an explanation is not listed as a recommendation');
    });

    console.log('8. exports and ownership');
    await test('exports default to the requested scope; datasets and answers are owner-bound', async () => {
      installSynthetic();
      const a = await ask('Top 10 keywords by clicks last month');
      assert(a.datasets[0].role === 'result' && a.datasets[0].totalRows === 10, 'the first (default) dataset is the requested records');
      assert(getDataset(a.datasets[0].id, 'owner-b') === null && getDataset(a.datasets[0].id, null) === null, 'datasets are owner-bound');
      const context = loadContext(a.contextId, 'owner-a');
      assert(context?.deck?.layout && loadContext(a.contextId, 'owner-b') === null, 'stored answer (for PowerPoint) is owner-bound');
      const route = fs.readFileSync(path.join(process.cwd(), 'app', 'api', 'export', 'pptx', 'route.ts'), 'utf8');
      assert(route.includes('requireAuth()') && route.includes('loadContext(body.contextId, (await getSessionOwner())') && route.includes('deckPptx(') && fs.readFileSync(path.join(process.cwd(), 'lib', 'deck-pptx.ts'), 'utf8').includes("case 'data_table'") && route.includes('leadwalnut.png'), 'PowerPoint export: authenticated, owner-bound, exports the answer tables, LeadWalnut logo');
      const html = renderToStaticMarkup(<AskAiAnswer deck={a.deck} datasets={a.datasets} contextId={a.contextId} />);
      assert(html.includes(`id=${a.datasets[0].id}&amp;format=csv`) && html.includes('data-csv-scope="result"'), 'Download CSV links to the requested records');
      const askRoute = fs.readFileSync(path.join(process.cwd(), 'app', 'api', 'claude', 'ask', 'route.ts'), 'utf8');
      assert(askRoute.includes('requireAuth()') && askRoute.includes('getSessionOwner()'), 'ask route authenticated and owner-bound');
    });

    console.log(JSON.stringify({ passed: true, tests: passed, skipped, networkRequests: 0, providerCalls: 0, finalizedThrough: finalized }));
  } finally {
    globalThis.fetch = realFetch;
    setGscTransportForTests(null);
    process.env = previousEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
