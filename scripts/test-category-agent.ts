/**
 * Offline tests for topic-aware Ask AI: the client's 14 acceptance questions, the example
 * conversation, planning by Claude, and what happens when nothing matches.
 *
 * The Search Console stand-in evaluates the real request (dates, dimensions, every filter)
 * against a small table of facts, so a missing or wrong filter produces wrong numbers here.
 * Expected values are recomputed with patterns written in this file, not with the app's rules.
 * No network and no paid requests; Claude is scripted; the budget ledger is a temporary file.
 */
import './no-local-data';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';

// "Last week", "November" and "last month" must mean the same thing on every run.
const RealDate = Date; const OFFSET = RealDate.UTC(2026, 11, 23, 12) - RealDate.now();
globalThis.Date = class extends RealDate { constructor(...args: unknown[]) { if (args.length) super(...(args as [number])); else super(RealDate.now() + OFFSET); } static now() { return RealDate.now() + OFFSET; } } as DateConstructor;

let passed = 0; const failures: string[] = [];
function assert(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
async function test(name: string, fn: () => unknown) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); } catch (error) { failures.push(name); console.log(`FAIL: ${name}: ${error instanceof Error ? error.message : error}`); }
}
const near = (a: unknown, b: number, tolerance = 0.006) => Math.abs(Number(a) - b) <= tolerance;

// ------------------------------------------------------------ facts
const SITE = 'https://www.fortinet.com';
type Fact = { q: string | null; p: string; clicks: number; impr: number; pos: number; step?: number; drift?: number };
/** Daily clicks = clicks × (100 + step × months since January 2025), so that days, months and totals add up exactly; a null query is an anonymized search. */
const FACTS: Fact[] = [
  { q: 'sase', p: '/products/sase', clicks: 9, impr: 900, pos: 6, step: -3 }, { q: 'what is sase', p: '/resources/cyberglossary/sase', clicks: 7, impr: 1500, pos: 4, step: 2, drift: -0.2 },
  { q: 'sase vendors', p: '/products/sase', clicks: 2, impr: 700, pos: 11, drift: 0.3 }, { q: 'fortisase', p: '/products/sase', clicks: 30, impr: 400, pos: 1 }, { q: 'fortinet sase', p: '/products/sase', clicks: 20, impr: 300, pos: 1 },
  { q: 'secure access service edge', p: '/resources/cyberglossary/sase', clicks: 1, impr: 650, pos: 9 }, { q: 'sase solution', p: '/solutions/enterprise-midsize-business/sase', clicks: 3, impr: 350, pos: 8, step: -2.5 },
  { q: 'single vendor sase', p: '/products/sase', clicks: 1, impr: 120, pos: 7 }, { q: 'sase architecture', p: '/resources/cyberglossary/sase', clicks: 2, impr: 260, pos: 5 }, { q: 'sase pricing', p: '/products/sase', clicks: 1, impr: 90, pos: 12 }, { q: 'sase vs ztna', p: '/resources/cyberglossary/sase-vs-ztna', clicks: 1, impr: 180, pos: 5 },
  { q: 'cloud delivered security', p: '/products/sase', clicks: 1, impr: 80, pos: 14 }, { q: null, p: '/products/sase', clicks: 6, impr: 500, pos: 5 }, { q: null, p: '/resources/cyberglossary/sase', clicks: 4, impr: 420, pos: 6 },
  { q: 'sd-wan', p: '/products/sd-wan', clicks: 8, impr: 1100, pos: 7 }, { q: 'what is sd wan', p: '/resources/cyberglossary/sd-wan-explained', clicks: 6, impr: 1300, pos: 5 }, { q: null, p: '/products/sd-wan', clicks: 5, impr: 450, pos: 6 },
  { q: 'ztna', p: '/solutions/enterprise-midsize-business/network-access/ztna', clicks: 4, impr: 800, pos: 6 }, { q: 'ztna vs vpn', p: '/resources/cyberglossary/ztna-vs-vpn', clicks: 3, impr: 500, pos: 4 },
  { q: 'firewall', p: '/resources/cyberglossary/firewall', clicks: 12, impr: 5000, pos: 5, drift: -0.5 }, { q: 'what is a firewall', p: '/resources/cyberglossary/firewall', clicks: 11, impr: 3000, pos: 3, drift: 0.4 }, { q: 'next generation firewall', p: '/products/next-generation-firewall', clicks: 5, impr: 1400, pos: 6, drift: 0.8 }, { q: 'fortinet firewall', p: '/products/next-generation-firewall', clicks: 25, impr: 800, pos: 1 }, { q: 'firewall migration tool', p: '/products/next-generation-firewall', clicks: 0, impr: 0.0001, pos: 30, drift: -4 },
  { q: 'phishing', p: '/resources/cyberglossary/phishing', clicks: 14, impr: 9000, pos: 8 }, { q: 'what is dns', p: '/resources/cyberglossary/what-is-dns', clicks: 13, impr: 7000, pos: 7 }, { q: 'cia triad', p: '/resources/cyberglossary/cia-triad', clicks: 10, impr: 2500, pos: 4 }, { q: 'osi model', p: '/resources/cyberglossary/osi-model', clicks: 9, impr: 6000, pos: 9 }, { q: null, p: '/resources/cyberglossary/phishing', clicks: 20, impr: 4000, pos: 7 },
  { q: 'fortinet', p: '/', clicks: 200, impr: 9000, pos: 1 }, { q: 'fortinet careers', p: '/corporate/careers', clicks: 40, impr: 900, pos: 1 }, { q: null, p: '/', clicks: 90, impr: 5000, pos: 3 },
];
const SEGMENTS = [{ device: 'DESKTOP', country: 'usa', share: 4 }, { device: 'DESKTOP', country: 'ind', share: 2 }, { device: 'MOBILE', country: 'usa', share: 3 }, { device: 'MOBILE', country: 'ind', share: 1 }];
let extra: Fact[] = [];

