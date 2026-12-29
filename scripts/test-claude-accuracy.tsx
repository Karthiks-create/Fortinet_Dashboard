/**
 * Offline regression tests for chart scaling, KPI precision, metric
 * attribution, reporting periods and responsive tables in the Claude + GSC
 * proof of concept. No network and no paid requests: GSC and Claude are fakes.
 *
 * When the recorded live-test response (gitignored, data/anthropic/live-test/
 * response.json) is present, its exact GSC values are replayed through the new
 * pipeline as well; otherwise those checks are skipped and reported as such.
 */
import './no-local-data';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type Anthropic from '@anthropic-ai/sdk';
import { answerWithClaude, buildDeck, changeWords, verifiedFigures } from '../lib/anthropic-ask';
import { GscToolSession, clearGscCacheForTests, setGscTransportForTests, type GscRawRow, type SearchPerformanceDeckData } from '../lib/gsc-ai-tools';
import { renderNarrative, formatEvidence, issueCount, type EvidenceRegistry } from '../lib/ai-evidence';
import { comparisonPolicy, describePeriod, formatRange, resolveComparison } from '../lib/reporting-periods';
import { PARTIAL_SUFFIX, FULL_SUFFIX, panelDomain, panelTicks, planChartPanels, splitPartialPoints } from '../lib/chart-plan';
import { TREND_METHOD, describePattern, stepDirections, trendFacts } from '../lib/trend-facts';
import { AskAiAnswer } from '../components/approved/AskAiAnswer';
import { interpretQuestion } from '../lib/query-intent';
import { presentNarrative } from '../lib/anthropic-ask';
import type { ResolvedDeck, ResolvedSlide } from '../lib/report-types';
import { axisFormatter } from '../components/slides/TrendChart';
import { describeChange, formatExact, formatValue } from '../lib/format';
import { describeDataset, datasetToCsv, getDataset, type DatasetColumn } from '../lib/ai-dataset-store';
import { tableMinWidth, visibleColumns, formatDatasetCell } from '../lib/dataset-layout';
import { TrendChart } from '../components/slides/TrendChart';
import { KpiTiles } from '../components/slides/KpiTiles';
import { CompareBars } from '../components/slides/CompareBars';
import { DatasetTable } from '../components/approved/DatasetTable';
import type { MetricTotal, SeriesPoint } from '../lib/report-types';

// Components use Next's automatic JSX runtime; tsx compiles them with the classic one.
(globalThis as { React?: typeof React }).React = React;

const RANGE = { start: '2026-11-01', end: '2026-11-30' };
const GSC_KEYS = ['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position'];
const LIVE_PROMPT = "Show Fortinet's overall organic search performance for November 2026, including total clicks, impressions, CTR, average position and weekly performance trends.";
let passed = 0; let skipped = 0;
function assert(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(`FAIL: ${message}`); }
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
async function test(name: string, fn: () => unknown) { await fn(); passed += 1; console.log(`  ok - ${name}`); }
const count = (html: string, needle: string) => html.split(needle).length - 1;

// ------------------------------------------------------------ data sources

type Day = { date: string; clicks: number; impressions: number; ctr: number; position: number };
type Source = { label: string; current: Omit<Day, 'date'>; previous: Omit<Day, 'date'>; previousMonth: Omit<Day, 'date'>; days: Day[] };

/** Synthetic November with a weekly rhythm and a late-month decline. */
function syntheticSource(): Source {
  const days: Day[] = Array.from({ length: 30 }, (_, i) => {
    const date = `2026-11-${String(i + 1).padStart(2, '0')}`;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const clicks = Math.round((weekday === 0 || weekday === 6 ? 18_000 : 42_000) * (1 - i * 0.008));
    const impressions = clicks * 66 + 1234 * i;
    return { date, clicks, impressions, ctr: clicks / impressions, position: 6.7 + i * 0.035 };
  });
  const clicks = days.reduce((s, d) => s + d.clicks, 0); const impressions = days.reduce((s, d) => s + d.impressions, 0);
  const position = days.reduce((s, d) => s + d.position * d.impressions, 0) / impressions;
  return { label: 'synthetic', days, current: { clicks, impressions, ctr: clicks / impressions, position }, previous: { clicks: Math.round(clicks * 1.063), impressions: Math.round(impressions * 1.1), ctr: (clicks * 1.063) / (impressions * 1.1), position: position - 0.063 }, previousMonth: { clicks: Math.round(clicks * 1.1), impressions: Math.round(impressions * 1.12), ctr: (clicks * 1.1) / (impressions * 1.12), position: position - 0.1 } };
}

/** Exact values recorded from the authorized live run (only when the gitignored file exists). */
function recordedSource(): Source | null {
  const file = path.join(process.cwd(), 'data', 'anthropic', 'live-test', 'response.json');
  if (!fs.existsSync(file)) return null;
  const response = JSON.parse(fs.readFileSync(file, 'utf8')) as { deck: { slides: { type: string; title: string; totals?: MetricTotal[]; series?: SeriesPoint[] }[] } };
  const kpi = response.deck.slides.find(slide => slide.type === 'kpi_tiles')!.totals!;
  const daily = response.deck.slides.find(slide => slide.title === 'Daily Trend')!.series!;
  const pick = (key: string, field: 'current' | 'previous') => kpi.find(total => total.key === key)![field] as number;
  const totals = (field: 'current' | 'previous') => ({ clicks: pick('gsc_clicks', field), impressions: pick('gsc_impressions', field), ctr: pick('gsc_ctr', field) / 100, position: pick('gsc_position', field) });
  return { label: 'recorded live run', current: totals('current'), previous: totals('previous'), previousMonth: totals('previous'), days: daily.map(point => ({ date: String(point.period), clicks: point.gsc_clicks as number, impressions: point.gsc_impressions as number, ctr: (point.gsc_ctr as number) / 100, position: point.gsc_position as number })) };
}

