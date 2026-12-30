import { logDataQuality } from '../data-quality';
import { businessPeriod, dayCount, formatRange, type Range } from '../reporting-periods';
import { metric, NO_PAGE, type PayloadMetric, type PayloadRow, type PayloadTable, type ReportPayload, type Value } from '../provider-report';
import { findCategory } from '../categories';
import { ga4PageRule } from './page-rules';
import { runGa4Reports, type Ga4Filter, type Ga4Request, type Ga4Result } from './client';
import { comparisonRange, GA4_TIME_ZONE, intervals, matchingInterval, settledThrough, validateRange, type Grain } from './periods';

/** `all` covers every channel; the traffic reports each cover one. */
export type Ga4ReportId = 'all' | 'organic' | 'direct' | 'llm' | 'conversion';
export const GA4_REPORT_IDS: readonly Ga4ReportId[] = ['all', 'organic', 'direct', 'llm', 'conversion'];
export type Ga4Filters = { channel?: string; sourceMedium?: string; country?: string; device?: 'desktop' | 'mobile' | 'tablet' | 'smart tv'; page?: string; event?: string; excludeChat?: boolean; excludePortal?: boolean;
  /** Pages of topics and website sections, or a list of pages. Set by the server only; the dashboard cannot send them. */ pageRules?: Ga4PageRule[]; pagePaths?: string[] };
export type Ga4PageRule = { label: string; include: string; exclude?: string };
export type Ga4ReportQuery = { report: Ga4ReportId; range: Range; grain: Grain; compare: 'previous' | 'year'; filters: Ga4Filters };

/** The chat window and the partner portal report into the same property from their own addresses. */
export const CHAT_HOST = 'fortinet.drift.click';
export const PORTAL_HOST = 'partnerportal.fortinet.com';
export const FILE_DOWNLOAD = 'file_download';
export const CHAT_STARTED = 'Chat Started';
const CHANNEL: Record<'organic' | 'direct' | 'llm', string> = { organic: 'Organic Search', direct: 'Direct', llm: 'AI Assistant' };
const TABLE_ROWS = 5000;

/** AI assistants by the source names GA4 records for them. A source is matched as a whole: "bardoc.co.uk" is not an assistant. */
const AI_PLATFORMS: [string, string[]][] = [
  ['ChatGPT', ['chatgpt.com', 'chatgpt', 'chat.openai.com', 'openai', 'openai.com']],
  ['Google Gemini', ['gemini.google.com', 'gemini', 'bard.google.com']],
  ['Perplexity', ['perplexity.ai', 'www.perplexity.ai', 'perplexity']],
  ['Microsoft Copilot', ['copilot.com', 'copilot.microsoft.com', 'copilot.cloud.microsoft', 'm365.cloud.microsoft', 'm365copilotapp.svc.cloud.microsoft']],
  ['Claude', ['claude.ai', 'claude']],
  ['Meta AI', ['meta.ai', 'l.meta.ai']], ['Poe', ['poe.com']], ['DeepSeek', ['chat.deepseek.com', 'deepseek.com']], ['Doubao', ['doubao.com']], ['Qwen', ['chat.qwen.ai']], ['Yuanbao', ['yuanbao.tencent.com']],
];
export function aiPlatform(sourceMedium: string): string | null {
  const source = sourceMedium.split(' / ')[0].trim().toLowerCase();
  return AI_PLATFORMS.find(([, sources]) => sources.includes(source))?.[0] ?? null;
}