type Filter = { dimension: string; operator: string; expression: string };
type Body = { startDate: string; endDate: string; type: string; dimensions: string[]; rowLimit?: number; startRow?: number; dimensionFilterGroups?: { groupType?: string; filters: Filter[] }[] };
type Metrics = { clicks: number; impressions: number; ctr: number; position: number };
const log: Body[] = [];
const days = (start: string, end: string) => { const list: string[] = []; for (let t = RealDate.parse(start); t <= RealDate.parse(end); t += 86_400_000) list.push(new RealDate(t).toISOString().slice(0, 10)); return list; };
const monthNo = (date: string) => (Number(date.slice(0, 4)) - 2025) * 12 + Number(date.slice(5, 7)) - 1;
type Cell = { q: string | null; page: string; device: string; country: string };
function passes(filter: Filter, cell: Cell): boolean {
  const raw = filter.dimension === 'query' ? cell.q : cell[filter.dimension as 'page'];
  if (raw === null || raw === undefined) return false; // anonymized searches never match a query filter
  const re = () => { const flag = filter.expression.startsWith('(?i)'); assert(!/\(\?[=!<]/.test(filter.expression), 'RE2 has no lookaheads'); return new RegExp(filter.expression.replace(/^\(\?i\)/, ''), flag ? 'i' : ''); };
  const value = raw.toLowerCase(); const expected = filter.expression.toLowerCase();
  switch (filter.operator) { case 'includingRegex': return re().test(raw); case 'excludingRegex': return !re().test(raw); case 'contains': return value.includes(expected); case 'notContains': return !value.includes(expected); case 'equals': case undefined: return value === expected; default: throw new Error(`unsupported operator ${filter.operator}`); }
}
/** What Search Console would answer: every filter applied, then grouped. */
function aggregate(start: string, end: string, dimensions: string[], keep: (cell: Cell) => boolean): Map<string, { keys: string[] } & Metrics> {
  const buckets: { key: string; month: number; count: number }[] = [];
  for (const date of days(start, end)) { const month = monthNo(date); const last = buckets.at(-1); if (!dimensions.includes('date') && last?.month === month) last.count += 1; else buckets.push({ key: date, month, count: 1 }); }
  const groups = new Map<string, { keys: string[]; clicks: number; impressions: number; weighted: number }>();
  for (const fact of [...FACTS, ...extra]) for (const segment of SEGMENTS) {
    const cell: Cell = { q: fact.q, page: SITE + fact.p, device: segment.device, country: segment.country };
    if (!keep(cell) || (dimensions.includes('query') && fact.q === null)) continue;
    for (const { key, month, count } of buckets) {
      const factor = 100 + (fact.step ?? 0) * month; const clicks = fact.clicks * factor * segment.share * count; const impressions = fact.impr * factor * segment.share * count; const position = Math.max(1, fact.pos + (fact.drift ?? 0) * (month - 22));
      const keys = dimensions.map(name => (name === 'date' ? key : name === 'query' ? fact.q! : cell[name as 'page'])); const id = keys.join('\t');
      const group = groups.get(id) ?? { keys, clicks: 0, impressions: 0, weighted: 0 }; group.clicks += clicks; group.impressions += impressions; group.weighted += position * impressions; groups.set(id, group);
    }
  }
  return new Map([...groups].map(([id, g]) => [id, { keys: g.keys, clicks: Math.round(g.clicks), impressions: Math.round(g.impressions), ctr: g.clicks / g.impressions, position: g.weighted / g.impressions }]));
}
async function searchConsole(raw: unknown) {
  const body = raw as Body; log.push(body);
  const filters = (body.dimensionFilterGroups ?? []).flatMap(group => group.filters);
  const rows = [...aggregate(body.startDate, body.endDate, body.dimensions, cell => filters.every(filter => passes(filter, cell))).values()].sort((a, b) => (body.dimensions.includes('date') ? (a.keys[0] < b.keys[0] ? -1 : 1) : b.clicks - a.clicks));
  if (!body.dimensions.length && !rows.length) return { rows: [{ keys: [], clicks: 0, impressions: 0, ctr: 0, position: 0 }] };
  return { rows: rows.slice(body.startRow ?? 0, (body.startRow ?? 0) + (body.rowLimit ?? 25_000)) };
}

// ------------------------------------------------------------ expected values, from patterns written here
const about = { sase: /\bsase|secure access service edge|fortisase/i, saseUrl: /sase/i, sdwanUrl: /sd-?wan/i, ztna: /ztna|zero trust network access/i, glossary: /\/resources\/cyberglossary\//, firewall: /firewall/i, brand: /fort[a-z]*/i };
const NOV = ['2026-11-01', '2026-11-30'] as const; const OCT = ['2026-10-01', '2026-10-31'] as const; const YEAR = ['2025-12-01', '2026-11-30'] as const; const QUARTER = ['2026-09-01', '2026-11-30'] as const;
const total = (range: readonly [string, string], keep: (cell: Cell) => boolean) => aggregate(range[0], range[1], [], keep).get('') ?? { clicks: 0, impressions: 0, ctr: 0, position: 0 };
const ranked = (range: readonly [string, string], dimension: 'query' | 'page', keep: (cell: Cell) => boolean, by: 'clicks' | 'impressions' = 'clicks') => [...aggregate(range[0], range[1], [dimension], keep).values()].sort((a, b) => b[by] - a[by] || b.clicks - a.clicks || (a.keys[0] < b.keys[0] ? -1 : 1));

type Tool = { name: string; input: Record<string, unknown> };
type Created = Anthropic.MessageCreateParamsNonStreaming;

async function main() {
  const { answerWithClaude } = await import('../lib/anthropic-ask');
  const { GSC_AI_TOOLS, clearGscCacheForTests, setGscTransportForTests } = await import('../lib/gsc-ai-tools');
  const { getDataset } = await import('../lib/ai-dataset-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'category-agent-'));
  Object.assign(process.env, { AI_PRIMARY_PROVIDER: 'anthropic', AI_CLIENT_DATA_AUTHORIZED: 'true', AI_FALLBACK_ENABLED: 'false', ANTHROPIC_MODEL: 'claude-haiku-5-5', ANTHROPIC_BUDGET_USD: '5', ANTHROPIC_MAX_COST_PER_INTERACTION_USD: '0.02', ANTHROPIC_TESTING_CAP_USD: '0.05', ANTHROPIC_MAX_INPUT_TOKENS: '8000', ANTHROPIC_MAX_OUTPUT_TOKENS: '1500', ANTHROPIC_BUDGET_LEDGER_PATH: path.join(dir, 'ledger.json'), GSC_REPORTING_LAG_DAYS: '3', GSC_ROW_LIMIT: '25000', SEMRUSH_LIVE_ENABLED: 'false' });
  delete process.env.ANTHROPIC_API_KEY; delete process.env.VERCEL;
  globalThis.fetch = (async (input: unknown) => { throw new Error(`unexpected network request to ${String(input)}`); }) as typeof fetch;
  setGscTransportForTests(searchConsole as never);

  const projectLedger = path.join('data', 'anthropic', 'ledger.json'); const ledgerBytes = () => (fs.existsSync(projectLedger) ? fs.readFileSync(projectLedger, 'utf8') : ''); const ledgerBefore = ledgerBytes();
  const created: Created[] = []; let largest = 0; let asked = 0;
  /** One ledger per question: the simulated spend of this file would otherwise reach the testing cap. */
  const freshLedger = () => { process.env.ANTHROPIC_BUDGET_LEDGER_PATH = path.join(dir, `ledger-${asked += 1}.json`); };
  /** A scripted Claude: the given tool calls first, then the text. */
  const claude = (rounds: (Tool[] | string)[]) => {
    let round = 0;
    const message = (content: unknown[], stop: string) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 200 } }) as unknown as Anthropic.Message;
    return { messages: {
      async countTokens(body: unknown) { const tokens = Math.ceil(JSON.stringify(body).length / 3.4); largest = Math.max(largest, tokens); return { input_tokens: tokens }; },
      async create(body: Created) { created.push(JSON.parse(JSON.stringify(body))); const next = rounds[Math.min(round++, rounds.length - 1)] ?? 'Done.'; return typeof next === 'string' ? message([{ type: 'text', text: next }], 'end_turn') : message(next.map((tool, i) => ({ type: 'tool_use', id: `toolu_${round}_${i}`, name: tool.name, input: tool.input })), 'tool_use'); },
    } };
  };
  type Answer = Awaited<ReturnType<typeof answerWithClaude>>;
  const ask = async (prompt: string, options: { after?: Answer; rounds?: (Tool[] | string)[]; failAnswer?: boolean; timeline?: { start: string; end: string }; keepCache?: boolean } = {}): Promise<Answer> => {
    freshLedger(); log.length = 0; created.length = 0; if (!options.keepCache) clearGscCacheForTests();
    return answerWithClaude({ owner: 'owner-a', prompt, contextId: options.after?.contextId, timeline: options.timeline } as never, { client: claude(options.failAnswer ? [options.rounds![0]] : options.rounds ?? ['It received {{clicks:total}} clicks and {{impressions:total}} impressions.']) as never });
  };
  const slides = (a: Answer) => (a.deck.layout?.primary ?? []).map(index => a.deck.slides[index] as unknown as { type: string; title: string; columns: { key: string }[]; rows: Record<string, unknown>[]; metrics?: { label: string; value: unknown }[] });
  const table = (a: Answer) => { const found = slides(a).find(slide => slide.type === 'data_table'); assert(found, `a table is shown (${slides(a).map(s => s.type)})`); return found; };
  const filtersOf = (body: Body) => (body.dimensionFilterGroups ?? []).flatMap(group => group.filters);
  const everyRequestFiltered = (dimension: string, sample: string, other: string) => { assert(log.length, 'Search Console was asked'); for (const body of log) { const hits = filtersOf(body).filter(f => f.dimension === dimension); assert(hits.length && hits.every(f => /excluding|not/.test(f.operator) || new RegExp(f.expression.replace('(?i)', ''), 'i').test(sample)) && hits.some(f => f.operator === 'includingRegex' && !new RegExp(f.expression.replace('(?i)', ''), 'i').test(other)), `every request filters ${dimension} (${JSON.stringify(body)})`); } };
  const text = (a: Answer) => a.deck.answer ?? a.text;
  const n = (value: number) => Math.round(value).toLocaleString('en-US');
  const same = (rows: Record<string, unknown>[], key: string, expected: { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[], strip = '') => {
    assert(JSON.stringify(rows.map(r => String(r[key]).replace(SITE, ''))) === JSON.stringify(expected.map(r => r.keys[0].replace(SITE, ''))), `same rows in the same order\n  got ${rows.map(r => r[key])}\n  expected ${expected.map(r => r.keys[0])}${strip}`);
    rows.forEach((row, i) => assert(Number(row.clicks) === expected[i].clicks && Number(row.impressions) === expected[i].impressions, `figures of ${row[key]} (${row.clicks}/${row.impressions}, expected ${expected[i].clicks}/${expected[i].impressions})`));
  };
  const isSase = (c: Cell) => c.q !== null && about.sase.test(c.q); const branded = (c: Cell) => c.q !== null && about.brand.test(c.q);

  try {
    console.log('1. the acceptance questions');
    await test('1. SASE performance for last week: Google totals for SASE pages, Monday to Sunday', async () => {
      const a = await ask('Show SASE performance for last week.'); const e = total(['2026-12-14', '2026-12-20'], c => about.saseUrl.test(c.page));
      everyRequestFiltered('page', `${SITE}/products/sase`, `${SITE}/products/sd-wan`);
      assert(log.some(b => b.startDate === '2026-12-14' && b.endDate === '2026-12-20'), `week requested (${log.map(b => b.startDate + '..' + b.endDate)})`);
      assert(text(a).includes(n(e.clicks)) && slides(a).some(s => /SASE/.test(JSON.stringify(s))) && a.deck.context?.filters.some(f => /SASE/.test(f)), `SASE total ${n(e.clicks)}, labelled SASE: ${text(a)}`); assert(created.length <= 1, 'at most one paid request');
    });
    await test('2. top 10 SASE keywords by impressions', async () => {
      const a = await ask('Give me the top 10 SASE keywords by impressions.'); everyRequestFiltered('query', 'what is sase', 'sd-wan');
      same(table(a).rows, 'query', ranked(NOV, 'query', isSase, 'impressions').slice(0, 10)); assert(!created.length, 'no paid request');
    });
    await test('3. top 10 non-branded SASE keywords: branded removed before the top 10 is taken', async () => {
      const a = await ask('Give me the top 10 non-branded SASE keywords.'); const expected = ranked(NOV, 'query', c => isSase(c) && !branded(c)).slice(0, 10);
      same(table(a).rows, 'query', expected); assert(!table(a).rows.some(r => /forti/.test(String(r.query))), 'no branded keyword');
    });
    await test('4. Cyberglossary performance for November: section pages, anonymized searches included', async () => {
      const a = await ask('Show Cyberglossary performance for November.'); const e = total(NOV, c => about.glossary.test(c.page));
      everyRequestFiltered('page', `${SITE}/resources/cyberglossary/phishing`, `${SITE}/products/sase`);
      assert(text(a).includes(n(e.clicks)) && text(a).includes(n(e.impressions)), `${n(e.clicks)} clicks: ${text(a)}`);
    });
    await test('5. top 10 keywords associated with Cyberglossary pages: page filter, never keywords containing "cyberglossary"', async () => {
      const a = await ask('Top 10 keywords associated with Cyberglossary pages.');
      assert(log.every(b => filtersOf(b).some(f => f.dimension === 'page')) && log.some(b => b.dimensions.includes('query')), 'queries requested for the pages');
      same(table(a).rows, 'query', ranked(NOV, 'query', c => about.glossary.test(c.page)).slice(0, 10));
    });
    await test('6. SASE and SD-WAN for the last three months: each topic with its own filter', async () => {
      const a = await ask('Compare SASE and SD-WAN for the last three months.'); const rows = table(a).rows;
      const s = total(QUARTER, c => about.saseUrl.test(c.page)); const d = total(QUARTER, c => about.sdwanUrl.test(c.page));
      assert(log.every(b => filtersOf(b).length), 'no unfiltered request'); const json = JSON.stringify(rows);
      assert(rows.length === 2 && json.includes(String(s.clicks)) && json.includes(String(d.clicks)) && json.includes(String(s.impressions)), `${s.clicks} and ${d.clicks}: ${json}`);
    });
    await test('7. SASE pages that lost clicks compared with the previous month', async () => {
      const a = await ask('Which SASE pages lost clicks compared with the previous month?'); everyRequestFiltered('page', `${SITE}/products/sase`, `${SITE}/products/sd-wan`);
      const now = ranked(NOV, 'page', c => about.saseUrl.test(c.page)); const before = aggregate(OCT[0], OCT[1], ['page'], c => about.saseUrl.test(c.page));
      const lost = now.map(r => ({ page: r.keys[0], change: r.clicks - (before.get(r.keys[0])?.clicks ?? 0) })).filter(r => r.change < 0).sort((x, y) => x.change - y.change);
      const rows = table(a).rows; assert(lost.length > 1 && JSON.stringify(rows.map(r => String(r.page ?? r.label).replace(SITE, ''))) === JSON.stringify(lost.map(r => r.page.replace(SITE, ''))), `only losing pages, largest loss first (${JSON.stringify(rows)}) expected ${JSON.stringify(lost)}`);
      assert(rows.every((r, i) => Object.values(r).includes(lost[i].change)), 'click changes match');
    });
    await test('8. firewall keyword ranking movements: both directions, noise left out', async () => {
      const a = await ask('Show firewall keyword ranking movements.'); everyRequestFiltered('query', 'what is a firewall', 'sase');
      const tables = slides(a).filter(s => s.type === 'data_table'); assert(tables.length === 2, `up and down (${tables.map(t => t.title)})`);
      const [up, down] = tables.map(t => t.rows.map(r => String(r.query)));
      assert(up[0] === 'firewall' && down.includes('next generation firewall') && down.includes('what is a firewall') && down[0] === 'next generation firewall', `${up} | ${down}`);
      assert(![...up, ...down].includes('firewall migration tool') && !up.includes('fortinet firewall'), 'few impressions or no change: not listed');
      assert(near(tables[0].rows[0].before, 5.5, 0.06) && near(tables[0].rows[0].now, 5, 0.06) && near(tables[0].rows[0].change, 0.5, 0.06), JSON.stringify(tables[0].rows[0]));
    });
    let year!: Answer; let five!: Answer; let october!: Answer;
    await test('9. SASE performance over the last 12 months', async () => {
      year = await ask('Show SASE performance over the last 12 months.'); const rows = table(year).rows;
      everyRequestFiltered('page', `${SITE}/products/sase`, `${SITE}/products/sd-wan`); assert(rows.length === 12, `12 months (${rows.length})`);
      const august = total(['2026-08-01', '2026-08-31'], c => about.saseUrl.test(c.page)); const row = rows.find(r => /Aug/.test(String(r.period)))!;
      assert(row && Number(row.clicks) === august.clicks && Number(row.impressions) === august.impressions, `August ${JSON.stringify(row)} expected ${august.clicks}`);
      assert(rows.reduce((sum, r) => sum + Number(r.clicks), 0) === total(YEAR, c => about.saseUrl.test(c.page)).clicks, 'months add up to the year');
    });
    await test('10. "Now show only the top five keywords": still SASE, still 12 months', async () => {
      five = await ask('Now show only the top five keywords.', { after: year }); assert(log.every(b => filtersOf(b).length), 'filtered');
      const byPage = ranked(YEAR, 'query', c => about.saseUrl.test(c.page)).slice(0, 5); const byQuery = ranked(YEAR, 'query', isSase).slice(0, 5); const rows = table(five).rows;
      const pages = log.some(b => filtersOf(b).some(f => f.dimension === 'page')); same(rows, 'query', pages ? byPage : byQuery); assert(rows.length === 5, 'five');
      assert(five.deck.context?.filters.some(f => /SASE/.test(f)), `the answer says what it covers (${five.deck.context?.filters})`);
    });
    await test('11. "What about October?": same request, new period', async () => {
      october = await ask('What about October?', { after: five }); assert(log.length && log.every(b => b.startDate === OCT[0] && b.endDate === OCT[1] && filtersOf(b).length), `October requested (${JSON.stringify(log.map(b => [b.startDate, b.endDate]))})`);
      const pages = log.some(b => filtersOf(b).some(f => f.dimension === 'page')); same(table(october).rows, 'query', ranked(OCT, 'query', pages ? c => about.saseUrl.test(c.page) : isSase).slice(0, 5));
    });
    await test('12. "Compare that with ZTNA": SASE and ZTNA, still October', async () => {
      const a = await ask('Compare that with ZTNA.', { after: october }); const rows = table(a).rows; const json = JSON.stringify(rows);
      assert(log.length && log.every(b => b.startDate === OCT[0] && filtersOf(b).length), 'October, filtered'); assert(rows.length === 2 && /SASE/.test(json) && /ZTNA/.test(json), json);
      assert(log.every(b => filtersOf(b).every(f => f.dimension === 'query')) && /SASE and ZTNA keywords/.test(a.deck.context!.filters.join()), 'keywords were on screen, so keywords are compared, and the context line says so'); const z = total(OCT, c => about.ztna.test(c.q ?? '')); assert(json.includes(String(z.clicks)), `ZTNA ${z.clicks}: ${json}`);
    });
    await test('13. overall Fortinet performance: the whole property, no topic filter, same period as the conversation', async () => {
      const a = await ask('Show overall Fortinet performance.', { after: october }); assert(log.length && log.every(b => !filtersOf(b).length), 'unfiltered'); const e = total(OCT, () => true); assert(text(a).includes(n(e.clicks)), `${n(e.clicks)}: ${text(a)}`);
    });
    await test('14. an unknown category: said plainly, no figures, no overall data', async () => {
      const a = await ask('Show performance for the Quantum Bananas category.'); assert(!log.length && !created.length, 'nothing requested'); assert(/quantum bananas/i.test(text(a)) && /SASE/.test(text(a)) && !/\d{2,}/.test(text(a)), text(a)); assert(!slides(a).length, 'no table');
    });

    console.log('2. conversation');
    await test('example conversation: period, comparison, top 10, exclude branded, SD-WAN, pages that lost most', async () => {
      const a = await ask('Show SASE performance for last month.'); assert(text(a).includes(n(total(NOV, c => about.saseUrl.test(c.page)).clicks)), text(a));
      const b = await ask('Compare it with the previous month.', { after: a }); assert(log.concat().length >= 0 && JSON.stringify(b.deck).includes(String(total(OCT, c => about.saseUrl.test(c.page)).clicks)) && !JSON.stringify(b.deck).includes(String(total(OCT, () => true).clicks)), 'October SASE figures');
      const c = await ask('Show the top 10 keywords.', { after: b }); assert(table(c).rows.length === 10 && log.every(x => filtersOf(x).length), 'ten SASE keywords');
      const d = await ask('Exclude branded keywords.', { after: c }); assert(table(d).rows.length && !table(d).rows.some(r => /forti/.test(String(r.query))) && table(d).rows.some(r => /sase/.test(String(r.query))), JSON.stringify(table(d).rows.map(r => r.query)));
      const e = await ask('Compare with SD-WAN.', { after: d }); assert(/SASE and SD-WAN keywords/.test(String(e.deck.context?.filters)) && /Non-branded/i.test(String(e.deck.context?.filters)), `keywords and the non-branded filter are kept (${e.deck.context?.filters})`); { const plain = total(NOV, x => isSase(x) && !branded(x)); assert(JSON.stringify(table(e).rows).includes(String(plain.clicks)), `non-branded SASE keywords: ${plain.clicks} in ${JSON.stringify(table(e).rows)}`); }
      assert(table(e).rows.length === 2 && /SD-WAN/.test(JSON.stringify(table(e).rows)) && log.every(x => filtersOf(x).length), JSON.stringify(table(e).rows));
      const f = await ask('Which pages lost the most clicks?', { after: e }); assert(log.every(x => filtersOf(x).length) && table(f).rows.length && table(f).rows.every(r => /sase|sd-?wan/i.test(String(r.page ?? r.label))), JSON.stringify(table(f).rows));
    });
    await test('a topic compared with a period is not compared with the previous topic', async () => {
      const firewall = await ask('Show firewall performance for the last three months.'); const a = await ask('Which SASE pages lost clicks compared with the previous month?', { after: firewall });
      assert(a.deck.context?.filters.join() === 'SASE pages' && log.every(b => b.startDate === NOV[0] || b.startDate === OCT[0]) && log.some(b => b.startDate === NOV[0]) && log.some(b => b.startDate === OCT[0]), `November and October, SASE only (${a.deck.context?.filters}; ${log.map(b => b.startDate)})`);
      assert(table(a).rows.length && table(a).rows.every(r => /sase/.test(String(r.page ?? r.label))), 'SASE pages');
      const b = await ask('How is SASE doing versus last week?', { after: firewall }); assert(b.deck.context?.filters.join() === 'SASE pages', String(b.deck.context?.filters));
      const c = await ask('Compare it with SASE.', { after: firewall }); assert(/Firewall and SASE/.test(String(c.deck.context?.filters)) && log.some(x => x.startDate === QUARTER[0]), String(c.deck.context?.filters));
    });
    await test('abbreviations and literal text: "top 5 kws by imp", keywords containing "sase" by impressions', async () => {
      const a = await ask('top 5 sase kws by imp'); same(table(a).rows, 'query', ranked(NOV, 'query', isSase, 'impressions').slice(0, 5));
      const b = await ask('Top 5 keywords containing "sase" by impressions last month'); same(table(b).rows, 'query', ranked(NOV, 'query', c => !!c.q?.includes('sase'), 'impressions').slice(0, 5));
      const c = await ask("Top 3 keywords containing 'firewall' by position last month"); assert(table(c).rows[0].query === 'fortinet firewall', JSON.stringify(table(c).rows[0]));
    });
    await test('dashboard selections have no effect', async () => {
      const question = 'Show Cyberglossary performance for November.'; const a = await ask(question); const requests = JSON.stringify(log); const b = await ask(question, { timeline: { start: '2026-01-01', end: '2026-01-31' } }); assert(JSON.stringify(log) === requests && text(a) === text(b), 'same requests and answer');
      const c = await ask('Give me the top 10 SASE keywords by impressions.'); const plain = JSON.stringify(log);
      const route = fs.readFileSync('app/api/claude/ask/route.ts', 'utf8'); assert(!/timeline/.test(route) && plain.includes('2026-11-01') && c, 'the route does not accept a dashboard period');
    });
    await test('the same question again reuses the retrieved data', async () => { await ask('Show Cyberglossary performance for November.'); await ask('Show Cyberglossary performance for November.', { keepCache: true }); assert(!log.length, `${log.length} new requests`); });

    console.log('3. Claude plans what code cannot read');
    await test('words code does not know go to Claude, whose plan is used as written', async () => {
      const a = await ask('Which searches from people researching malware basics bring visitors to our glossary content?', { rounds: [[{ name: 'gsc_keyword_rankings', input: { sections: ['Cyberglossary'], query_contains: ['phishing'], limit: 5, sort_by: 'clicks', start: '2026-11-01', end: '2026-11-30' } }], 'Phishing searches lead with {{clicks:q1}} clicks.'] });
      assert(created.length >= 1 && created.length <= 2, `${created.length} requests`); const system = String(created[0].system); assert(/Cyberglossary/.test(system) && /ask one short question/i.test(system) && created[0].tools!.length >= GSC_AI_TOOLS.length, 'planning instructions, categories and tools');
      assert(!JSON.stringify(created[0].messages).includes('tool_result'), 'nothing was retrieved before Claude chose'); same(table(a).rows, 'query', ranked(NOV, 'query', c => about.glossary.test(c.page) && !!c.q?.includes('phishing')).slice(0, 5));
      assert(!log.some(b => !filtersOf(b).length), 'no whole-site request');
      const b = await ask('What about October?', { after: a }); assert(log.every(x => x.startDate === OCT[0] && filtersOf(x).some(f => f.dimension === 'page')), `follow-up keeps the plan (${JSON.stringify(log)})`); assert(table(b).rows[0].query === 'phishing', 'October row');
    });
    await test('a tool error goes back to Claude, which corrects the call', async () => {
      const a = await ask('How do threat hunters discover our sase stuff?', { rounds: [[{ name: 'gsc_keyword_rankings', input: { topics: ['SASE'], sort_by: 'nonsense' } }], [{ name: 'gsc_keyword_rankings', input: { topics: ['SASE'], sort_by: 'clicks', limit: 3 } }], 'SASE searches lead.'] });
      assert(JSON.stringify(created[1].messages).includes('is_error') && table(a).rows.length === 3, `${created.length} requests`);
    });
    await test('Claude may ask back; figures without a source are not shown', async () => {
      const a = await ask('How is the thingamajig doing for wizards?', { rounds: ['Do you mean a product page or a topic?'] }); assert(/product page or a topic/.test(text(a)) && !log.length && created.length === 1, text(a));
      const b = await ask('How is the thingamajig doing for wizards?', { rounds: ['It received 48,211 clicks.'] }); assert(!/48,211/.test(JSON.stringify(b.deck)), text(b));
    });
    await test('a failed plan is not paid for twice: code answers from the literal wording and says so', async () => {
      freshLedger(); log.length = 0; created.length = 0; clearGscCacheForTests(); let calls = 0; const failing = { messages: { async countTokens() { return { input_tokens: 2000 }; }, async create() { calls += 1; throw new Error('overloaded'); } } };
      const a = await answerWithClaude({ owner: 'owner-a', prompt: 'Show thingamajig performance for November' } as never, { client: failing as never }); assert(calls === 1, `${calls} paid attempts`); assert(!log.some(b => !filtersOf(b).length), 'no whole-site request'); assert(/thingamajig/i.test(text(a)) && !text(a).includes(n(total(NOV, () => true).clicks)), text(a));
    });
    await test('thousands of matching rows stay within the input limit, and the top 10 is exact', async () => {
      extra = Array.from({ length: 6000 }, (_, i) => ({ q: `sase question number ${i}`, p: '/products/sase', clicks: i % 977, impr: 1000 + i, pos: 5 + (i % 40) })); largest = 0;
      const a = await ask('Why are these top 10 sase keywords by impressions important for awareness?', { rounds: [[{ name: 'gsc_keyword_rankings', input: { topics: ['SASE'], sort_by: 'impressions', limit: 10 } }], 'These searches show wide interest.'] }); const expected = ranked(NOV, 'query', isSase, 'impressions').slice(0, 10); extra = [];
      same(table(a).rows, 'query', expected); assert(largest <= 8000, `${largest} tokens (estimated)`); console.log(`       largest request: about ${largest} tokens`);
    });
    await test('tool definitions cannot reach credentials or write anything', () => { const json = JSON.stringify(GSC_AI_TOOLS); assert(!/token|secret|credential|site_?url|delete|update/i.test(json) && GSC_AI_TOOLS.every(t => t.input_schema.additionalProperties === false), 'read-only, closed schemas'); });

    console.log('4. without Claude, and nothing found');
    await test('without Claude an unknown subject is matched literally and disclosed', async () => {
      process.env.AI_CLIENT_DATA_AUTHORIZED = 'false'; try {
        const a = await ask('Top 5 phishing keywords for November'); assert(!created.length && log.every(b => filtersOf(b).length) && table(a).rows.length === 1 && table(a).rows[0].query === 'phishing', JSON.stringify(table(a).rows)); assert(/not a configured category/.test(JSON.stringify(a.deck)), 'disclosed');
      } finally { process.env.AI_CLIENT_DATA_AUTHORIZED = 'true'; }
    });
    await test('a topic without data gives "no data", never whole-site figures', async () => { const a = await ask('Show CASB performance for November.'); assert(log.every(b => filtersOf(b).length) && /no data/i.test(text(a)) && !slides(a).length && !created.length, text(a)); });
    await test('brand split of a topic is labelled as observed keywords, not a page total', async () => { const a = await ask('Show non-branded SASE performance for November.'); const json = JSON.stringify(a.deck); assert(/observed keywords|anonymized/i.test(json), 'basis disclosed'); assert(log.every(b => filtersOf(b).length), 'filtered'); });
    await test('device and country are sent to Search Console for totals too', async () => { const a = await ask('Show SASE performance on mobile in India for November.'); const e = total(NOV, c => about.saseUrl.test(c.page) && c.device === 'MOBILE' && c.country === 'ind'); assert(text(a).includes(n(e.clicks)), `${n(e.clicks)}: ${text(a)}`); });
    await test('the shown result can be downloaded exactly as shown', async () => { const a = await ask('Give me the top 10 SASE keywords by impressions.'); const dataset = await getDataset(a.deck.datasets!.result[0], 'owner-a'); assert(dataset && dataset.rows.length === 10, 'ten rows'); assert(!(await getDataset(a.deck.datasets!.result[0], 'someone-else')), 'owner only'); });
    await test('statements the data cannot support are not shown, even with correct figures', async () => {
      const plan = [{ name: 'gsc_keyword_rankings', input: { topics: ['SASE'], high_impressions_low_ctr: true, limit: 5 } }, { name: 'gsc_search_performance', input: { topics: ['SASE'] } }];
      const a = await ask('Where are our opportunities for SASE?', { rounds: [plan, 'SASE pages received {{clicks:total}} clicks.\n\nKey findings:\n- {{clicks:total}} pages match both topics.\n- "sase" is the largest single driver with {{clicks:q1}} clicks.\n- This is mainly a click issue rather than a visibility issue.\n- SASE pages had {{impressions:total}} impressions.'] });
      const json = JSON.stringify([a.deck.answer, a.deck.findings, a.deck.recommendations]); assert(!/pages match both|largest single|visibility issue/.test(json) && /impressions/.test(json), json);
    });
    await test('three large results still fit the answer request, and the fallback sentence is about the totals', async () => {
      extra = Array.from({ length: 1500 }, (_, i) => ({ q: `sase question with a rather long wording number ${i}`, p: `/products/sase/a-rather-long-page-address-number-${i}`, clicks: 1 + (i % 97), impr: 1000 + i, pos: 5 + (i % 40), step: (i % 5) - 2 })); largest = 0;
      const plan = [{ name: 'gsc_search_performance', input: { topics: ['SASE'], comparison: 'previous_period' } }, { name: 'gsc_keyword_rankings', input: { topics: ['SASE'], comparison: 'previous_period', high_impressions_low_ctr: true, limit: 20 } }, { name: 'gsc_page_performance', input: { topics: ['SASE'], comparison: 'previous_period', limit: 20 } }];
      const question = 'How has SASE content performed over the last three months, and where are the opportunities?'; const a = await ask(question, { rounds: [plan, 'SASE pages received {{clicks:total}} clicks.'] }); const clicks = n(total(QUARTER, c => about.saseUrl.test(c.page)).clicks);
      assert(a.telemetry.ai === 'used' && created.length === 2 && largest <= 9000 && text(a).includes(clicks), `${a.telemetry.ai}, ${a.telemetry.countedInputTokens}`);
      const b = await ask(question, { rounds: [plan, 'x'], failAnswer: true }); extra = []; assert(/SASE pages/.test(text(b)) && !/ranks first/.test(text(b)), text(b));
    });
    await test('direction words follow the figures: a lower average position is an improvement', async () => {
      const { EvidenceRegistry, renderNarrative } = await import('../lib/ai-evidence'); const registry = new EvidenceRegistry(); const period = { start: '2026-09-01', end: '2026-11-30', label: 'Sep 1 – Nov 30, 2026' };
      const add = (key: string, family: string, unit: string, value: number) => registry.add({ key, metric: key.split(':')[0], family, unit, value, period, entity: { dimension: 'property', value: 'x', label: 'x' }, source: 'gsc' } as never);
      add('position:comparison', 'position', 'position', 9.61); add('position:total', 'position', 'position', 7.12); add('position_change:total', 'position', 'position_change', -2.49); add('clicks:comparison', 'clicks', 'count', 34858); add('clicks:total', 'clicks', 'count', 32642);
      const say = (raw: string) => renderNarrative(raw, registry, period).text;
      assert(/position improved from 9\.61 to 7\.12/.test(say('Average position worsened from {{position:comparison}} to {{position:total}}.')), say('Average position worsened from {{position:comparison}} to {{position:total}}.'));
      assert(/improved to 7\.12 from 9\.61/.test(say('Average position improved to {{position:total}} from {{position:comparison}}.')), 'right words are kept');
      assert(/Clicks fell from 34,858 to 32,642/.test(say('Clicks rose from {{clicks:comparison}} to {{clicks:total}}.')), say('Clicks rose from {{clicks:comparison}} to {{clicks:total}}.'));
      assert(/position improved/.test(say('Clicks were lower and average position worsened.')), say('Clicks were lower and average position worsened.'));
    });
    await test('a scripted client is refused when the project ledger is configured', async () => {
      const temporary = process.env.ANTHROPIC_BUDGET_LEDGER_PATH; process.env.ANTHROPIC_BUDGET_LEDGER_PATH = 'data/anthropic/ledger.json';
      try { await answerWithClaude({ owner: 'owner-a', prompt: 'Show SASE performance' } as never, { client: claude(['x']) as never }).then(() => assert(false, 'must refuse'), error => assert(/real spend ledger/.test(error.message), error.message)); } finally { process.env.ANTHROPIC_BUDGET_LEDGER_PATH = temporary; }
    });
    await test('"keywords for those declining pages": exactly the pages shown before, by code and by Claude', async () => {
      const pages = await ask('Which SASE pages lost clicks compared with the previous month?'); const shown = table(pages).rows.map(r => String(r.page)); const expected = ranked(NOV, 'query', c => shown.includes(c.page)).slice(0, 10);
      const a = await ask('Now show me only the keywords associated with those declining pages.', { after: pages }); same(table(a).rows, 'query', expected); assert(log.every(b => filtersOf(b).some(f => f.dimension === 'page')) && /pages? listed before/.test(String(a.deck.context?.filters)), String(a.deck.context?.filters));
      assert(/pages? listed before/.test(table(a).title), table(a).title);
      const c = await ask('Any gizmos in the searches leading to those pages?', { after: pages, rounds: [[{ name: 'gsc_keyword_page_performance', input: { pages: ['previous'], limit: 5 } }], 'Listed.'] }); assert(table(c).rows.length === 5 && created.length <= 2, 'keyword and page pairs, no rejected comparison');
      const d = await ask('Any gizmos in the searches leading to those pages?', { after: pages, rounds: [[{ name: 'gsc_keyword_rankings', input: { sort_by: 'nonsense' } }], 'I will retry the lookup.'] }); assert(!/retry/.test(text(d)) && log.every(b => filtersOf(b).length), text(d));
      const b = await ask('Any gizmos in the searches leading to those pages?', { after: pages, rounds: [[{ name: 'gsc_keyword_rankings', input: { pages: ['previous'], limit: 10 } }], 'Listed.'] }); same(table(b).rows, 'query', expected);
    });
    await test('opportunities: Claude chooses the evidence, "generating impressions" sorts by impressions', async () => {
      const a = await ask("How has Fortinet's SASE content performed over the last three months, and where are the biggest opportunities for improvement?", { rounds: [[{ name: 'gsc_search_performance', input: { topics: ['SASE'], comparison: 'previous_period' } }, { name: 'gsc_keyword_rankings', input: { topics: ['SASE'], position_min: 5, position_max: 20, sort_by: 'impressions', limit: 5 } }], 'Compared with June to August 2026, SASE page clicks were {{clicks_change_pct:total}}. SASE pages received {{clicks:total}} clicks.'] });
      assert(!a.telemetry.narrativeIssues.periodConflicts.length && /lower|higher/.test(text(a)) && !created[1].tools, `${a.telemetry.narrativeIssues.periodConflicts} ${text(a)}`);
      assert(created.length === 2 && log.every(b => filtersOf(b).length) && text(a).includes(n(total(QUARTER, c => about.saseUrl.test(c.page)).clicks)), text(a)); assert(slides(a).length >= 2, 'both results shown');
      const b = await ask('Find the top 10 non-branded keywords generating impressions for Cyberglossary pages last month.', { rounds: [[{ name: 'gsc_keyword_rankings', input: { sections: ['Cyberglossary'], brand: 'non_branded' } }], 'x'] }); same(table(b).rows, 'query', ranked(NOV, 'query', c => about.glossary.test(c.page) && !branded(c), 'impressions').slice(0, 10));
    });
    await test('the project ledger is untouched by these tests', () => { assert(fs.existsSync(path.join(dir, 'ledger-1.json')) && ledgerBytes() === ledgerBefore, 'temporary ledgers only'); });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`\n${passed} passed${failures.length ? `, ${failures.length} failed` : ''}`); if (failures.length) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