/** Expected real figures are kept beside the recording, never in the repository. */
type Expected = Record<'positionCard' | 'keyFigures' | 'ranges', string[]>;
let expectedCache: Expected | null = null;
function assertRecorded(text: string, key: keyof Expected, label: string) {
  expectedCache ??= JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'anthropic', 'live-test', 'expected.json'), 'utf8')) as Expected;
  assert(expectedCache[key].length > 0 && expectedCache[key].every(part => text.includes(part)), label);
}

const gscLog: { startDate: string; endDate: string; dimensions: string[] }[] = [];
function installSource(source: Source) {
  clearGscCacheForTests(); gscLog.length = 0;
  setGscTransportForTests(async body => {
    const b = body as { startDate: string; endDate: string; dimensions: string[] };
    gscLog.push(b);
    const row = (m: Omit<Day, 'date'>, keys: string[] = []): GscRawRow => ({ keys, ...m });
    if (!b.dimensions.length) {
      if (b.startDate === RANGE.start) return { rows: [row(source.current)] };
      if (b.startDate === '2026-10-02') return { rows: [row(source.previous)] };
      if (b.startDate === '2026-10-01') return { rows: [row(source.previousMonth)] };
      return { rows: [row(source.previous)] };
    }
    if (b.dimensions[0] === 'date') return { rows: source.days.filter(day => day.date >= b.startDate && day.date <= b.endDate).map(day => row(day, [day.date])) };
    if (b.dimensions[0] === 'query') return { rows: Array.from({ length: 300 }, (_, i) => row({ clicks: 900 - i, impressions: 9000, ctr: 0.1, position: b.startDate < RANGE.start ? 3 + (i % 20) : 2 + (i % 20) }, [`fortinet term ${i}`])) };
    return { rows: [] };
  });
}

async function sessionFor(source: Source, input: Record<string, unknown> = { comparison: 'previous_period' }, prompt = 'How did clicks change versus the previous period of equal length?') {
  installSource(source);
  const session = new GscToolSession(RANGE, 'owner-a', { policy: comparisonPolicy(prompt, RANGE) });
  const outcome = await session.execute('gsc_search_performance', input);
  return { session, outcome };
}

// ------------------------------------------------------------ fake Claude

function message(content: unknown[], stop: string): Anthropic.Message {
  return { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 300 } } as unknown as Anthropic.Message;
}
function scriptedClient(toolInput: Record<string, unknown>, answer: string) {
  let round = 0;
  return { messages: {
    async countTokens(body: unknown) { return { input_tokens: Math.ceil(JSON.stringify(body).length / 3.5) }; },
    async create() { return round++ === 0 ? message([{ type: 'tool_use', id: 'toolu_1', name: 'gsc_search_performance', input: toolInput }], 'tool_use') : message([{ type: 'text', text: answer }], 'end_turn'); },
  } };
}

// ------------------------------------------------------------ tests

