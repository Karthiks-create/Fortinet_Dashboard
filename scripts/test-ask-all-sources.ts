/**
 * Ask AI for every connected source: the questions that failed or were answered with the wrong data, misspelled
 * and informal wording, follow-ups, and messages for failed requests. Offline: GA4 comes from the local stand-in,
 * Ahrefs from synthetic data, Search Console and Semrush from invented rows, and Claude is scripted.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeGa4 } from './fake-ga4';

// The Semrush files of this computer are never read here: only the invented rows below.
process.env.APP_DATA_DIR = path.join(os.tmpdir(), 'ask-all-sources-none');
const RealDate = Date; const OFFSET = RealDate.UTC(2026, 11, 29, 18) - RealDate.now();
globalThis.Date = class extends RealDate { constructor(...args: unknown[]) { if (args.length) super(...(args as [number])); else super(RealDate.now() + OFFSET); } static now() { return RealDate.now() + OFFSET; } } as DateConstructor;
let passed = 0; let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`); } catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack?.split('\n').slice(0, 9).join('\n       ') : error}`); } }

const seconds = (day: string) => String(RealDate.parse(`${day}T06:00:00Z`) / 1000);
const change = (name: string, position: number, before: number) => Array.from({ length: 4 }, (_, i) => ({ keyword: `${name} word ${i + 1}`, position: String(position && position + i), previous_position: String(before && before + i), position_difference: '0', search_volume: String(7700 - i), url: `https://www.fortinet.com/${name}/${i}`, traffic_share: '0.1', timestamp: seconds(`2026-12-0${i + 1}`) }));
const part = (report: string, rows: unknown[]) => ({ report, reportingPeriod: null, retrievedAt: '2026-12-29T08:00:00.000Z', coverage: 'limited', apiUnits: 0, rows });
const semrush = (month: string | null, words: number, visits: number, count: number, datasets: unknown[]) => ({ client: 'fortinet', domain: 'fortinet.com', database: 'us', snapshotType: month ? 'historical' : 'current', reportingPeriod: month, period: month, sourcePeriod: month, retrievedAt: month ? '2026-12-12T08:00:00.000Z' : '2026-12-29T08:00:00.000Z', reportType: 'x', sourceReport: 'x', coverage: 'limited', rowCount: count + 1, apiUnits: 0, datasets,
  data: [{ _semrush_report: 'domain_rank', domain: 'fortinet.com', date: month ? `${month.replace('-', '')}15` : '20261228', organic_keywords: String(words), organic_traffic: String(visits), rank: '321', organic_cost: '654321' }, ...Array.from({ length: count }, (_, i) => ({ keyword: `${month ? 'november' : 'latest'} firewall ${i + 1}`, position: String(i % 40 + 1), search_volume: String(5000 - i), traffic: String(900 - i), url: `https://www.fortinet.com/k/${i}`, timestamp: seconds('2026-12-20') }))] });
const STOCK = [
  semrush('2026-11', 70_011, 30_021, 20, [part('domain_organic_organic', [{ domain: 'old-rival.example', common_keywords: '11', organic_keywords: '12', organic_traffic: '13' }])]),
  semrush(null, 77_077, 33_033, 100, [part('domain_organic_organic', [{ domain: 'rival.example', common_keywords: '4141', organic_keywords: '4242', organic_traffic: '4343' }]), part('resource_organic_unique', [{ url: 'https://www.fortinet.com/top', number_of_keywords: '51', traffic: '5252', traffic_share: '5.3' }]), part('domain_organic_subdomains', [{ url: 'docs.fortinet.com', number_of_keywords: '61', traffic: '6262', traffic_share: '6.3' }]),
    part('domain_ranks', [{ database: 'mobile-us', date: '20261228', organic_keywords: '8181', organic_traffic: '8282', rank: '83' }, { database: 'us', date: '20261228', organic_keywords: '8484', organic_traffic: '8080', rank: '85' }, { database: 'in', date: '20261228', organic_keywords: '8686', organic_traffic: '8001', rank: '87' }]),
    part('resource_organic_new', change('fresh', 5, 0)), part('resource_organic_lost', change('gone', 0, 9)), part('resource_organic_rise', change('risen', 3, 8)), part('resource_organic_fall', change('fallen', 12, 6))]),
];

async function main() {
  const { editDistance, reportingWord } = await import('../lib/question-spelling'); const { interpretQuestion, normalizeQuestion, readableQuestion } = await import('../lib/query-intent'); const { askFailure } = await import('../lib/ask-problem');
  const ga4 = await startFakeGa4(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-all-')); const environment = process.env as Record<string, string | undefined>;
  for (const name of Object.keys(environment)) if (/^(?:GA4_|AHREFS_|SEMRUSH_|KV_|UPSTASH_|ANTHROPIC_|SHARED_)/.test(name)) delete environment[name];
  Object.assign(process.env, { AI_PRIMARY_PROVIDER: 'anthropic', AI_CLIENT_DATA_AUTHORIZED: 'true', AI_FALLBACK_ENABLED: 'false', ANTHROPIC_MODEL: 'claude-haiku-5-5', ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_TESTING_CAP_USD: '0.50', ANTHROPIC_MAX_INPUT_TOKENS: '8000', ANTHROPIC_MAX_OUTPUT_TOKENS: '1500', GSC_REPORTING_LAG_DAYS: '3', ANTHROPIC_BUDGET_LEDGER_PATH: path.join(dir, 'ledger.json'),
    GA4_TEST_BASE_URL: ga4.url, GA4_CLIENT_ID: 'x', GA4_CLIENT_SECRET: 'x', GA4_REFRESH_TOKEN: 'x', GA4_PROPERTY_ID: '1', GA4_REPORTS_ENABLED: 'true', GA4_AI_ACCESS_AUTHORIZED: 'true', AHREFS_SYNTHETIC_DATA: 'true', AHREFS_AI_ACCESS_AUTHORIZED: 'true', SEMRUSH_SNAPSHOT_JSON: JSON.stringify(STOCK) });
  const network = globalThis.fetch; globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => { const url = String(input instanceof Request ? input.url : input); if (!url.startsWith(ga4.url)) throw new Error(`unexpected network request to ${url}`); return network(input, init); }) as typeof fetch;
  const { answerWithClaude, asksForFile, cleanNarrative, withoutMisattribution } = await import('../lib/anthropic-ask'); const { setGscTransportForTests } = await import('../lib/gsc-ai-tools'); const { getDataset } = await import('../lib/ai-dataset-store'); const { asksForPaidData } = await import('../lib/paid-request'); const { fileName } = await import('../lib/dataset-files');
  let searches = 0; setGscTransportForTests((async (body: { dimensions?: string[]; startRow?: number; startDate: string }) => { searches += 1; const dimension = body.dimensions?.[0]; return { rows: body.startRow ? [] : dimension ? [{ keys: [dimension === 'date' ? body.startDate : dimension === 'page' ? 'https://www.fortinet.com/a' : 'searched word'], clicks: 40, impressions: 400, ctr: 0.1, position: 5 }] : [{ keys: [], clicks: 40, impressions: 400, ctr: 0.1, position: 5 }] }; }) as never);
  const sent: unknown[] = []; const client = { messages: { async countTokens(body: unknown) { sent.push(body); return { input_tokens: 2000 }; }, async create(body: unknown) { sent.push(body); return { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'The figures are shown below.' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 2000, output_tokens: 20 } }; } } } as never;
  type Answer = Awaited<ReturnType<typeof answerWithClaude>>;
  const ask = (prompt: string, after?: Answer) => { sent.length = 0; searches = 0; return answerWithClaude({ owner: 'o', prompt, contextId: after?.contextId }, { client }); };
  const tables = (answer: Answer) => (answer.deck.layout?.primary ?? []).map(at => answer.deck.slides[at]).filter(slide => slide.type === 'data_table') as Extract<Answer['deck']['slides'][number], { type: 'data_table' }>[];
  const from = (answer: Answer) => (answer.deck.context?.sourceNotes?.map(item => item.source) ?? answer.deck.context?.sources ?? []).join('+'); const said = (answer: Answer) => [answer.deck.answer, answer.deck.assumption, answer.deck.notice].filter(Boolean).join(' ');
  const n = (value: number) => Math.round(value).toLocaleString('en-US');
  const sessions = async (start: string, end: string, channel?: string) => { const reply = await network(`${ga4.url}/v1beta/properties/1:batchRunReports`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: [{ dateRanges: [{ startDate: start, endDate: end }], metrics: [{ name: 'sessions' }], ...(channel ? { dimensionFilter: { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { matchType: 'EXACT', value: channel } } } } : {}) }] }) }); return Number((await reply.json()).reports[0].rows[0].metricValues[0].value); };
  try {
    await test('reporting words are corrected; subjects, quotes and addresses are left as written', () => {
      assert.equal(editDistance('organix', 'organic', 2), 1); assert.equal(editDistance('clciks', 'clicks', 2), 1); assert.equal(editDistance('organic', 'traffic', 2), 3);
      const read = (text: string) => readableQuestion(text).text.toLowerCase();
      for (const [wrong, right] of [['Get me a GA4 data of organix traffic', 'get me a ga4 data of organic traffic'], ['Give me Ahref backlinks', 'give me ahrefs backlinks'], ['show sem rush competitiors', 'show semrush competitors'], ['GA 4 trafic by chanels', 'ga4 traffic by channels'], ['sho me clciks for novmber', 'show me clicks for november'], ['top 20 semrsh kywords', 'top 20 semrush keywords'], ['refering domains', 'referring domains'], ['cyberglosary performence', 'cyberglossary performance'], ['back links', 'backlinks']]) assert.equal(read(wrong), right, wrong);
      for (const same of ['Show FortiGate keywords', 'phishing pages performance', 'keywords containing "trafic"', 'keywords containing organix', 'pages in /organix/trafic', 'ransomware performance', 'zero trust access keywords', 'posture management clicks', 'What is clock drift?', 'county clicks', 'research pages', 'proxy keywords']) assert.equal(read(same), normalizeQuestion(same).toLowerCase(), same);
      for (const word of ['malware', 'router', 'switch', 'cloud', 'secure', 'access', 'threat', 'botnet', 'trojan', 'domino', 'expert', 'engine', 'sensor', 'wireless', 'attack', 'compliance', 'container', 'kubernetes', 'devops', 'spoofing']) assert.equal(reportingWord(word), null, word);
    });
    await test('the reported question: GA4 organic sessions, equal to GA4 itself, without needing Claude', async () => {
      const answer = await ask('Get me a GA4 data of organix traffic'); const expected = await sessions('2026-11-01', '2026-11-30', 'Organic Search');
      assert(answer.deck.answer!.includes(n(expected)), answer.deck.answer!); assert.equal(from(answer), 'Google Analytics 4'); assert.equal(sent.length, 0, 'read by code'); assert.match(said(answer), /Read “organix” as “organic”/); assert.doesNotMatch(JSON.stringify(answer.deck), /pages that|include organix/); assert.equal(searches, 0, 'no other provider in its place');
    });
    await test('GA4 figures named in a question lead the answer', async () => {
      const both = await ask('Show total users and engaged sessions'); assert.match(both.deck.answer!, /total users and [\d,]+ engaged sessions/i, both.deck.answer!);
      const views = await ask('Show page views from GA4'); assert.equal(views.deck.answerKind, 'summary', 'totals, not a list of pages'); assert.match(said(views), /page views/i);
      const active = await ask('How many active users last month?'); assert.match(said(active), /active users/i);
    });
    await test('GA4 months are compared with each other, and a missing source is never replaced', async () => {
      const [now, before] = [await sessions('2026-11-01', '2026-11-30', 'Organic Search'), await sessions('2026-10-01', '2026-10-31', 'Organic Search')]; const answer = await ask('Compare October and November GA4 organic sessions'); const text = JSON.stringify(tables(answer)); assert(text.includes(n(now)) && text.includes(n(before)), text.slice(0, 500)); assert.equal(from(answer), 'Google Analytics 4');
    });
    await test('Ahrefs: every kind of list, from Ahrefs only and dated by its own measurement', async () => {
      for (const [question, title] of [['Give me Ahref backlinks', /Backlinks|Ahrefs/i], ['Show Ahrefs organic keywords', /keyword/i], ['Give me the top 20 Ahrefs pages', /page/i], ['Show referring domains', /referring domains/i], ['Show new and lost backlinks', /new and lost|links/i], ['Show Google AIO performance', /AI Overview/i], ['Show Ahrefs AI citations', /AI/], ['Show Share of Voice', /share of voice/i], ['Show newly detected pages', /newly detected/i], ['Show Ahrefs countries', /countr/i], ['Show anchor texts', /link texts|anchor/i], ['Show broken backlinks', /do not work/i]] as [string, RegExp][]) {
        const answer = await ask(question); assert.equal(from(answer), 'Ahrefs', question); assert(tables(answer)[0]?.rows.length, `${question}: a table`); assert.match(tables(answer)[0].title, title, `${question}: ${tables(answer)[0].title}`); assert.equal(searches, 0, question); assert.equal(answer.deck.paidRequest, undefined, question); assert.doesNotMatch(said(answer), /not for the requested|didn't recognize/, question);
      }
      for (const question of ['Show referring domains', 'Show Ahrefs estimated organic traffic']) assert.doesNotMatch(JSON.stringify((await ask(question)).deck), /Dec 1–31, 2026/, 'a month that is not over is never dated as a whole month');
      const { describePeriod } = await import('../lib/reporting-periods'); assert.equal(describePeriod({ start: '2026-12-29', end: '2026-12-29' }), 'Dec 29, 2026 (1 day)');
      // In a conversation about November, a list measured in December is headed, noted and saved with its own day.
      const november = await ask('Show GA4 organic traffic for November 2026');
      for (const question of ['Show Ahrefs referring domains', 'Show Ahrefs countries', 'Show newly detected pages in Ahrefs', 'Show Ahrefs AI citations']) {
        const answer = await ask(question, november); const own = answer.datasets.find(item => item.role === 'result')!; const day = tables(answer)[0].title.match(/[A-Z][a-z]{2} \d{1,2}, \d{4}/)?.[0] ?? null;
        if (day) assert.equal(new Date(`${own.range.start}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }), day, question);
        assert.deepEqual([answer.deck.range.from, answer.deck.range.to], [own.range.start, own.range.end], `${question}: the heading has the dates of the table`);
        const name = fileName(own, 'csv'); assert(name.endsWith(own.range.start === own.range.end ? `-${own.range.start}.csv` : `-${own.range.start}-to-${own.range.end}.csv`) && (name.match(/2026/g) ?? []).length <= 2, name); if (day && !day.startsWith('Nov')) assert.doesNotMatch(name, /2026-11/);
        const later = await ask('What about direct traffic?', answer); assert.deepEqual(later.deck.range, { from: '2026-11-01', to: '2026-11-30' }, 'the conversation keeps its own period');
      }
      const pages = await ask('Show newly detected pages'); assert.match(pages.deck.rangeLabel, /2026/); assert.doesNotMatch(pages.deck.rangeLabel, /^November 2026/, 'not labelled as the previous month');
    });
    await test('Semrush: each list comes from its own data, with the provider’s dates, and nothing goes to Claude', async () => {
      const cases: [string, string, RegExp][] = [['Show Semrush organic keywords', 'latest firewall 1', /keywords/i], ['Show top organic pages from Semrush', 'https://www.fortinet.com/top', /pages/i], ['Show Semrush organic competitors', 'rival.example', /competitors/i], ['Show Semrush country performance', 'United States (mobile)', /country/i], ['Show Semrush subdomains', 'docs.fortinet.com', /subdomains/i], ['Show Semrush new keywords', 'fresh word 1', /new keywords/i], ['Show lost keywords in Semrush', 'gone word 1', /lost keywords/i], ['Show Semrush improved keywords', 'risen word 1', /improved/i], ['Which Semrush keywords declined?', 'fallen word 1', /declined/i]];
      for (const [question, first, title] of cases) {
        const answer = await ask(question); const [table] = tables(answer); assert(table, question); assert.match(table.title, title, question); assert.equal(Object.values(table.rows[0]).find(value => typeof value === 'string'), first, `${question}: ${JSON.stringify(table.rows[0])}`); assert.match(from(answer), /^Semrush/, question); assert.equal(sent.length, 0, `${question}: nothing is sent`); assert.equal(searches, 0, question);
        assert.match(JSON.stringify([table.note, answer.deck.rangeLabel]), /Dec \d+, 2026/, `${question}: dated`); assert.doesNotMatch(said(answer), /without a comparison|didn't recognize/, question);
      }
      const both = tables(await ask('Show new and lost Semrush keywords')).map(table => table.title).join(); assert.match(both, /New keywords.*Lost keywords/); const moves = tables(await ask('Show Semrush improved and declined keywords')).map(table => table.title).join(); assert.match(moves, /Improved keywords.*Declined keywords/);
      const [lost] = tables(await ask('Show Semrush lost keywords')); assert(!lost.columns.some(column => column.label === 'Position') && lost.columns.some(column => column.label === 'Previous Position') && lost.columns.some(column => column.label === 'Last Checked'), 'a lost keyword has no position now');
      const [risen] = tables(await ask('Show Semrush improved keywords')); assert.equal(risen.rows[0].semrush_positions_gained, 5);
    });
    await test('Semrush: totals, asked number of rows, filters and the complete list for downloads', async () => {
      const total = await ask('Show Semrush organic traffic'); assert.match(total.deck.answer!, /77,077 organic keywords and 33,033 organic visits.*Dec 28, 2026/, total.deck.answer!); assert.equal(sent.length, 0);
      const many = await ask('Show the top 50 Semrush keywords'); assert.equal(tables(many)[0].rows.length, 50); const full = many.datasets.find(item => item.role === 'full'); assert.equal(getDataset(full!.id, 'o')!.rows.length, 100);
      const some = await ask('Show Semrush keywords containing "firewall 7"'); assert(tables(some)[0].rows.length > 1 && tables(some)[0].rows.every(row => String(row.keyword).includes('firewall 7'))); const none = await ask('Show Semrush keywords containing "zebra"'); assert.match(none.deck.answer!, /None of the 100 available Semrush keywords/);
    });
    await test('Semrush: a named month is never replaced; a comparison uses the stored month', async () => {
      const november = await ask('Show Semrush keywords for November 2026'); assert.equal(tables(november)[0].rows[0].keyword, 'november firewall 1'); const missing = await ask('Show Semrush new keywords for November 2026'); assert.equal(missing.deck.answerKind, 'clarification'); assert.match(missing.deck.answer!, /new keywords are not available for November 2026.*the latest data/);
      const october = await ask('Show Semrush organic traffic for October 2026'); assert.match(october.deck.answer!, /No Semrush estimates are available for October 2026/); const december = await ask('Show Semrush organic traffic for December 2026'); assert.match(said(december), /for the whole of December 2026 are not available yet, so these are the latest, retrieved on Dec 29, 2026/);
      const compared = await ask('Compare Semrush organic traffic with November 2026'); const [row] = tables(compared)[0].rows.filter(item => /traffic$/i.test(String(item.metric))); assert.deepEqual([row.value, row.previous, row.change], [33_033, 30_021, 3012], JSON.stringify(tables(compared)[0].rows)); assert.match(compared.deck.answer!, /than for November 2026/); assert.equal(sent.length, 0);
    });
    await test('several sources: each keeps its own figures, and no Semrush figure is sent to Claude', async () => {
      const restricted = /77,?077|33,?033|70,?011|30,?021|latest firewall|november firewall/;
      for (const [question, sources] of [['Compare Ahrefs and Semrush estimated organic traffic', ['Ahrefs', 'Semrush']], ['Show keyword rankings from GSC, Ahrefs and Semrush', ['Google Search Console', 'Ahrefs', 'Semrush']], ['Give me an overall SEO performance summary using all four sources', ['Google Search Console', 'Google Analytics 4', 'Ahrefs', 'Semrush']], ['Compare GSC clicks and GA4 organic sessions', ['Google Search Console', 'Google Analytics 4']]] as [string, string[]][]) {
        const answer = await ask(question); assert.deepEqual(new Set(answer.deck.context?.sourceNotes?.map(item => item.source)), new Set(sources), question); assert(sent.length > 0, `${question}: Claude writes about the other sources`); assert.doesNotMatch(JSON.stringify(sent), restricted, question); if (sources.includes('Semrush')) assert.match(JSON.stringify(answer.deck.slides), restricted, `${question}: shown to the user`);
      }
    });
    await test('remarks of the model about its own writing never reach the reader', () => {
      assert.equal(cleanNarrative("India saw the larger fall. India's sessions were 65,837... wait, I must cite properly."), 'India saw the larger fall.'); assert.equal(cleanNarrative('The rate was {{ga4_engagement_rate:organic}}%, up.\n\nKey findings:\n- One. Two.'), 'The rate was {{ga4_engagement_rate:organic}}, up.\n\nKey findings:\n- One. Two.');
      const rows = [{ summary: { list: { rows: [['organic:r1', 'India', 1], ['organic:r2', 'Germany', 2]] } } }]; const right = 'India had {{ga4_sessions:organic:r1}} sessions of {{ga4_sessions:organic}} in total.'; assert.equal(withoutMisattribution(`India recorded {{ga4_sessions:organic}} sessions. ${right}`, rows as never), right, 'a total is never given as the figure of one row');
      assert.equal(cleanNarrative('I can’t draw a chart here, but the figures are below. Direct sessions rose.'), 'Direct sessions rose.', 'the dashboard draws the chart');
      const kept = 'Fortinet should check these pages. Users wait longer on mobile.'; assert.equal(cleanNarrative(kept), kept);
    });
    await test('two countries, and the change between two months: both countries and both months, never only the first', async () => {
      const intent = interpretQuestion('Did organic traffic from GA4 fall more in Germany or in India between October and November 2026?', { finalizedThrough: '2026-12-26' });
      assert.deepEqual(intent.filters.countries?.map(item => item.name), ['Germany', 'India']); assert.equal(intent.filters.country, null); assert.equal(intent.entity, 'country'); assert.deepEqual([intent.period.range.start, intent.period.range.end, intent.comparison.custom?.start, intent.comparison.custom?.end], ['2026-11-01', '2026-11-30', '2026-10-01', '2026-10-31']);
      const read = (text: string) => interpretQuestion(text, { finalizedThrough: '2026-12-26' }); assert.equal(read('Show clicks in Germany').filters.country?.name, 'Germany'); assert.equal(read('Show clicks in Germany').filters.countries, undefined); assert.deepEqual(read('Compare clicks in Germany, India and the United States').filters.countries?.length, 3);
      const list = read('Top 10 keywords in Germany and India'); assert.equal(list.filters.country?.name, 'Germany'); assert.match(list.sources.periodGaps.join(), /for Germany only.*India/); assert.deepEqual(read('Show clicks between October and November 2026').period.range, { start: '2026-10-01', end: '2026-11-30' }, 'without a word for change it stays one period');
      const both = await ask('Did organic traffic from GA4 fall more in Germany or in India between October and November 2026?'); assert(sent.length > 0, 'a conclusion is written'); const call = both.telemetry.toolCalls.find(item => item.name === 'ga4_report')!.input as Record<string, unknown>; assert.doesNotMatch(JSON.stringify(sent.at(-1)), /whole site total/); assert.match(JSON.stringify(sent.at(-1)), /whole-website totals are not included/); assert.deepEqual([call.countries, call.list, call.comparison_start], [['Germany', 'India'], 'countries', '2026-10-01']);
      const why = await ask('Why did our Google clicks fall in November, and which pages lost the most?'); assert.deepEqual(why.telemetry.toolCalls.map(item => item.name).sort(), ['gsc_page_performance', 'gsc_search_performance'], 'the change of the whole website as well');
      const risks = await ask('What are the biggest risks in our Ahrefs backlink profile?'); assert(sent.length > 0); assert.equal((risks.deck.answer!.match(/Referring domains: /g) ?? []).length <= 1, true, 'key figures are said once');
      const asked = await ask('Compare GSC clicks in Germany and India for November 2026'); assert.equal(asked.deck.answerKind, 'breakdown'); assert(asked.deck.context?.filters.includes('Countries: Germany, India'));
    });
    await test('a conversation across sources keeps source, figure and period right at every step', async () => {
      const steps: Answer[] = []; const next = async (question: string) => { const answer = await ask(question, steps.at(-1)); steps.push(answer); return answer; };
      const november = await next('Show GA4 organic traffic for November'); assert.equal(from(november), 'Google Analytics 4'); assert.deepEqual(november.deck.range, { from: '2026-11-01', to: '2026-11-30' });
      const december = await next('What about December?'); assert.equal(from(december), 'Google Analytics 4'); assert.deepEqual(december.deck.range, { from: '2026-12-01', to: '2026-12-26' });
      const both = await next('Compare both months'); const [now, before] = [await sessions('2026-12-01', '2026-12-26', 'Organic Search'), await sessions('2026-11-01', '2026-11-30', 'Organic Search')]; assert.deepEqual([both.deck.range.from, both.deck.comparisonRange?.from], ['2026-12-01', '2026-11-01']); assert(JSON.stringify(tables(both)).includes(n(now)) && JSON.stringify(tables(both)).includes(n(before)), JSON.stringify(tables(both)).slice(0, 600));
      const table = await next('Show this in a table'); assert.equal(from(table), 'Google Analytics 4'); assert(JSON.stringify(tables(table)).includes(n(before)), 'the comparison stays');
      const ahrefs = await next('Now show Ahrefs organic traffic'); assert.equal(from(ahrefs), 'Ahrefs'); assert.match(tables(ahrefs)[0].title, /estimated organic traffic/i);
      const estimate = await next('What about Semrush?'); assert.match(from(estimate), /^Semrush/); assert.match(estimate.deck.answer!, /33,033 organic visits/); assert.equal(sent.length, 0);
      const top = await next('Give me the top 20 keywords'); assert.match(from(top), /^Semrush/); assert.equal(tables(top)[0].rows.length, 20); assert.equal(sent.length, 0);
      const file = await next('Export this as Excel'); assert.equal(file.deck.exportReady, true); assert.equal(tables(file)[0].rows.length, 20); assert.match(from(file), /^Semrush/); assert.equal(sent.length, 0);
      const direct = await next('What about direct traffic?'); assert.equal(from(direct), 'Google Analytics 4'); assert.deepEqual(direct.deck.range, { from: '2026-12-01', to: '2026-12-26' }, 'the period under discussion, not the date of the Semrush data'); const rows = await next('Show the top 20'); assert.equal(from(rows), 'Google Analytics 4', 'the source under discussion');
    });
    await test('files are recognised in plain words, and stored lists are not mistaken for new paid data', () => {
      for (const text of ['Export this as Excel', 'Give me this as an Excel file', 'download it as csv', 'can I get this in PDF', 'put that in a spreadsheet', 'send it as powerpoint']) assert(asksForFile(text), text); for (const text of ['Show the top 20 keywords', 'pdf downloads per page', 'show powerpoint keywords', 'keywords for excel']) assert(!asksForFile(text), text);
      const paid = (text: string) => asksForPaidData(text, interpretQuestion(text, { finalizedThrough: '2026-12-26' })); assert.equal(paid('Show new Semrush keywords'), null); assert.equal(paid('Show new Ahrefs backlinks'), null); assert.equal(paid('Get new Semrush data'), 'semrush');
    });
    await test('a failed request says what happened, also when the hosting platform answers with its own page', () => {
      const page = (code: number) => `<!DOCTYPE html><title>Worker exceeded resource limits</title><span>Error ${code}</span>`;
      const limit = askFailure(503, page(1102), 'abc-MAA'); assert.match(limit.message, /processing limit/); assert.match(limit.reference!, /code 1102, request abc-MAA/); assert.match(askFailure(500, page(1101)).message, /stopped before the answer was ready/); assert.match(askFailure(504, '').title, /too long/); assert.match(askFailure(429, 'error code: 1015').message, /too many requests/i); assert.match(askFailure(401, '').message, /Sign in again/); assert.match(askFailure(502, '<html>').message, /not reachable/);
      const own = askFailure(502, JSON.stringify({ error: 'I couldn\'t reach Google Analytics 4 just now.', kind: 'data_source', suggestions: ['x', 1] })); assert.deepEqual([own.title, own.suggestions, own.reference], ['Data source not reachable', ['x'], undefined]); assert.match(own.message, /Google Analytics 4/); assert.equal(askFailure(200, '<html>').title, 'Interrupted');
    });
  } finally { ga4.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
}
void main();