const equals = (fieldName: string, value: string): Ga4Filter => ({ filter: { fieldName, stringFilter: { matchType: 'EXACT', value } } });
const oneOf = (fieldName: string, values: string[]): Ga4Filter => ({ filter: { fieldName, inListFilter: { values } } });
export const all = (...parts: (Ga4Filter | null | undefined | false | '')[]): Ga4Filter | undefined => {
  const list = parts.filter((item): item is Ga4Filter => Boolean(item));
  return list.length > 1 ? { andGroup: { expressions: list } } : list[0];
};
const pathMatches = (value: string): Ga4Filter => ({ filter: { fieldName: 'pagePath', stringFilter: { matchType: 'PARTIAL_REGEXP', value } } });
export const filterExpression = (filters: Ga4Filters) => all(
  filters.channel && equals('sessionDefaultChannelGroup', filters.channel), filters.sourceMedium && equals('sessionSourceMedium', filters.sourceMedium), filters.country && equals('country', filters.country), filters.device && equals('deviceCategory', filters.device), filters.event && equals('eventName', filters.event),
  filters.page && { filter: { fieldName: 'pagePath', stringFilter: { matchType: 'CONTAINS', value: filters.page } } },
  ...(filters.pageRules ?? []).flatMap(rule => [pathMatches(rule.include), rule.exclude ? { notExpression: pathMatches(rule.exclude) } : null]), filters.pagePaths?.length ? oneOf('pagePath', filters.pagePaths) : null,
  filters.excludeChat && { notExpression: equals('hostName', CHAT_HOST) }, filters.excludePortal && { notExpression: equals('hostName', PORTAL_HOST) },
);
function describeFilters(filters: Ga4Filters) {
  return [filters.channel && `channel ${filters.channel}`, filters.country, filters.device && `${filters.device} devices`, filters.sourceMedium && `source / medium ${filters.sourceMedium}`, filters.page && `sessions that include a page address containing \u201c${filters.page}\u201d`, filters.pageRules?.length && `sessions that include ${filters.pageRules.map(rule => rule.label).join(' and ')}`, filters.pagePaths?.length && `sessions that include one of ${filters.pagePaths.length} pages`, filters.event && `event ${filters.event}`, filters.excludeChat && 'chat window excluded', filters.excludePortal && 'partner portal excluded'].filter(Boolean).join(', ');
}

const TRAFFIC = ['sessions', 'totalUsers', 'activeUsers', 'engagedSessions', 'engagementRate'];
const trafficMetrics = (sessions: string): PayloadMetric[] => [
  metric('ga4-sessions', sessions, 0), metric('ga4-users', 'Total Users', 1, 'count', { description: 'People who triggered any event. Users of several days or pages are counted once, so users cannot be added up.' }), metric('ga4-active-users', 'Active Users', 4, 'count', { description: 'People with an engaged session or their first visit.' }),
  metric('ga4-engaged', 'Engaged Sessions', 2, 'count', { description: 'Sessions longer than 10 seconds, with a key event, or with two or more page views.' }), metric('ga4-engagement', 'Engagement Rate', 3, 'percent', { description: 'Engaged sessions as a share of sessions.' }),
];
const KPI = { overall: 'GA4 sessions of every channel in the selected period.', organic: 'GA4 sessions of the Organic Search channel. Not Search Console clicks.', direct: 'GA4 sessions of the Direct channel: GA4 does not know where these visits came from.' };
/**
 * Website sections of the Organic Traffic report, by the page rules of the client profile (config/clients),
 * which Search Console, Ahrefs and Ask AI use too. A figure without an approved definition or without the
 * data for it is left out: GA4 has no search queries (branded and non-branded), and no rule exists for
 * international pages, for direct traffic without email and live chat, or for "valid" direct traffic.
 */