async function main() {
  const previousEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-accuracy-'));
  Object.assign(process.env, { AI_PRIMARY_PROVIDER: 'anthropic', AI_CLIENT_DATA_AUTHORIZED: 'true', AI_FALLBACK_ENABLED: 'false', ANTHROPIC_MODEL: 'claude-haiku-5-5', ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_TESTING_CAP_USD: '0.05', ANTHROPIC_MAX_INPUT_TOKENS: '8000', ANTHROPIC_MAX_OUTPUT_TOKENS: '1500', ANTHROPIC_BUDGET_STORAGE: 'local', ANTHROPIC_BUDGET_LEDGER_PATH: path.join(dir, 'ledger.json'), GSC_SITE_URL: 'sc-domain:example.test' });
  delete process.env.ANTHROPIC_API_KEY; delete process.env.VERCEL;
  const synthetic = syntheticSource();
  const recorded = recordedSource();
  const sources = recorded ? [synthetic, recorded] : [synthetic];
  try {
    console.log('1. chart scaling');
    await test('actual values: one panel and axis per metric; position inverted; counts and CTR from zero', () => {
      for (const source of sources) {
        const series: SeriesPoint[] = source.days.map(day => ({ period: day.date, gsc_clicks: day.clicks, gsc_impressions: day.impressions, gsc_ctr: day.ctr * 100, gsc_position: day.position }));
        const plan = planChartPanels(GSC_KEYS, series, false);
        assert(plan.mode === 'split' && plan.panels.length === 4 && plan.panels.every(panel => panel.metrics.length === 1), `${source.label}: four single-metric panels`);
        const byKey = Object.fromEntries(plan.panels.map(panel => [panel.metrics[0], panel]));
        assert(byKey.gsc_position.reversed && !byKey.gsc_position.zeroBaseline && /Lower is better/.test(byKey.gsc_position.axisNote), 'position axis inverted and labelled lower-is-better');
        assert(['gsc_clicks', 'gsc_impressions', 'gsc_ctr'].every(key => !byKey[key].reversed && byKey[key].zeroBaseline), 'counts and CTR start at zero');
        const [low, high] = panelDomain(byKey.gsc_position, series);
        const positions = source.days.map(day => day.position);
        assert(low <= Math.min(...positions) && high >= Math.max(...positions) && high - low < 5, `position domain fits its own data [${low}, ${high}]`);
        const ctrDomain = panelDomain(byKey.gsc_ctr, series);
        assert(ctrDomain[0] === 0 && ctrDomain[1] >= Math.max(...series.map(p => p.gsc_ctr as number)) && ctrDomain[1] < 10, `CTR not flattened by clicks (${ctrDomain})`);
      }
      const normalized = planChartPanels(GSC_KEYS, [{ period: 'a', gsc_clicks: 1, gsc_impressions: 2, gsc_ctr: 1, gsc_position: 5 }, { period: 'b', gsc_clicks: 2, gsc_impressions: 3, gsc_ctr: 2, gsc_position: 6 }], true);
      assert(normalized.mode === 'normalized' && normalized.note.includes('not actual metric values'), 'indexed mode labelled as normalized');
    });
    await test('axis ticks are evenly spaced, rounded and cover the data (live run 3 showed 0/20K/40K/65K)', () => {
      for (const source of sources) {
        const series: SeriesPoint[] = source.days.map(day => ({ period: day.date, gsc_clicks: day.clicks, gsc_impressions: day.impressions, gsc_ctr: day.ctr * 100, gsc_position: day.position }));
        for (const panel of planChartPanels(GSC_KEYS, series, false).panels) {
          const ticks = panelTicks(panel, series);
          const steps = ticks.slice(1).map((tick, i) => Number((tick - ticks[i]).toFixed(9)));
          const values = series.map(point => point[panel.metrics[0]] as number);
          assert(ticks.length >= 3 && ticks.length <= 7 && steps.every(step => near(step, steps[0], 1e-9)), `${source.label} ${panel.metrics[0]}: even ticks ${ticks.join(', ')}`);
          assert(ticks[0] <= Math.min(...values) && ticks[ticks.length - 1] >= Math.max(...values), `${panel.metrics[0]}: ticks cover the data`);
          if (panel.zeroBaseline) assert(ticks[0] === 0, `${panel.metrics[0]}: starts at zero`);
          const labels = ticks.map(axisFormatter(panel.unit, steps[0]));
          assert(new Set(labels).size === labels.length, `${panel.metrics[0]}: distinct labels ${labels.join(' / ')}`);
        }
      }
      const ctrPanel = planChartPanels(['gsc_ctr'], [{ period: 'a', gsc_ctr: 0.6 }, { period: 'b', gsc_ctr: 2.33 }], false).panels[0];
      const ctrTicks = panelTicks(ctrPanel, [{ period: 'a', gsc_ctr: 0.6 }, { period: 'b', gsc_ctr: 2.33 }]);
      assert(ctrTicks.map(axisFormatter('percent', ctrTicks[1] - ctrTicks[0])).join(' ') === '0.0% 0.5% 1.0% 1.5% 2.0% 2.5%', `CTR ticks ${ctrTicks.join(', ')}`);
    });
    await test('rendered trend: responsive 2-column grid of separate charts; actual values unaltered', () => {
      const series: SeriesPoint[] = synthetic.days.map(day => ({ period: day.date, gsc_clicks: day.clicks, gsc_impressions: day.impressions, gsc_ctr: day.ctr * 100, gsc_position: day.position }));
      const copy = JSON.stringify(series);
      const html = renderToStaticMarkup(<TrendChart metrics={GSC_KEYS} series={series} chart="line" indexed={false} granularity="day" />);
      assert(count(html, 'data-metric-panel=') === 4 && html.includes('grid gap-4 lg:grid-cols-2') && html.includes('data-chart-mode="split"'), 'four panels in a grid that is one column below lg');
      assert(html.includes('data-axis-reversed="true"') && html.includes('Lower is better'), 'position panel inverted and explained');
      assert(JSON.stringify(series) === copy, 'series values not mutated');
      const indexed = renderToStaticMarkup(<TrendChart metrics={GSC_KEYS} series={series} chart="line" indexed granularity="day" />);
      assert(indexed.includes('data-chart-mode="normalized"') && indexed.includes('not actual metric values') && count(indexed, 'data-metric-panel=') === 1, 'normalized view is explicit');
    });

    console.log('2. KPI precision');
    await test('position to 2 decimals; change described in positions with the right direction', () => {
      assert(formatValue(7.042037449964193, 'position') === '7.04' && formatValue(6.97904659933848, 'position') === '6.98', 'Current 7.04, Previous 6.98');
      const worse = describeChange('position', false, 7.042037449964193, 6.97904659933848)!;
      assert(worse.text === '0.06 positions worse' && worse.good === false, `position decline (${worse.text})`);
      const better = describeChange('position', false, 6.75, 7.72)!;
      assert(better.text === '0.97 positions better' && better.good === true, 'position improvement is good');
      assert(describeChange('position', false, 7.041, 7.04)!.good === null, 'sub-rounding change is neutral, not red');
      const ctr = describeChange('percent', true, 1.49425752178511, 1.441921650028268)!;
      assert(ctr.text === '▲ 0.05 pp' && ctr.good === true, `CTR change in percentage points (${ctr.text})`);
      const clicks = describeChange('count', true, 1_151_375, 1_224_138)!;
      assert(clicks.text === '▼ 5.9%' && clicks.good === false, 'clicks decline');
      assert(worse.title.includes('7.042') && worse.title.includes('6.979') && formatExact(1.49425752178511, 'percent') === '1.4943%', 'exact values kept for tooltips');
      assert(changeWords('position', 7.042037449964193, 6.97904659933848) === '0.06 positions worse' && changeWords('count', 1_151_375, 1_224_138) === '5.9% lower' && changeWords('percent', 1.4943, 1.4419) === '0.05 pp higher', 'plain-language change words');
    });
    await test('KPI cards and comparison bars render precise, correctly coloured changes', () => {
      for (const source of sources) {
        const totals: MetricTotal[] = [
          { key: 'gsc_clicks', current: source.current.clicks, previous: source.previous.clicks, pctChange: null, perPeriod: source.current.clicks, goalProgress: null },
          { key: 'gsc_ctr', current: source.current.ctr * 100, previous: source.previous.ctr * 100, pctChange: null, perPeriod: 0, goalProgress: null },
          { key: 'gsc_position', current: source.current.position, previous: source.previous.position, pctChange: null, perPeriod: 0, goalProgress: null },
        ];
        const html = renderToStaticMarkup(<KpiTiles totals={totals} compare="prev_period" granularity="day" compareLabel="previous equivalent-length period, Oct 2–31, 2026 (30 days)" />);
        const position = html.slice(html.indexOf('data-kpi="gsc_position"'));
        const expected = describeChange('position', false, source.current.position, source.previous.position)!;
        assert(position.includes(`>${source.current.position.toFixed(2)}<`) && position.includes(`Prev: ${source.previous.position.toFixed(2)}`) && position.includes(expected.text) && position.includes('Lower is better'), `${source.label}: position card ${source.current.position.toFixed(2)} / ${source.previous.position.toFixed(2)} / ${expected.text}`);
        assert(position.includes(`data-change-good="${String(expected.good)}"`) && position.includes(`Exact: ${formatExact(source.current.position, 'position')}`), 'direction colour and exact tooltip');
        if (source === recorded) assertRecorded(position, 'positionCard', 'recorded live position card');
        const bars = renderToStaticMarkup(<CompareBars totals={totals} compareLabel="Previous" />);
        assert(bars.includes(expected.text) && bars.includes('lower is better'), 'comparison bars use the same wording');
      }
    });

    console.log('3. metric attribution');
    await test('citations render exact values; misattributed periods and metrics are flagged', async () => {
      const { session } = await sessionFor(synthetic);
      const reg = session.evidence;
      const render = (text: string) => renderNarrative(text, reg, RANGE);
      const week2 = reg.get('position:week:2026-11-02')!; const week3 = reg.get('position:week:2026-11-09')!;
      const ok = render('In Nov 2–8, average position was {{position:week:2026-11-02}}.');
      assert(issueCount(ok.issues) === 0 && ok.text.includes(week2.value.toFixed(2)), `correct attribution passes (${ok.text})`);
      const wrong = render('In Nov 2–8, average position was {{position:week:2026-11-09}}.');
      assert(wrong.issues.periodConflicts.length === 1 && wrong.text.includes('⚠ unverified') && wrong.text.includes(week3.value.toFixed(2)), 'value from Nov 9–15 attributed to Nov 2–8 is flagged');
      const month = render('In October, clicks were {{clicks:comparison}}.');
      assert(month.issues.periodConflicts.length === 1, 'Oct 2–31 described as "October" is flagged');
      const metric = render('CTR was {{position:total}} for the month.');
      assert(metric.issues.metricMismatches.length === 1, 'position value presented as CTR is flagged');
      // Live run 3 false positive: the previous value's unit word ("clicks") was read as this value's label.
      const live = render('Over the month, Fortinet earned {{clicks:total}} clicks from {{impressions:total}} impressions, a {{ctr:total}} CTR at an average position of {{position:total}}.');
      assert(issueCount(live.issues) === 0, `units after values are attributed to their own value (${JSON.stringify(live.issues)})`);
      const wrongUnit = render('Fortinet earned {{impressions:total}} clicks.');
      assert(wrongUnit.issues.metricMismatches.length === 1, 'impressions value labelled as clicks is flagged');
      const wrongBefore = render('Fortinet earned {{clicks:total}} clicks, and CTR reached {{impressions:total}}.');
      assert(wrongBefore.issues.metricMismatches.length === 1, 'impressions value introduced as CTR is flagged');
      const typed = render('Clicks were 1,234,567 and CTR was 1.23%.');
      assert(typed.issues.uncitedNumbers.length === 2 && typed.text.includes('1,234,567 [unverified]'), 'typed numbers are marked unverified');
      const unknown = render('Clicks were {{clicks:week:2026-12-07}}.');
      assert(unknown.issues.unknownCitations.length === 1 && unknown.text.includes('[unverified figure]'), 'citation to data never retrieved');
      const change = render('Clicks were {{clicks_change_pct:total}} and average position was {{position_change:total}}.');
      assert(issueCount(change.issues) === 0 && /\d\.\d% lower \(vs Oct 2–31, 2026\)/.test(change.text) && /0\.06 positions worse/.test(change.text) && change.text.split('vs Oct 2–31, 2026').length === 2, `direction words and comparison period from code (${change.text})`);
      const partial = render('The first day of the month had {{clicks:week:2026-10-26}} clicks.');
      assert(partial.text.includes('partial week: 1 of 7 days'), `partial-week values say so (${partial.text})`);
    });
    await test('speculation is marked as an unverified hypothesis unless hedged', async () => {
      const { session } = await sessionFor(synthetic);
      const fact = renderNarrative('The late-month drop coincides with the Thanksgiving holiday period.', session.evidence, RANGE);
      assert(fact.issues.speculation.length === 1 && fact.text.includes('Unverified hypothesis'), 'causal claim stated as fact is flagged');
      const hedged = renderNarrative('Possible explanation (not verified): the Thanksgiving holiday may have reduced B2B searches.', session.evidence, RANGE);
      assert(hedged.issues.speculation.length === 0, 'hedged hypothesis allowed');
    });
    await test('key figures are generated by code with explicit periods, including partial weeks', async () => {
      for (const source of sources) {
        const { outcome } = await sessionFor(source);
        const text = verifiedFigures([outcome])!;
        assert(text.startsWith(`November 2026 (Nov 1–30, 2026): ${source.current.clicks.toLocaleString('en-US')} clicks`) && text.includes(`average position ${source.current.position.toFixed(2)} (lower is better)`), `${source.label}: totals line`);
        assert(text.includes('previous equivalent-length period, Oct 2–31, 2026 (30 days)') && text.includes(changeWords('position', source.current.position, source.previous.position)), 'comparison period named explicitly');
        assert(text.includes('Nov 1 (1 of 7 days)') && text.includes('Nov 30 (1 of 7 days)'), 'partial weeks kept and labelled');
        // The recording was made when shorter weeks were labelled [partial: 1 of 7 days]; every figure must still be the same.
        if (source === recorded) assertRecorded(text.replace(/ \((\d+ of \d+ days)\)/g, ' [partial: $1]'), 'keyFigures', 'recorded live figures reproduced exactly');
      }
    });
    if (recorded) {
      await test('recorded live narrative: typed figures and the Thanksgiving claim are flagged', async () => {
        const answer = fs.readFileSync(path.join(process.cwd(), 'data', 'anthropic', 'live-test', 'answer.txt'), 'utf8');
        const { session } = await sessionFor(recorded);
        const rendered = renderNarrative(answer, session.evidence, RANGE);
        assert(rendered.issues.uncitedNumbers.length >= 20 && rendered.issues.speculation.some(sentence => /Thanksgiving/.test(sentence)), `legacy free-text figures cannot pass as verified (${rendered.issues.uncitedNumbers.length} flagged)`);
        assert(/Thanksgiving holiday period\.[^\n]*Unverified hypothesis/.test(rendered.text), 'holiday explanation marked as unverified');
      });
    } else { skipped += 1; console.log('  skip - recorded live narrative replay (no recorded response present)'); }
    await test('end to end: Claude cites evidence; failed statements are omitted, causes qualified, the audit kept in report details', async () => {
      installSource(synthetic);
      const answer = 'Clicks were {{clicks:total}} in November. The strongest full week was Nov 2–8 at {{clicks:week:2026-11-02}} clicks, while average position in Nov 2–8 was {{position:week:2026-11-23}}. Holidays caused the decline.';
      const result = await answerWithClaude({ owner: 'owner-a', prompt: LIVE_PROMPT, timeline: RANGE }, { alwaysAskClaude: true, client: scriptedClient({}, answer) });
      assert(result.telemetry.citations === 3 && result.telemetry.narrativeIssues.periodConflicts.length === 1 && result.telemetry.narrativeIssues.speculation.length === 1, `audit recorded (${JSON.stringify(result.telemetry.narrativeIssues)})`);
      const answerText = result.deck.answer ?? '';
      assert(answerText.includes(synthetic.current.clicks.toLocaleString('en-US')) && !answerText.includes('Nov 2–8 at'), `verified sentence kept, the period-conflict sentence omitted (${answerText})`);
      assert(/Possible explanation \(not confirmed by the data\): holidays caused the decline/.test(answerText), `unhedged cause presented as a possible explanation (${answerText})`);
      const details = Object.fromEntries((result.deck.details ?? []).map(item => [item.label, item.value]));
      assert(details['Reference figures']?.startsWith('November 2026') && !details['Omitted statements'] && details['Possible explanations'], 'reference figures and qualification are in the report details; the omission is a diagnostic');
      assert(!/VERIFIED FIGURES|CLAUDE ANALYSIS|UNVERIFIED/.test(JSON.stringify(result.deck)), 'no verification jargon in the answer');
    });

    console.log('4. reporting periods and comparison retrieval');
    await test('comparison kinds are distinct and explicitly labelled', () => {
      const pp = resolveComparison(RANGE, 'previous_period')!;
      assert(pp.range.start === '2026-10-02' && pp.range.end === '2026-10-31' && pp.label === 'previous equivalent-length period, Oct 2–31, 2026 (30 days)', `previous period: ${pp.label}`);
      const pm = resolveComparison(RANGE, 'previous_month')!;
      assert(pm.range.start === '2026-10-01' && pm.range.end === '2026-10-31' && pm.label.startsWith('previous calendar month, October 2026 (Oct 1–31, 2026)') && pm.label.includes('31 vs 30 days'), `previous month: ${pm.label}`);
      const py = resolveComparison(RANGE, 'previous_year')!;
      const named = resolveComparison(RANGE, 'custom', { start: '2026-10-01', end: '2026-10-31' })!;
      assert(named.kind === 'previous_month' && named.label === pm.label, `"November vs October" is the previous calendar month (${named.label})`);
      const quarter = resolveComparison({ start: '2026-09-01', end: '2026-11-30' }, 'custom', { start: '2026-06-01', end: '2026-08-31' })!;
      assert(quarter.label.startsWith('previous 3 calendar months, June – August 2026'), `three months: ${quarter.label}`);
      assert(py.range.start === '2025-11-01' && py.range.end === '2025-11-30' && py.label.startsWith('same period one year earlier'), 'previous year');
      assert(resolveComparison(RANGE, 'none') === null, 'none');
      let threw = false; try { resolveComparison(RANGE, 'custom'); } catch { threw = true; }
      assert(threw && resolveComparison(RANGE, 'custom', { start: '2026-09-01', end: '2026-09-30' })!.label.startsWith('custom comparison period, September 2026'), 'custom needs explicit dates');
      assert(describePeriod({ start: '2026-10-02', end: '2026-10-31' }) === 'Oct 2–31, 2026 (30 days)' && describePeriod(RANGE) === 'November 2026 (Nov 1–30, 2026)' && formatRange({ start: '2026-10-26', end: '2026-11-01' }) === 'Oct 26 – Nov 1, 2026', 'period labels');
    });
    await test('comparisons are retrieved only when the question asks for one', () => {
      const cases: [string, boolean, string | null, string?][] = [
        [LIVE_PROMPT, false, null],
        ['How did November compare with last month?', true, 'previous_month'],
        ['Show clicks year over year', true, 'previous_year'],
        ['Compare November 2026 with September', true, 'custom', '2026-09-01'],
        ['Compare November vs October', true, 'custom', '2026-10-01'],
        ['Clicks vs the previous 30 days', true, 'previous_period'],
        ['Why did clicks drop?', true, null],
        ['Show weekly performance trends', false, null],
      ];
      for (const [prompt, requested, kind, start] of cases) {
        const policy = comparisonPolicy(prompt, RANGE);
        assert(policy.requested === requested && policy.kind === kind && (!start || policy.custom?.start === start), `${prompt} → ${JSON.stringify(policy)}`);
      }
    });
    await test('the tool honours the policy: no unnecessary GSC requests, explicit kinds override', async () => {
      const skip = await sessionFor(synthetic, { comparison: 'previous_period' }, LIVE_PROMPT);
      assert(skip.outcome.comparison === null && skip.outcome.gscRequests === 2 && !gscLog.some(body => body.startDate < RANGE.start) && skip.outcome.summary.comparison_period === 'none' && String(skip.outcome.summary.comparison_note).includes('not retrieved'), 'unrequested comparison skipped (2 GSC requests)');
      const month = await sessionFor(synthetic, { comparison: 'previous_period' }, 'Compare with the previous month');
      assert(month.outcome.comparison?.kind === 'previous_month' && gscLog.some(body => body.startDate === '2026-10-01' && body.endDate === '2026-10-31') && String(month.outcome.comparisonNote).includes('previous month'), 'explicit previous calendar month wins over the model choice');
      const generic = await sessionFor(synthetic, { comparison: 'previous_period' }, 'Why did clicks drop?');
      assert(generic.outcome.comparison?.kind === 'previous_month' && generic.outcome.comparison.range.start === '2026-10-01' && generic.outcome.comparison.range.end === '2026-10-31', 'a whole-month report asked about change is compared with the complete previous calendar month');
      const explicit = await sessionFor(synthetic, { comparison: 'none' }, 'Clicks vs the previous 30 days');
      assert(explicit.outcome.comparison?.kind === 'previous_period' && explicit.outcome.comparison.label === 'previous equivalent-length period, Oct 2–31, 2026 (30 days)', 'equal-length period only when asked for, and labelled as such');
      installSource(synthetic);
      const sorted = await new GscToolSession(RANGE, 'owner-a', { policy: comparisonPolicy('Show keyword rankings', RANGE) }).execute('gsc_keyword_rankings', { sort_by: 'position_change' });
      assert(sorted.comparison?.kind === 'previous_month' && String(sorted.comparisonNote).includes('change-based sort'), 'change-based sort still gets the comparison it needs');
    });
    await test('end to end: the live prompt makes two GSC requests and shows no comparison', async () => {
      installSource(synthetic);
      const result = await answerWithClaude({ owner: 'owner-a', prompt: LIVE_PROMPT, timeline: RANGE }, { alwaysAskClaude: true, client: scriptedClient({ comparison: 'previous_period' }, 'Clicks were {{clicks:total}}.') });
      assert(result.telemetry.gscRequests === 2 && result.deck.comparisonRange === null && !result.deck.slides.some(slide => slide.type === 'compare_bars'), `no comparison retrieved (${result.telemetry.gscRequests} requests)`);
      const kpi = result.deck.slides.find(slide => slide.type === 'kpi_tiles');
      assert(kpi?.type === 'kpi_tiles' && kpi.totals.every(total => total.previous === null), 'KPI cards show no previous values');
      installSource(synthetic);
      const compared = await answerWithClaude({ owner: 'owner-a', prompt: 'How did November compare with the previous month?', timeline: RANGE }, { alwaysAskClaude: true, client: scriptedClient({ comparison: 'previous_period' }, 'Clicks were {{clicks_change_pct:total}}.') });
      assert(compared.deck.comparisonLabel?.startsWith('previous calendar month, October 2026') && compared.deck.comparisonRange?.from === '2026-10-01' && compared.text.includes('(vs Oct 1–31, 2026)'), `comparison labelled as the calendar month (${compared.deck.comparisonLabel})`);
    });
    await test('partial weeks are preserved and labelled in summary, chart and dataset', async () => {
      const { outcome } = await sessionFor(synthetic);
      const weekly = outcome.summary.weekly_trend as { rows: unknown[][] };
      assert(weekly.rows.length === 6 && weekly.rows[0][1] === 'Nov 1, 2026' && weekly.rows[0][2] === 1 && weekly.rows[0][3] === false && weekly.rows[5][3] === false, 'summary keeps partial weeks with full_week=false');
      const deck = buildDeck([outcome], 'x', 'q', 'week');
      const chart = deck.slides.find(slide => slide.title === 'Weekly trend');
      assert(chart?.type === 'trend_chart' && chart.series.length === 6 && chart.series[0].partial === 1 && chart.series[5].partial === 1 && chart.series.slice(1, 5).every(point => point.partial === 0), 'weekly chart: 6 points, partial ones flagged');
      const html = renderToStaticMarkup(<TrendChart metrics={GSC_KEYS} series={chart.series} chart="line" indexed={false} granularity="day" />);
      assert(html.includes('data-partial-legend') && html.includes('Partial week (fewer days, not connected, not comparable)'), 'partial legend rendered');
      const dataset = outcome.datasets.find(item => item.kind === 'weekly_trend')!;
      assert(dataset.rows[0].days === '1 of 7' && dataset.rows[0].period === 'Nov 1' && dataset.rows[1].days === '7 of 7' && dataset.rows[1].period === 'Nov 2–8', 'weekly table rows labelled');
    });

    console.log('5. responsive tables and exact exports');
    await test('weekly table fits without horizontal scroll; wide tables keep scrolling; no columns hidden', async () => {
      const { outcome } = await sessionFor(synthetic);
      const weekly = outcome.datasets.find(item => item.kind === 'weekly_trend')!;
      const visible = visibleColumns(weekly.columns);
      assert(visible.map(column => column.label).join('|') === 'Week|Days|Clicks|Impressions|CTR|Avg position', `display columns: ${visible.map(c => c.label).join('|')}`);
      const width = tableMinWidth(weekly.columns);
      assert(width <= 520, `weekly min width ${width}px (was 640px fixed)`);
      const keywordColumns: DatasetColumn[] = [{ key: 'query', label: 'Query', type: 'text', width: 'wide' }, ...weekly.columns.slice(2, 6), { key: 'prev_clicks', label: 'Prev clicks', type: 'integer' }, { key: 'click_change', label: 'Click change', type: 'integer' }, { key: 'prev_position', label: 'Prev position', type: 'position' }, { key: 'position_change', label: 'Position change', type: 'position' }];
      assert(tableMinWidth(keywordColumns) > 640, 'wide keyword tables still scroll horizontally');
      const html = renderToStaticMarkup(<DatasetTable dataset={describeDataset(weekly)} />);
      assert(!html.includes('min-w-[640px]') && html.includes(`min-width:${width}px`) && html.includes('data-table-scroll') && html.includes('overflow-x-auto'), 'computed min width with scroll container');
      assert(count(html, '<th ') === 6 && count(html, 'aria-label="Sort by') === 6 && !html.includes('Week start (Monday)'), 'six sortable columns, export-only columns not displayed');
      assert(html.includes('Download CSV') && html.includes('more column') && html.includes('1 of 7') && html.includes('whitespace-nowrap'), 'CSV link, export note, partial label, compact cells');
      const exact = weekly.rows[1].ctr_pct as number;
      assert(html.includes(`>${exact.toFixed(2)}%<`) && html.includes(`Exact: ${Number(exact.toFixed(6))}%`), 'display rounded to 2 decimals with exact tooltip');
    });
    await test('datasets and CSV keep exact values; paging and sorting preserved', async () => {
      const { outcome } = await sessionFor(synthetic);
      const daily = outcome.datasets.find(item => item.kind === 'daily_trend')!;
      const day = synthetic.days[0];
      assert(near(daily.rows[0].ctr_pct as number, day.ctr * 100) && near(daily.rows[0].avg_position as number, day.position), 'dataset rows unrounded');
      const csv = datasetToCsv(getDataset(daily.id, 'owner-a')!);
      assert(csv.includes(String(day.ctr * 100)) && csv.split('\r\n').length === 31, 'CSV exports exact values for every row');
      const weekly = getDataset(outcome.datasets[0].id, 'owner-a')!;
      const weeklyCsv = datasetToCsv(weekly).split('\r\n');
      assert(weeklyCsv[0].includes('Week start (Monday)') && weeklyCsv[0].includes('Full week') && weeklyCsv[1].includes('2026-10-26') && weeklyCsv[1].includes(',no'), 'CSV includes ISO week start and full-week flag');
      assert(formatDatasetCell(7.0412345, { key: 'p', label: 'p', type: 'position' }) === '7.04' && formatDatasetCell(1234567, { key: 'c', label: 'c', type: 'integer' }) === '1,234,567', 'table formatting');
      const dailyHtml = renderToStaticMarkup(<DatasetTable dataset={describeDataset(daily)} />);
      assert(dailyHtml.includes('Rows 1–25 of 30') && dailyHtml.includes('>Next<'), 'pagination preserved');
      assert(weekly.columns.find(column => column.key === 'period')?.sortKey === 'week_start', 'week column sorts chronologically');
      assert(formatEvidence({ value: -5.944, unit: 'percent_change' } as never) === '5.9% lower', 'evidence formatting');
    });


    console.log('6. presentation: Ask AI layout, partial weeks, wording, favicon');
    await test('Ask AI layout: answer and requested table visible; metrics, charts, findings and details collapsed; no technical jargon', async () => {
      installSource(synthetic);
      const session = new GscToolSession(RANGE, 'owner-a', { policy: comparisonPolicy('Compare with the previous period', RANGE) });
      const outcome = await session.execute('gsc_search_performance', { comparison: 'previous_period' });
      const intent = interpretQuestion('How did November 2026 compare with the previous period?', { finalizedThrough: '2026-12-19' });
      const deck = buildDeck([outcome], renderNarrative('**Summary**\nClicks were {{clicks:total}}.\n\nKey findings:\n- Impressions were {{impressions:total}}.', session.evidence, RANGE), 'q', 'day', [], { intent });
      const html = renderToStaticMarkup(<AskAiAnswer deck={deck} datasets={outcome.datasets.map(dataset => describeDataset(dataset))} contextId="00000000-0000-0000-0000-000000000000" />);
      const answerAt = html.indexOf('data-answer-text'); const tableAt = html.indexOf('data-answer-table'); const firstSection = html.indexOf('aria-expanded');
      assert(answerAt > 0 && answerAt < tableAt && tableAt < firstSection, 'answer, then the requested table, before any collapsible section');
      assert(deck.answerKind === 'comparison' && html.includes('Period comparison') && html.includes(synthetic.current.clicks.toLocaleString('en-US')), 'comparison table visible');
      const sections = [...html.matchAll(/aria-expanded="(true|false)"[^>]*>\s*<span[^>]*><span>([^<]+)<\/span>/g)].map(m => `${m[2]}=${m[1]}`);
      assert(sections.join('|') === 'Performance Overview=false|Insights &amp; Recommendations=false|Detailed Performance=false|Report details=false', `collapsed sections with chevrons: ${sections.join(', ')}`);
      assert(!/VERIFIED FIGURES|CLAUDE ANALYSIS|UNVERIFIED|GSC request|tokens|Claude|tool call|citation|cache/i.test(html.replace(/data-[a-z-]+/g, '').replace(/href="[^"]*"/g, '')), 'no verification jargon or developer diagnostics in the answer');
      assert(!html.includes('**') && html.includes('data-answer-context') && html.includes('Google Search Console'), 'clean text and a discreet context line');
      const askAi = fs.readFileSync(path.join(process.cwd(), 'components', 'approved', 'AskAiPage.tsx'), 'utf8');
      assert(!askAi.includes('<select') && !askAi.includes('<aside') && askAi.includes('LeadWalnutLogo') && !askAi.includes('LeadWalnut AI</span>') && askAi.includes('<AskAiAnswer'), 'Ask AI page: no configuration panel, LeadWalnut logo, question-specific answers');
      assert(!askAi.includes('timeline:'), 'period is understood from the question, not a selector');
    });
    await test('partial weeks: separate hollow markers, never joined to the full-week line; values unchanged', () => {
      const series: SeriesPoint[] = [
        { period: '2026-10-26', label: 'Nov 1*', detail: 'Nov 1, 2026 (partial week: 1 of 7 days)', partial: 1, gsc_clicks: 30001 },
        { period: '2026-11-02', label: 'Nov 2–8', detail: 'Nov 2–8, 2026 (full week)', partial: 0, gsc_clicks: 300002 },
        { period: '2026-11-09', label: 'Nov 9–15', detail: 'Nov 9–15, 2026 (full week)', partial: 0, gsc_clicks: 290003 },
        { period: '2026-11-30', label: 'Nov 30*', detail: 'Nov 30, 2026 (partial week: 1 of 7 days)', partial: 1, gsc_clicks: 20004 },
      ];
      const split = splitPartialPoints(series, ['gsc_clicks']);
      assert(split.map(p => p[`gsc_clicks${FULL_SUFFIX}`]).join() === ',300002,290003,' && split.map(p => p[`gsc_clicks${PARTIAL_SUFFIX}`]).join() === '30001,,,20004', 'full line holds full weeks only; partial series holds partial weeks only');
      assert(split.every((p, i) => p.gsc_clicks === series[i].gsc_clicks), 'original values preserved');
      const html = renderToStaticMarkup(<TrendChart metrics={['gsc_clicks']} series={series} chart="line" indexed={false} granularity="day" />);
      assert(html.includes('data-partial-legend') && html.includes('Full weeks (2), connected') && html.includes('Partial week (fewer days, not connected, not comparable)'), 'legend explains both marker types');
      assert(html.includes('separate hollow markers that are not connected to the trend line'), 'footnote explains partial markers');
    });
    await test('trend facts: documented, threshold-free patterns and ranges from code', async () => {
      assert(stepDirections([1.6519, 1.5283, 1.3837, 1.4081], 2).join() === 'down,down,up' && stepDirections([6.751, 6.749], 2).join() === 'same', 'directions at displayed precision, no other threshold');
      assert(describePattern('clicks', ['down', 'down', 'down'], 'Nov 2–8 to Nov 23–29') === 'fell in each of the 3 week-over-week steps between full weeks (Nov 2–8 to Nov 23–29)', 'all-down pattern');
      assert(describePattern('position', ['down', 'up', 'up'], 'x') === 'worsened (position number rose) in 2, improved (position number fell) in 1 of the 3 week-over-week steps between full weeks (x)', 'position direction explained');
      assert(/No materiality threshold/.test(TREND_METHOD) && /2 decimals/.test(TREND_METHOD), 'method documented');
      for (const source of sources) {
        const { session, outcome } = await sessionFor(source);
        const facts = trendFacts((outcome.deckData as SearchPerformanceDeckData).weekly, source.days);
        assert(facts && facts.metrics.length === 4 && facts.weekdayWeekend, `${source.label}: facts computed`);
        const summary = outcome.summary.trend_facts as { method: string; wording_rule: string; pattern_text: Record<string, string> };
        assert(summary.method === TREND_METHOD && /steady/.test(summary.wording_rule) && summary.pattern_text['clicks_pattern:full-weeks'] === facts.metrics[0].pattern, 'Claude receives method, wording rule and pattern text');
        const clicksMin = session.evidence.get('clicks_min:full-weeks')!; const ctrMax = session.evidence.get('ctr_max:full-weeks')!;
        assert(clicksMin.value === facts.metrics[0].lowest.clicks && clicksMin.period.start === facts.metrics[0].lowest.first && near(ctrMax.value, facts.metrics[2].highest.ctr * 100), 'range evidence carries the exact week');
        const ok = renderNarrative('Clicks {{clicks_pattern:full-weeks}}, and CTR ranged from {{ctr_min:full-weeks}} to {{ctr_max:full-weeks}}. Daily clicks {{clicks_weekday_pattern:full-weeks}}.', session.evidence, RANGE);
        assert(issueCount(ok.issues) === 0 && ok.text.includes(facts.metrics[0].pattern) && ok.text.includes(facts.weekdayWeekend!.text), `pattern citations render code text (${JSON.stringify(ok.issues)})`);
        const vf = verifiedFigures([outcome])!;
        assert(vf.includes('Full-week ranges: clicks') && vf.includes('Week over week (') && vf.includes('per weekday vs'), 'verified figures include ranges and patterns');
        if (source === recorded) assertRecorded(vf, 'ranges', 'recorded ranges and pattern');
      }
    });
    await test('unsupported characterisations are flagged; recorded run 3 wording is caught', async () => {
      const { session } = await sessionFor(synthetic);
      const steady = renderNarrative('CTR held steady at {{ctr:total}}, while clicks saw a sharp decline.', session.evidence, RANGE);
      assert(steady.issues.unsupportedWording.join() === 'steady,sharp' && steady.text.includes('Unsupported wording'), `flagged: ${steady.issues.unsupportedWording}`);
      const plain = renderNarrative('Clicks {{clicks_pattern:full-weeks}}.', session.evidence, RANGE);
      assert(plain.issues.unsupportedWording.length === 0, 'supported pattern wording passes');
      const run3 = path.join(process.cwd(), 'data', 'anthropic', 'live-test', 'run3', 'response.json');
      if (fs.existsSync(run3)) {
        const response = JSON.parse(fs.readFileSync(run3, 'utf8')) as { answer: string; deck: ResolvedDeck };
        const audited = renderNarrative(response.answer.replace(/\[⚠[^\]]*\]/g, ''), session.evidence, RANGE);
        assert(audited.issues.unsupportedWording.includes('steady') && audited.issues.unsupportedWording.includes('gradually'), `run 3 "fairly steady" and "declined gradually" flagged (${audited.issues.unsupportedWording})`);
        const shown = presentNarrative(audited.text);
        const visible = [shown.answer, ...shown.findings, ...shown.recommendations].join(' ');
        assert(!/\bsteady\b|gradually|unverified|Unsupported/i.test(visible) && shown.omitted > 0, `recorded run 3: unsupported statements omitted from the answer (${shown.omitted} omitted)`);
      } else { console.log('    (run 3 recording absent; replay part skipped)'); }
    });
    await test('favicon exists and is served by the app router', () => {
      const icon = fs.readFileSync(path.join(process.cwd(), 'app', 'icon.svg'), 'utf8');
      assert(icon.startsWith('<svg') && icon.includes('viewBox'), 'app/icon.svg present');
    });

    console.log(JSON.stringify({ passed: true, tests: passed, skipped, recordedReplay: Boolean(recorded), networkRequests: 0, providerCalls: 0 }));
  } finally {
    setGscTransportForTests(null);
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, previousEnv);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