const SECTION_KPIS = [['cyberglossary', 'Cyberglossary'], ['products', 'Products'], ['blog', 'Blog']] as const;
const PAGE_VIEWS = metric('ga4-views', 'Page Views', 5, 'count', { description: 'Page views that the website reported to GA4. Many pages do not send them, so the number is lower than the pages people really saw.' });
const percentAt = (names: string[], row: number[] | undefined): Value[] => names.map((name, index) => { const value = row?.[index]; return value === undefined || !Number.isFinite(value) ? null : /Rate$/.test(name) ? value * 100 : value; });
const dates = (range: Range, name?: string) => ({ startDate: range.start, endDate: range.end, ...(name ? { name } : {}) });
const dayOf = (value: string) => `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;

/** A group of metrics that GA4 can answer in one request; event counts need their own filter. */
type MetricGroup = { metrics: string[]; filter?: Ga4Filter };

/**
 * Totals and points over time. Totals are asked for without any breakdown. Weeks and longer intervals
 * are asked for one by one, because users and rates cannot be added up from days.
 */
function seriesRequests(groups: MetricGroup[], range: Range, comparison: Range, grain: Grain) {
  const spans = intervals(range, grain); const pairs = spans.map(span => ({ span, prior: matchingInterval(span, range, comparison) }));
  const requests: Ga4Request[] = []; const readers: ((results: Ga4Result[]) => { key: string; values: Value[] }[])[] = [];
  groups.forEach(group => {
    const add = (request: Ga4Request, read: (result: Ga4Result) => { key: string; values: Value[] }[]) => { const at = requests.length; requests.push(request); readers.push(results => read(results[at])); };
    add({ dateRanges: [dates(range, 'now'), dates(comparison, 'before')], metrics: group.metrics, filter: group.filter }, result => ['now', 'before'].map(name => ({ key: `total|${name}`, values: percentAt(group.metrics, result.rows.find(row => row.dimensions[0] === name)?.metrics) })));
    if (grain === 'Daily') for (const [name, period] of [['now', range], ['before', comparison]] as const) add({ dateRanges: [dates(period)], dimensions: ['date'], metrics: group.metrics, filter: group.filter, orderBy: { dimension: 'date' }, maxRows: 1200 }, result => result.rows.map(row => ({ key: `${name}|${dayOf(row.dimensions[0])}`, values: percentAt(group.metrics, row.metrics) })));
    else {
      const wanted = pairs.flatMap((pair, index) => [{ name: `now|${index}`, range: pair.span }, ...(pair.prior ? [{ name: `before|${index}`, range: pair.prior }] : [])]);
      for (let i = 0; i < wanted.length; i += 4) { const part = wanted.slice(i, i + 4); add({ dateRanges: part.map((item, index) => dates(item.range, `r${index}`)), metrics: group.metrics, filter: group.filter }, result => part.map((item, index) => ({ key: item.name, values: percentAt(group.metrics, result.rows.find(row => row.dimensions[0] === `r${index}`)?.metrics) }))); }
    }
  });
  const perGroup = requests.length / groups.length;
  return {
    requests,
    read(results: Ga4Result[]) {
      const found = groups.map((_, group) => new Map(readers.slice(group * perGroup, (group + 1) * perGroup).flatMap(read => read(results)).map(item => [item.key, item.values])));
      // GA4 leaves out rows in which every figure is zero. Without sessions there is no engagement rate, so that stays unknown.
      const line = (key: string, answered = true): Value[] => groups.flatMap((group, index) => { const values = found[index].get(key); return group.metrics.map((name, i) => values?.[i] ?? (answered && name !== 'engagementRate' ? 0 : null)); });
      return {
        totals: line('total|now'), previous: line('total|before'),
        now: spans.map((span, index) => ({ date: span.start, values: line(grain === 'Daily' ? `now|${span.start}` : `now|${index}`) })),
        before: pairs.map((pair, index) => ({ date: pair.prior?.start ?? pair.span.start, values: line(grain === 'Daily' ? `before|${pair.prior?.start}` : `before|${index}`, Boolean(pair.prior)) })),
      };
    },
  };
}

const compactNumber = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 0 });
const change = (now: Value, before: Value) => now === null || !before ? null : (now - before) / before * 100;
const inWords = (now: Value, before: Value, label: string) => { const pct = change(now, before); return pct === null ? `${compactNumber(now ?? 0)}` : `${compactNumber(now ?? 0)}, ${Math.abs(pct) < 0.05 ? 'unchanged from' : `${pct > 0 ? 'up' : 'down'} ${Math.abs(pct).toFixed(1)}% from ${compactNumber(before!)} in`} ${label}`; };
const title = (text: string) => text.replace(/^./, letter => letter.toUpperCase());

function toTable(result: Ga4Result, table: Omit<PayloadTable, 'rows'>, names: string[], row: (dimensions: string[]) => Omit<PayloadRow, 'values'>): PayloadTable {
  return { ...table, ...(result.truncated ? { note: `Showing ${compactNumber(result.rows.length)} of ${compactNumber(result.rowCount)} records, highest first. The key metrics cover all of them.` } : {}), rows: result.rows.map(item => ({ ...row(item.dimensions), values: percentAt(names, item.metrics) })) };
}

export async function buildGa4Report(query: Ga4ReportQuery): Promise<ReportPayload> {
  const problem = validateRange(query.range); if (problem) throw new RangeError(problem);
  if (query.grain !== 'Daily' && intervals(query.range, query.grain).length > 60) throw new RangeError('This period has too many weeks. Choose months instead.');
  const comparison = comparisonRange(query.range, query.compare); const previousLabel = businessPeriod(comparison);
  const report = await (query.report === 'conversion' ? conversionReport(query, comparison, previousLabel) : trafficReport({ ...query, report: query.report }, comparison, previousLabel));
  logDataQuality(`ga4/${query.report} ${query.range.start} to ${query.range.end}`, report.flags ?? []);
  return report;
}

/** Remarks every GA4 report shares: processing, privacy thresholds, sampling, combined values. */
const unevenPeriods = (query: Ga4ReportQuery, comparison: Range) => dayCount(comparison) === dayCount(query.range) ? [] : [`The selected period has ${dayCount(query.range)} days and the comparison period ${dayCount(comparison)}.`];
const provisionalText = (query: Ga4ReportQuery) => { const settled = settledThrough(); return query.range.end > settled ? `Figures for the days after ${formatRange({ start: settled, end: settled })} can still change while Google processes them.` : undefined; };
const status = (query: Ga4ReportQuery) => ({ origin: 'live' as const, fetchedAt: new Date().toISOString(), provisional: provisionalText(query) });
/** For the server log. */
const commonFlags = (results: Ga4Result[]) => [
  ...(results.some(result => result.sampled) ? ['Estimated from a sample'] : []), ...(results.some(result => result.thresholded) ? ['Privacy threshold applied'] : []), ...(results.some(result => result.otherRow) ? ['Rare values combined in (other)'] : []),
  ...results.filter(result => result.truncated).map(result => `List cut at ${result.rows.length} of ${result.rowCount} rows`),
];
function commonNotices(query: Ga4ReportQuery, results: Ga4Result[]) {
  const notices: string[] = []; const provisional = provisionalText(query);
  if (provisional) notices.push(provisional);
  if (results.some(result => result.thresholded)) notices.push('Google leaves out some rows to protect the privacy of small groups.');
  if (results.some(result => result.sampled)) notices.push('Google estimated these figures from a part of the data.');
  if (results.some(result => result.otherRow)) notices.push('Less common values are combined in a row named \u201c(other)\u201d.');
  return notices;
}
const disclaimer = (query: Ga4ReportQuery, extra: string) => [`Google Analytics 4 \u00b7 measured sessions, not Search Console clicks`, `days in the property\u2019s time zone (${GA4_TIME_ZONE.replace('_', ' ')})`, extra, describeFilters(query.filters) && `filters: ${describeFilters(query.filters)}`].filter(Boolean).join(' \u00b7 ');

async function trafficReport(query: Ga4ReportQuery & { report: 'all' | 'organic' | 'direct' | 'llm' }, comparison: Range, previousLabel: string): Promise<ReportPayload> {
  // A channel report is always limited to its own channel. Without one, the totals are those of the whole property.
  const everything = query.report === 'all'; const channel = query.report === 'all' ? query.filters.channel : CHANNEL[query.report]; const others = { ...query.filters, channel: undefined }; const filter = filterExpression({ ...others, channel }); const heading = (text: string) => (channel ? `${channel} ${text}` : text.replace(/^./, letter => letter.toUpperCase()));
  const sessionsLabel = { all: 'Sessions', organic: 'Organic Search Sessions', direct: 'Direct Sessions', llm: 'AI Assistant Sessions' }[query.report];
  const period = [dates(query.range)]; const orderBy = { metric: 'sessions', desc: true };
  // Limited to some pages or to one source, the report is no longer about the whole website, so its wider figures are left out.
  const kpis = query.report === 'organic' || query.report === 'direct'; const byPage = Boolean(others.page || others.pageRules?.length || others.pagePaths?.length);
  const sections = query.report === 'organic' && !byPage ? SECTION_KPIS.flatMap(([id, name]) => { const found = findCategory(id); return found ? [{ id, name, rule: ga4PageRule([found], found.name) }] : []; }) : []; const overall = kpis && !byPage && !others.sourceMedium;
  const extra: { metric: PayloadMetric; filter: Ga4Filter | undefined }[] = [
    ...(overall ? [{ metric: metric('ga4-overall', 'Overall Traffic', 6, 'count', { spoken: 'Sessions of All Channels', description: KPI.overall }), filter: filterExpression(others) }] : []),
    ...sections.map((item, index) => ({ metric: metric(`ga4-${item.id}`, `${item.name} Organic Traffic`, [3, 2, 4][index], 'count', { spoken: `Organic Sessions With ${item.name} Pages`, description: `Organic Search sessions that include at least one page under ${findCategory(item.id)!.paths.join(', ')}, in any language version. A session can include several sections, so sections cannot be added up.` }), filter: filterExpression({ ...others, channel, pageRules: [item.rule] }) })),
  ];
  const series = seriesRequests([{ metrics: everything ? [...TRAFFIC, 'screenPageViews'] : TRAFFIC, filter }, ...extra.map(item => ({ metrics: ['sessions'], filter: item.filter }))], query.range, comparison, query.grain);
  const breakdown = (dimensions: string[], metrics: string[], extra: Partial<Ga4Request> = {}): Ga4Request => ({ dateRanges: period, dimensions, metrics, filter, orderBy, maxRows: TABLE_ROWS, ...extra });
  const COLUMNS = ['sessions', 'totalUsers', 'engagedSessions', 'engagementRate'];
  const columns = [metric('t-sessions', 'Sessions', 0), metric('t-users', 'Total Users', 1), metric('t-engaged', 'Engaged Sessions', 2), metric('t-rate', 'Engagement Rate', 3, 'percent')];
  // GA4 only knows a landing page when the page sends a page_view. The page where a session started is recorded for nearly all sessions.
  const requests = { source: breakdown(['sessionSourceMedium'], COLUMNS), landing: breakdown(['landingPage'], COLUMNS), started: breakdown(['pagePath'], ['sessions', 'totalUsers'], { filter: all(filter, equals('eventName', 'session_start')) }), device: breakdown(['deviceCategory'], COLUMNS), country: breakdown(['country'], COLUMNS), ...(everything ? { channel: breakdown(['sessionDefaultChannelGroup'], COLUMNS) } : {}), ...(query.report === 'llm' ? { outside: breakdown(['sessionSourceMedium', 'sessionDefaultChannelGroup'], COLUMNS, { filter: all(filterExpression(others), { notExpression: equals('sessionDefaultChannelGroup', CHANNEL.llm) }, oneOf('sessionSource', AI_PLATFORMS.flatMap(([, sources]) => sources))) }) } : {}) };
  const names = Object.keys(requests); const results = await runGa4Reports([...series.requests, ...Object.values(requests)]);
  const data = series.read(results); const by = (name: string) => results[series.requests.length + names.indexOf(name)];
  // Overall and channel sessions first, then the sections. Engagement stays in the table over time and in Ask AI, without a card.
  const own = trafficMetrics(sessionsLabel); const base = own.length + (everything ? 1 : 0); const at = overall ? 1 : 0;
  const listed = kpis ? [...(overall ? [{ item: extra[0].metric, index: base }] : []), { item: { ...own[0], label: query.report === 'organic' ? 'Organic Traffic' : 'Direct Traffic', spoken: sessionsLabel, description: KPI[query.report as 'organic' | 'direct'] }, index: 0 }, ...extra.slice(at).map((entry, index) => ({ item: entry.metric, index: base + at + index })), ...own.slice(1).map((item, index) => ({ item: { ...item, shownIn: 'table' as const }, index: index + 1 }))] : [...own, ...(everything ? [PAGE_VIEWS] : [])].map((item, index) => ({ item, index }));
  const arrange = (values: Value[]) => listed.map(entry => values[entry.index]); const points = (list: typeof data.now) => list.map(point => ({ date: point.date, values: arrange(point.values) }));
  const [sessions, , , , rate] = data.totals; const [sessionsBefore, , , , rateBefore] = data.previous;

  const unnamed = (path: string) => path === '' || path === '(not set)'; const page = (path: string) => ({ name: unnamed(path) ? NO_PAGE : path });
  /** Real pages first; the sessions without one stay in the list, at its end. */
  const pagesFirst = (table: PayloadTable): PayloadTable => ({ ...table, rows: [...table.rows.filter(row => row.name !== NO_PAGE), ...table.rows.filter(row => row.name === NO_PAGE)] });
  const landing = by('landing'); const started = by('started'); const sources = by('source');
  const unset = landing.rows.filter(row => unnamed(row.dimensions[0])).reduce((sum, row) => sum + row.metrics[0], 0); const unsetShare = sessions ? unset / sessions * 100 : 0;
  const tables: PayloadTable[] = [];
  if (query.report === 'llm') {
    const platforms = new Map<string, [number, number]>();
    for (const row of sources.rows) { const name = aiPlatform(row.dimensions[0]) ?? row.dimensions[0].split(' / ')[0]; const sum = platforms.get(name) ?? [0, 0]; platforms.set(name, [sum[0] + row.metrics[0], sum[1] + row.metrics[2]]); }
    tables.push({ tab: 'AI platforms', title: 'AI Assistant sessions by platform', nameLabel: 'Platform', metrics: [columns[0], columns[2], columns[3]], rows: [...platforms].sort((a, b) => b[1][0] - a[1][0]).map(([name, [count, engaged]]) => ({ name, values: [count, engaged, count ? engaged / count * 100 : null] })) });
  }
  if (everything) tables.push(toTable(by('channel'), { tab: 'Channels', title: 'Sessions by traffic channel', nameLabel: 'Channel', metrics: columns }, COLUMNS, ([name]) => ({ name })));
  if (query.report !== 'direct') tables.push(toTable(sources, { tab: 'Sources', title: heading('sessions by source and medium'), nameLabel: 'Source / medium', metrics: columns }, COLUMNS, ([name]) => ({ name })));
  tables.push(pagesFirst(toTable(started, { tab: 'Session-start pages', title: 'Pages where sessions started (session_start event)', nameLabel: 'Page', metrics: columns.slice(0, 2) }, ['sessions', 'totalUsers'], ([path]) => page(path))));
  const landingTable = pagesFirst(toTable(landing, { tab: 'Landing pages', title: 'GA4 landing pages', nameLabel: 'Landing page', metrics: columns }, COLUMNS, ([path]) => page(path))); const known = 100 - unsetShare;
  tables.push({ ...landingTable, ...(unsetShare >= 5 ? { note: [`Landing pages are available for ${known < 1 ? 'less than 1' : known.toFixed(0)}% of these sessions. The Session-start pages table shows where visits began.`, landingTable.note].filter(Boolean).join(' ') } : {}) });
  tables.push(toTable(by('device'), { tab: 'Devices', title: heading('sessions by device'), nameLabel: 'Device', metrics: columns }, COLUMNS, ([name]) => ({ name: title(name) })));
  tables.push(toTable(by('country'), { tab: 'Countries', title: heading('sessions by country'), nameLabel: 'Country', metrics: columns }, COLUMNS, ([name]) => ({ name })));
  const outside = query.report === 'llm' ? by('outside') : null; const outsideSessions = outside?.rows.reduce((sum, row) => sum + row.metrics[0], 0) ?? 0;
  if (outside?.rows.length) tables.push(toTable(outside, { tab: 'AI sources in other channels', title: 'AI-related sources that GA4 assigns to other channels', nameLabel: 'Source / medium', noteLabel: 'GA4 channel', metrics: columns }, COLUMNS, ([name, group]) => ({ name, note: group })));

  const notices = commonNotices(query, results); const flags = commonFlags(results);
  if (everything && !channel) notices.push('These figures cover visits from every channel, not only from search. For visits from search engines, open Organic Traffic.');
  if (unsetShare >= 5) flags.push(`No landing page for ${unsetShare.toFixed(0)}% of sessions`);

  const best = started.rows.find(row => !unnamed(row.dimensions[0])); const device = by('device').rows[0]; const country = by('country').rows[0];
  const share = (value: number) => sessions ? `${(value / sessions * 100).toFixed(0)}%` : '0%';
  const insights = [
    { title: 'Sessions', text: `${sessionsLabel}: ${inWords(sessions, sessionsBefore, previousLabel)}. The engagement rate was ${rate === null ? 'not available' : `${rate.toFixed(1)}%${rateBefore === null ? '' : `, compared with ${rateBefore.toFixed(1)}%`}`}.` },
    ...(everything && by('channel').rows.length > 1 ? [{ title: 'Channels', text: `${by('channel').rows.slice(0, 3).map(row => `${row.dimensions[0]} ${share(row.metrics[0])}`).join(', ')} of sessions.` }] : []),
    ...(best && device && country ? [{ title: 'Where visits come from', text: `The most common starting page was ${best.dimensions[0]} (${share(best.metrics[0])} of sessions). ${title(device.dimensions[0])} accounts for ${share(device.metrics[0])} and ${country.dimensions[0]} for ${share(country.metrics[0])} of sessions.` }] : []),
    ...(query.report === 'llm' ? [{ title: 'What counts as AI Assistant traffic', text: `The key metrics use GA4\u2019s own AI Assistant channel.${outsideSessions ? ` GA4 assigned another ${compactNumber(outsideSessions)} sessions from AI-related sources to other channels, such as Referral. They are listed separately and not added.` : ''}` }] : []),
    ...(query.report === 'direct' ? [{ title: 'What Direct includes', text: 'GA4 uses Direct when it has no information about where a visit came from. Besides typed addresses and bookmarks, this includes links in apps and documents.' }] : []),
    ...(unsetShare >= 5 ? [{ title: 'Recommendation: record landing pages', text: 'Recording a page view on every page of the website would show the landing page of all sessions.' }] : []),
  ];
  return {
    source: 'GA4', kind: 'Traffic', subject: { all: 'Website Traffic', organic: 'Organic Traffic', direct: 'Direct Traffic', llm: 'LLM Traffic' }[query.report], context: channel || !everything ? 'measured by Google Analytics 4' : 'all channels, measured by Google Analytics 4', period: query.range, previousLabel, metrics: listed.map(entry => entry.item), totals: arrange(data.totals), previous: arrange(data.previous), now: points(data.now), before: points(data.before), tables, shareUnit: 'Sessions', insights, notices: [...notices, ...unevenPeriods(query, comparison)],
    disclaimer: disclaimer(query, everything ? (channel ? '' : 'all channels') : `channel: ${channel}`), ...status(query), flags,
  };
}

async function conversionReport(query: Ga4ReportQuery, comparison: Range, previousLabel: string): Promise<ReportPayload> {
  // The event filter narrows key events and the event table; downloads and chats are events themselves.
  const base = filterExpression(query.filters); const everyEvent = filterExpression({ ...query.filters, event: undefined }); const period = [dates(query.range)];
  const event = (name: string): MetricGroup => ({ metrics: ['eventCount'], filter: all(everyEvent, equals('eventName', name)) });
  const series = seriesRequests([{ metrics: ['keyEvents', 'sessionKeyEventRate'], filter: base }, event(FILE_DOWNLOAD), event(CHAT_STARTED)], query.range, comparison, query.grain);
  const results = await runGa4Reports([...series.requests,
    { dateRanges: period, dimensions: ['eventName'], metrics: ['eventCount', 'totalUsers', 'keyEvents'], filter: base, orderBy: { metric: 'eventCount', desc: true }, maxRows: TABLE_ROWS },
    { dateRanges: period, dimensions: ['sessionDefaultChannelGroup'], metrics: ['sessions', 'keyEvents'], filter: everyEvent, orderBy: { metric: 'sessions', desc: true }, maxRows: 100 },
    { dateRanges: period, dimensions: ['sessionDefaultChannelGroup', 'eventName'], metrics: ['eventCount'], filter: all(everyEvent, oneOf('eventName', [FILE_DOWNLOAD, CHAT_STARTED])), maxRows: 500 }]);
  const data = series.read(results); const [events, channels, channelEvents] = results.slice(series.requests.length);
  const counted = (channel: string, name: string) => channelEvents.rows.find(row => row.dimensions[0] === channel && row.dimensions[1] === name)?.metrics[0] ?? 0;
  const [keyEvents, , downloads, chats] = data.totals; const [keyBefore, , downloadsBefore, chatsBefore] = data.previous;
  const keyNames = events.rows.filter(row => row.metrics[2] > 0).map(row => row.dimensions[0]);
  const notices = commonNotices(query, results); const flags = [...commonFlags(results), ...(keyEvents ? [] : ['No key events recorded'])];
  if (!keyEvents) notices.push('Key events are the events marked as conversions in GA4. This period has none.');
  notices.push(keyNames.length ? `Marked as key events in GA4: ${keyNames.slice(0, 6).join(', ')}. Other events are activity, not conversions.` : 'File downloads and started chats are tracked as activity, not as conversions.');
  const top = channels.rows.map(row => ({ name: row.dimensions[0], chats: counted(row.dimensions[0], CHAT_STARTED), downloads: counted(row.dimensions[0], FILE_DOWNLOAD) }));
  const most = (key: 'chats' | 'downloads') => [...top].sort((a, b) => b[key] - a[key])[0];
  return {
    source: 'GA4', kind: 'Traffic', subject: 'Conversion', context: 'measured by Google Analytics 4', period: query.range, previousLabel,
    metrics: [metric('ga4-key-events', 'Key Events', 0, 'count', { description: 'Events marked as key events in the GA4 property.' }), metric('ga4-key-rate', 'Session Key Event Rate', 3, 'percent', { description: 'Share of sessions with at least one key event.' }), metric('ga4-downloads', 'File Downloads', 1, 'count', { description: `${FILE_DOWNLOAD} events. Not a conversion unless GA4 marks it as a key event.` }), metric('ga4-chats', 'Chats Started', 2, 'count', { description: `${CHAT_STARTED} events. Not a conversion unless GA4 marks it as a key event.` })],
    ...data,
    tables: [
      { tab: 'Events', title: 'Event performance', nameLabel: 'Event', ...(events.truncated ? { note: `Showing ${compactNumber(events.rows.length)} of ${compactNumber(events.rowCount)} records, highest first.` } : {}), metrics: [metric('e-count', 'Event Count', 0), metric('e-users', 'Total Users', 1), metric('e-key', 'Key Events', 3)], rows: events.rows.map(row => ({ name: row.dimensions[0], values: row.metrics })) },
      { tab: 'Channels', title: 'Event performance by channel', nameLabel: 'Channel', metrics: [metric('c-sessions', 'Sessions', 0), metric('c-key', 'Key Events', 3), metric('c-downloads', 'File Downloads', 1), metric('c-chats', 'Chats Started', 2)], rows: channels.rows.map(row => ({ name: row.dimensions[0], values: [...row.metrics, counted(row.dimensions[0], FILE_DOWNLOAD), counted(row.dimensions[0], CHAT_STARTED)] })) },
    ],
    insights: [
      { title: 'Key events', text: keyEvents ? `Key events: ${inWords(keyEvents, keyBefore, previousLabel)}.` : 'No key events were recorded in this period. File downloads and started chats show the tracked activity.' },
      { title: 'File downloads and chats', text: `File downloads: ${inWords(downloads, downloadsBefore, previousLabel)}. Chats started: ${inWords(chats, chatsBefore, previousLabel)}.${most('downloads')?.downloads ? ` ${most('downloads').name} brought the most downloads` : ''}${most('downloads')?.downloads && most('chats')?.chats ? ` and ${most('chats').name} the most chats.` : most('downloads')?.downloads ? '.' : ''}` },
      ...(keyEvents ? [] : [{ title: 'Recommendation: agree on conversions', text: 'Marking the actions that count as conversions as key events in GA4 adds them to this report from that day on.' }]),
    ],
    notices: [...notices, ...unevenPeriods(query, comparison)], disclaimer: disclaimer(query, 'event counts are activity, not conversions'), ...status(query), flags,
  };
}
