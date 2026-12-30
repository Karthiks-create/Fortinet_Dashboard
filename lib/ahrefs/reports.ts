import { categoriesOf, categoryRule, findCategory, ruleMatcher } from '../categories';
import { approvedPrimaryKeywords } from '../client-config';
import { countryName } from '../country-names';
import { logDataQuality } from '../data-quality';
import { COLORS, metric, type PayloadBand, type PayloadMetric, type PayloadRow, type PayloadTable, type ReportPayload, type ReportUnavailable, type Value } from '../provider-report';
import type { DataOrigin } from '../data-status';
import { countPositions, exclusiveFromCumulative, FIRST_THREE, RANK_GROUPS, TOP_100_GROUPS } from '../ranking-metrics';
import { formatRange, type Range } from '../reporting-periods';
import { ahrefsData, usesCompetition, usesPositions, wasMeasured, withLiveCompetition, withLivePositions, type AhrefsData, type Competition, type Device, type Purchased, type RankRow, type ShareRow, type Snapshot } from './datasets';

/**
 * Ahrefs reports for the existing report pages.
 *
 * Two kinds of data stay apart: the keywords this project tracks (Rank Tracker, one best placement per
 * keyword on a measuring day) and everything Ahrefs has discovered itself (Site Explorer estimates).
 * An AI Overview placement is not an organic ranking, and both are counted separately.
 */
export const AHREFS_REPORT_IDS = ['overall', 'primary', 'cyber', 'cyber-primary', 'cyber-category', 'insights', 'aio', 'aio-competitions', 'share-of-voice', 'citation', 'backlinks', 'organic-estimate', 'search', 'new-content'] as const;
export type AhrefsReportId = typeof AHREFS_REPORT_IDS[number];
export type AhrefsReportQuery = { report: AhrefsReportId; range: Range; device: Device; /** Topic of the Cyberglossary category report. */ category?: string; /** Ask for free positions again. Never renews paid data. */ refresh?: boolean; /** Only these tracked keywords, for questions about a topic, a page or a word. */ filter?: { label: string; on: 'keywords' | 'pages'; keep: (row: RankRow) => boolean } };

export type Placement = 'ai' | 'organic' | 'other' | 'none';
export const placement = (row: RankRow): Placement => row.position === null ? 'none' : row.kind === 'ai_overview' ? 'ai' : row.kind === 'organic' ? 'organic' : 'other';
export const PLACEMENT: Record<Placement, string> = { ai: 'AI Overview', organic: 'Organic result', other: 'Other result', none: 'Not found' };
const day = (date: string) => formatRange({ start: date, end: date });
const count = (value: number) => value.toLocaleString('en-US'); const plural = (value: number, word: string) => `${count(value)} ${word}${value === 1 ? '' : 's'}`;
const organic = (rows: RankRow[], from: number, to: number) => rows.filter(row => placement(row) === 'organic' && row.position! >= from && row.position! <= to).length;
const placed = (rows: RankRow[], kind: Placement) => rows.filter(row => placement(row) === kind).length;
const usable = (snapshot: Snapshot) => snapshot.rows.some(row => row.position !== null);

/** The measurement a period asks for: the latest one up to its end, otherwise the first one after it. */
function choose<T extends { date: string }>(items: T[], end: string): { item: T; after: boolean } | null {
  const until = items.filter(item => item.date <= end); return until.length ? { item: until.at(-1)!, after: false } : items.length ? { item: items[0], after: true } : null;
}
type Selection = { chosen: Snapshot; earlier: Snapshot | null; history: Snapshot[]; notices: string[] };
function select(data: AhrefsData, query: AhrefsReportQuery): Selection | null {
  const all = data.snapshots.filter(item => item.device === query.device); const good = all.filter(usable); const found = choose(good, query.range.end); if (!found) return null;
  const { item: chosen, after } = found; data.used?.push({ at: chosen.retrievedAt, ...(chosen.live ? { live: chosen.reused ? 'cache' as const : 'live' as const } : {}) }); const before = good.filter(item => item.date < chosen.date); const earlier = before.filter(item => item.date < query.range.start).at(-1) ?? before.at(-1) ?? null;
  const notices: string[] = []; const measured = chosen.rows.map(row => row.measured).filter((date): date is string => Boolean(date)).sort();
  if (after) notices.push(`Rankings are available from ${day(chosen.date)}. That first measurement is shown.`);
  if (measured.length) notices.push(measured[0] === measured.at(-1) ? `Positions for ${day(chosen.date)} were measured on ${day(measured[0])}.` : `Positions for ${day(chosen.date)} were measured between ${formatRange({ start: measured[0], end: measured.at(-1)! })}.`);
  // A date without any position is not a loss of all rankings, so it is left out.
  const empty = all.filter(item => !usable(item)); const later = empty.filter(item => item.date > good[0].date); if (empty.length > later.length && !after) notices.push(`Rankings are available from ${day(good[0].date)}.`); if (later.length) notices.push(`No measurement is available for ${later.map(item => day(item.date)).join(', ')}.`);
  return { chosen, earlier, history: good.filter(item => item.date <= chosen.date), notices };
}

const UNKNOWN_ORGANIC = 'Ahrefs gives one best placement per keyword. When that is an AI Overview, the page\u2019s position in the standard results is not known, so organic counts are minimums.';
const RANK_METRICS: PayloadMetric[] = [
  metric('ah-tracked', 'Keywords Tracked', 1), metric('ah-ai', 'AI Overview Placements', 3, 'count', { description: 'Keywords for which the best placement is inside Google\u2019s AI Overview.' }),
  ...TOP_100_GROUPS.map((group, index) => ({ ...metric(`ah-organic-${group.range}`, `Organic ${group.label}`, 0, 'count', { description: `Tracked keywords whose best placement is a standard result in ${group.label.toLowerCase()}. Each keyword is counted in one group only.`, ...(index > 1 ? { neutral: true } : {}) }), color: group.color })),
];
/** Standard results in the shared exclusive groups. AI Overview placements have positions of their own and are not among them. */
const organicGroups = (rows: RankRow[]) => countPositions(rows.filter(row => placement(row) === 'organic').map(row => row.position)).groups;
const rankValues = (rows: RankRow[]): Value[] => [rows.length, placed(rows, 'ai'), ...organicGroups(rows).slice(0, TOP_100_GROUPS.length)];
const bandsOf = (rows: RankRow[]): PayloadBand[] => ([['AI Overview', placed(rows, 'ai'), COLORS[3]], ...organicGroups(rows).map((value, index): [string, number, string] => [`Organic ${RANK_GROUPS[index].label.toLowerCase()}`, value, RANK_GROUPS[index].color]), ['Images and other results', placed(rows, 'other'), COLORS[1]], ['Not found', placed(rows, 'none'), '#9aa7a0']] as [string, number, string][]).map(([name, value, color]) => ({ name, value, color })).filter(band => band.value > 0);

/** Movement is only meaningful between placements of the same type. */
type Moves = Record<'improved' | 'declined' | 'same' | 'entered' | 'left' | 'changed', { row: RankRow; before: RankRow }[]> & { added: number };
export function movements(now: RankRow[], before: RankRow[]): Moves {
  const known = new Map(before.map(row => [row.keyword.toLowerCase(), row])); const moves: Moves = { improved: [], declined: [], same: [], entered: [], left: [], changed: [], added: 0 };
  for (const row of now) {
    const old = known.get(row.keyword.toLowerCase()); if (!old) { moves.added += 1; continue; }
    const [a, b] = [placement(row), placement(old)];
    if (a === 'none' && b === 'none') continue;
    moves[b === 'none' ? 'entered' : a === 'none' ? 'left' : a !== b ? 'changed' : row.position! < old.position! ? 'improved' : row.position! > old.position! ? 'declined' : 'same'].push({ row, before: old });
  }
  return moves;
}
const movementChart = (moves: Moves): ReportPayload['movement'] => ({ categories: ([['Improved', moves.improved.length, COLORS[0]], ['Newly found', moves.entered.length, '#3fa58c'], ['Declined', -moves.declined.length, '#b3362f'], ['No longer found', -moves.left.length, '#d08a84']] as [string, number, string][]).map(([name, value, color]) => ({ name, value, color })), note: `${plural(moves.changed.length, 'keyword')} moved between the AI Overview and other results; those positions cannot be compared.` });

const KEYWORD_COLUMNS = [metric('k-position', 'Position', 3, 'count', { lower: true, description: 'Position inside the type of result named next to the keyword.' }), metric('k-previous', 'Previous Position', 6, 'count', { lower: true }), metric('k-volume', 'Search Volume', 1, 'count', { description: 'Ahrefs estimate of monthly searches in the United States.' }), metric('k-traffic', 'Estimated Visits', 0, 'count', { description: 'Ahrefs estimate of monthly visits from this keyword.' })];
const keywordRow = (row: RankRow, before: RankRow | undefined): PayloadRow => ({ name: row.keyword, ...(row.url ? { url: row.url } : {}), note: before && placement(before) !== placement(row) && placement(before) !== 'none' ? `${PLACEMENT[placement(row)]}, before: ${PLACEMENT[placement(before)]}` : PLACEMENT[placement(row)], values: [row.position, before?.position ?? null, row.volume, row.traffic] });
function keywordTable(tab: string, title: string, rows: RankRow[], earlier: Snapshot | null): PayloadTable {
  const old = new Map(earlier?.rows.map(row => [row.keyword.toLowerCase(), row]));
  return { tab, title, nameLabel: 'Keyword', noteLabel: 'Placement', metrics: KEYWORD_COLUMNS, rows: [...rows].sort((a, b) => (b.traffic ?? 0) - (a.traffic ?? 0)).map(row => keywordRow(row, old.get(row.keyword.toLowerCase()))) };
}

/** The copy for the period: of several dates the latest one up to its end; otherwise the newest retrieval. */
const purchased = (data: AhrefsData, endpoint: string, end: string, fits: (item: Purchased) => boolean = () => true) => { const items = data.purchased.filter(item => item.endpoint === `/site-explorer/${endpoint}` && fits(item)).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.retrievedAt.localeCompare(b.retrievedAt)); const found = items.filter(item => !item.date || item.date <= end).at(-1) ?? items[0] ?? null; if (found) data.used?.push({ at: found.retrievedAt }); return found; };
const listOf = (item: Purchased | null, field: string) => (Array.isArray(item?.data[field]) ? item.data[field] : []) as Record<string, unknown>[];
const value = (raw: unknown): Value => typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
/** A list that ends at the number of rows asked for: the table says how many records it shows. */
const listNote = (item: Purchased, rows: unknown[]) => (Number(item.params?.limit) > rows.length ? {} : { note: `Showing ${rows.length} available records.` });
const dateOf = (item: Purchased) => day(item.date ?? item.retrievedAt.slice(0, 10));
const us = (item: Purchased) => item.country === 'United States';

function discoveredTable(data: AhrefsData, end: string): PayloadTable | null {
  const item = purchased(data, 'organic-keywords', end, us); const rows = listOf(item, 'keywords'); if (!item || !rows.length) return null;
  return { tab: 'Discovered keywords', title: `Keywords discovered by Ahrefs, tracked or not (top ${rows.length}, ${dateOf(item)})`, ...listNote(item, rows), nameLabel: 'Keyword', metrics: KEYWORD_COLUMNS, rows: rows.map(row => ({ name: String(row.keyword), url: String(row.best_position_url ?? ''), values: [value(row.best_position), value(row.best_position_prev), value(row.volume), value(row.sum_traffic)] })) };
}

const base = (data: AhrefsData, query: AhrefsReportQuery, detail: string) => ({ source: 'Ahrefs' as const, synthetic: data.synthetic, origin: 'stored' as DataOrigin, fetchedAt: null as string | null, snapshots: true, disclaimer: ['Ahrefs estimates, not measured clicks or sessions', detail].join(' \u00b7 ') });
const trackedDetail = (query: AhrefsReportQuery) => `tracked keywords in the United States, ${query.device}`;

/** Where the parts of a report came from. Reading a stored file is not a retrieval, so its own date is given. */
function statusOf(data: AhrefsData): Pick<ReportPayload, 'origin' | 'fetchedAt' | 'oldestFetchedAt'> {
  if (data.synthetic) return { origin: 'synthetic', fetchedAt: null };
  const used = data.used ?? []; const dates = used.map(item => item.at).filter((at): at is string => Boolean(at)).sort(); const live = used.find(item => item.live)?.live;
  return { origin: live ?? 'stored', fetchedAt: dates.at(-1) ?? null, ...(dates.length > 1 && dates[0] !== dates.at(-1) ? { oldestFetchedAt: dates[0] } : {}) };
}

export async function buildAhrefsReport(query: AhrefsReportQuery): Promise<ReportPayload | ReportUnavailable> {
  const stored = await ahrefsData({ report: query.report, device: query.device }); const tracked = usesPositions(query.report); const complete = tracked ? withLivePositions : usesCompetition(query.report) ? withLiveCompetition : null;
  const { data: all, problem } = complete ? await complete(stored, query.device, query.range.end, query.refresh) : { data: stored, problem: undefined }; const data: AhrefsData = { ...all, used: [] };
  const result = tracked ? trackedReport(data, query) : query.report === 'citation' ? citation(data, query) : query.report === 'backlinks' ? backlinks(data, query) : query.report === 'aio-competitions' ? competitions(data, query) : query.report === 'share-of-voice' ? shareOfVoice(data, query) : query.report === 'new-content' ? newContent(data, query) : organicEstimate(data, query);
  if (!('unavailable' in result)) Object.assign(result, statusOf(data));
  if (!('unavailable' in result) && problem) result.flags = ['Latest positions not available', ...(result.flags ?? [])];
  if (!('unavailable' in result)) result.notices.unshift(...(data.synthetic ? ['Synthetic test data. These figures are invented and do not describe any website.'] : []), ...(problem ? [problem] : []));
  logDataQuality(`ahrefs/${query.report} ${query.range.start} to ${query.range.end}`, 'unavailable' in result ? [result.unavailable] : [...(result.flags ?? []), ...(result.provisional ? [result.provisional] : [])]);
  return result;
}

const CYBER = () => findCategory('cyberglossary')!; const inCyberglossary = () => ruleMatcher(categoryRule([CYBER()], 'pages'));
/** The approved list of the client profile decides, as for Search Console. Until there is one, the tag set in Rank Tracker does. */
function primaryRule() { const approved = approvedPrimaryKeywords(); const names = approved ? new Set(approved.keywords) : null; return (row: RankRow) => (names ? names.has(row.keyword.toLowerCase()) : row.tags.some(tag => /^primary\b/i.test(tag.trim()))); }

function trackedReport(data: AhrefsData, query: AhrefsReportQuery): ReportPayload | ReportUnavailable {
  const picked = select(data, query); if (!picked) return { unavailable: `Ahrefs has no ${query.device} rankings for the tracked keywords yet.` };
  const { chosen, earlier, history } = picked; const notices = [...picked.notices]; const cyber = query.report.startsWith('cyber'); const primary = query.report === 'primary' || query.report === 'cyber-primary';
  const isPrimary = primary ? primaryRule() : () => true; if (primary && !chosen.rows.some(isPrimary)) return { unavailable: 'No tracked keyword is approved as primary yet. This report needs the approved list of primary keywords.' };
  const pages = cyber ? inCyberglossary() : null; const topics = categoriesOf().filter(item => item.kind === 'topic').map(item => ({ item, matches: ruleMatcher(categoryRule([item], 'pages')) }));
  const topic = query.report === 'cyber-category' && query.category ? topics.find(entry => entry.item.id === query.category) : undefined;
  // A section is known by the ranking page. A keyword without one cannot be assigned, so it is left out rather than guessed.
  const only = query.filter; const keep = (row: RankRow) => (!only || only.keep(row)) && (!primary || isPrimary(row)) && (!pages || (row.url !== null && pages(row.url))) && (!topic || (row.url !== null && topic.matches(row.url)));
  const scope = (snapshot: Snapshot) => snapshot.rows.filter(keep); const now = scope(chosen); const before = earlier ? scope(earlier) : [];
  const subject = only ? `${only.label.replace(/ keywords?$/i, '')} Keyword` : `${cyber ? 'Cyberglossary ' : ''}${primary ? 'Primary ' : ''}${topic ? `${topic.item.name} ` : ''}Keyword`; const previousLabel = earlier ? day(earlier.date) : undefined;
  if (cyber) { const without = chosen.rows.filter(row => row.position === null).length; notices.push(`Keywords belong to the Cyberglossary when their ranking page is under ${CYBER().paths.join(', ')}.${without ? ` ${plural(without, 'tracked keyword')} without a ranking page cannot be assigned.` : ''}`); }
  const common = { ...base(data, query, trackedDetail(query)), kind: 'Keywords' as const, subject, context: 'positions measured by Ahrefs', period: { start: history[0].date, end: chosen.date }, asOf: day(chosen.date), previousLabel, before: [], notices };

  // Compared keyword by keyword over all tracked keywords of the scope, whichever page ranks.
  const names = new Set([...now, ...before].map(row => row.keyword.toLowerCase())); const inScope = (snapshot: Snapshot) => snapshot.rows.filter(row => names.has(row.keyword.toLowerCase())); const moves = earlier ? movements(inScope(chosen), inScope(earlier)) : null;
  const movedText = moves ? `Compared with ${previousLabel}, ${plural(moves.improved.length, 'keyword')} improved and ${count(moves.declined.length)} declined. ${plural(moves.entered.length, 'keyword')} newly found, ${count(moves.left.length)} no longer found.` : 'There is no earlier measurement to compare with.';

  if (only) { notices.push(`Only ${only.label} are included, out of ${plural(chosen.rows.length, 'tracked keyword')}.`); if (only.on === 'pages') notices.push('A keyword belongs to a page when that page is its best placement. Keywords that were not found have no page and are left out.'); }
  // With a filter, every measurement covers the same keywords, whichever page ranked for them at the time.
  const covered = (item: Snapshot): Snapshot => (only ? { ...item, rows: inScope(item) } : item);
  if (query.report === 'aio') return aioReport(common, covered(chosen), earlier && covered(earlier), history.map(covered), only ? null : rivalry(data, { ...query, range: { ...query.range, end: chosen.date } }));
  if (query.report === 'insights') return insightsReport(common, history.map(covered), moves, movedText, now, earlier, rivalry(data, { ...query, range: { ...query.range, end: chosen.date } }), names);
  notices.push(UNKNOWN_ORGANIC); const tables: PayloadTable[] = [];
  if (query.report === 'cyber-category') {
    const columns = [metric('c-keywords', 'Keywords', 1), metric('c-ai', 'AI Overview', 3), ...TOP_100_GROUPS.map(group => metric(`c-organic-${group.range}`, `Organic ${group.range.replace('-', '\u2013')}`, 4, 'count', { description: `Keywords with a standard result in ${group.label.toLowerCase()}.` })), metric('c-traffic', 'Estimated Visits', 0)];
    const rows = (topic ? [topic] : topics).map(entry => ({ name: entry.item.name, rows: now.filter(row => entry.matches(row.url!)) })).filter(entry => entry.rows.length).sort((a, b) => b.rows.length - a.rows.length);
    const other = topic ? [] : now.filter(row => !topics.some(entry => entry.matches(row.url!)));
    tables.push({ tab: 'Categories', title: 'Cyberglossary keywords by category', nameLabel: 'Category', metrics: columns, rows: [...rows, ...(other.length ? [{ name: 'Other topics', rows: other }] : [])].map(entry => ({ name: entry.name, values: [entry.rows.length, placed(entry.rows, 'ai'), ...organicGroups(entry.rows).slice(0, TOP_100_GROUPS.length), entry.rows.reduce((sum, row) => sum + (row.traffic ?? 0), 0)] })) });
    if (!topic) notices.push('Categories come from words in the page address. A page can belong to several, so category counts do not add up to the total.');
  }
  tables.push(keywordTable('Tracked keywords', `${subject}s, ${day(chosen.date)}`, now, earlier)); const discovered = query.report === 'overall' ? discoveredTable(data, query.range.end) : null; if (discovered) tables.push(discovered);
  const values = rankValues(now); const answered = placed(now, 'ai'); const near = now.filter(row => placement(row) === 'organic' && row.position! >= 4 && row.position! <= 20).length;
  return {
    ...common, metrics: RANK_METRICS, totals: values, previous: earlier ? rankValues(before) : RANK_METRICS.map(() => null), now: history.map(item => ({ date: item.date, values: rankValues(scope(item)) })), tables,
    bands: bandsOf(now), timelineBands: history.map(item => ({ date: item.date, bands: bandsOf(scope(item)) })), bandNote: 'Each keyword is counted once, by its best placement on the measuring day.', bandLabel: 'Best placements', ...(query.report === 'cyber-category' ? { categories: topics.map(entry => ({ id: entry.item.id, name: entry.item.name })) } : {}), ...(moves ? { movement: movementChart(moves) } : {}),
    insights: [
      { title: 'Placements', text: `${count(answered)} of ${plural(now.length, 'keyword')} have their best placement in an AI Overview, ${count(organic(now, 1, 3))} in organic positions 1\u20133 and ${count(organic(now, 4, 10))} in organic positions 4\u201310.` }, { title: 'Movement', text: movedText },
      ...(near ? [{ title: 'Recommendation: pages close to the top', text: `${plural(near, 'keyword')} rank in organic positions 4 to 20. Improving those pages is usually the shortest way to more visibility.` }] : []),
      ...(discovered ? [{ title: 'Tracked and discovered keywords', text: 'The key metrics cover only the keywords tracked for this project. Discovered keywords are a separate Ahrefs estimate for the whole website and are not added.' }] : []),
    ],
  };
}

type Common = Omit<ReportPayload, 'metrics' | 'totals' | 'previous' | 'now' | 'tables' | 'insights'>;
function insightsReport(common: Common, history: Snapshot[], moves: Moves | null, movedText: string, now: RankRow[], earlier: Snapshot | null, versus: Rivalry | null, names: Set<string>): ReportPayload {
  const metrics = [metric('m-improved', 'Improved', 0), metric('m-declined', 'Declined', 2, 'count', { lower: true }), metric('m-entered', 'Newly Found', 4), metric('m-left', 'No Longer Found', 6, 'count', { lower: true })];
  const line = (item: Moves | null): Value[] => item ? [item.improved.length, item.declined.length, item.entered.length, item.left.length] : [null, null, null, null];
  // Each point compares a measurement with the one before it.
  const points = history.slice(1).map((item, index) => ({ date: item.date, values: line(movements(item.rows, history[index].rows)) }));
  const table = (tab: string, title: string, list: { row: RankRow; before: RankRow }[]): PayloadTable => ({ tab, title, nameLabel: 'Keyword', noteLabel: 'Placement', metrics: KEYWORD_COLUMNS, rows: [...list].sort((a, b) => (b.row.volume ?? 0) - (a.row.volume ?? 0)).map(({ row, before }) => ({ ...keywordRow(row, before), ...(row.url ?? before.url ? { url: (row.url ?? before.url)! } : {}) })) });
  const near = now.filter(row => placement(row) === 'organic' && row.position! >= 4 && row.position! <= 20);
  const ahead = versus && !versus.after ? rivalTable('Competitor ahead', `Keywords for which a competitor is placed higher, or in the AI Overview alone, ${day(versus.chosen.date)}`, versus, row => names.has(row.keyword.toLowerCase()) && (row.own.position === null || (row.own.kind === row.rival.kind ? row.rival.position < row.own.position : row.rival.kind === 'ai_overview'))) : null;
  return {
    ...common, metrics, totals: line(moves), previous: [null, null, null, null], now: points, notices: [...common.notices, 'A change of position is only counted between placements of the same type. Search Console can confirm important changes.'],
    tables: [...(moves ? [table('Improved', `Improved since ${common.previousLabel}`, moves.improved), table('Declined', `Declined since ${common.previousLabel}`, moves.declined), table('Newly found', `Newly found since ${common.previousLabel}`, moves.entered), table('No longer found', `No longer found since ${common.previousLabel}`, moves.left), table('Placement changed', 'Moved between the AI Overview and other results', moves.changed)] : []), keywordTable('Close to the top', 'Organic positions 4 to 20', near, earlier), ...(ahead ? [ahead] : [])].filter(item => item.rows.length),
    ...(moves ? { movement: movementChart(moves) } : {}),
    insights: [{ title: 'Movement', text: movedText }, ...(moves?.declined.length ? [{ title: 'Recommendation: check the declines', text: `Start with the declined keywords that have the highest search volume, for example ${[...moves.declined].sort((a, b) => (b.row.volume ?? 0) - (a.row.volume ?? 0)).slice(0, 3).map(item => `\u201c${item.row.keyword}\u201d`).join(', ')}.` }] : []), ...(ahead?.rows.length ? [{ title: 'Competitors ahead', text: `For ${plural(new Set(ahead.rows.map(row => row.name)).size, 'tracked keyword')}, a tracked competitor (${versus!.others.map(hostOf).join(', ')}) is placed higher than Fortinet, or is in the AI Overview while Fortinet is not known to be.` }] : [])],
  };
}

function aioReport(common: Common, chosen: Snapshot, earlier: Snapshot | null, history: Snapshot[], versus: Rivalry | null): ReportPayload {
  const metrics = [metric('a-shown', 'Keywords With AI Overview', 1, 'count', { description: 'Tracked keywords for which Google showed an AI Overview.' }), metric('a-placed', 'Fortinet Placements', 3, 'count', { description: 'Keywords for which the site\u2019s best placement is inside the AI Overview.' }), metric('a-share', 'Placement Rate', 0, 'percent', { description: 'Fortinet placements as a share of the keywords with an AI Overview.' }), metric('a-top', 'Placed First', 4, 'count', { description: 'Placements in position 1 of the AI Overview.' })];
  const line = (snapshot: Snapshot): Value[] => { const shown = snapshot.rows.filter(row => row.aiOverview || placement(row) === 'ai'); const ours = shown.filter(row => placement(row) === 'ai'); return [shown.length, ours.length, shown.length ? ours.length / shown.length * 100 : null, ours.filter(row => row.position === 1).length]; };
  const shown = chosen.rows.filter(row => row.aiOverview || placement(row) === 'ai'); const ours = shown.filter(row => placement(row) === 'ai'); const rest = shown.filter(row => placement(row) !== 'ai');
  // Only keywords measured on both days: a newly tracked keyword has not gained anything.
  const was = new Map(earlier?.rows.map(row => [row.keyword.toLowerCase(), row])); const before = (row: RankRow) => was.get(row.keyword.toLowerCase());
  const gained = ours.filter(row => { const old = before(row); return old && placement(old) !== 'ai'; }); const lost = chosen.rows.filter(row => { const old = before(row); return old && placement(old) === 'ai' && placement(row) !== 'ai'; }); const since = common.previousLabel;
  return {
    ...common, subject: 'Google AIO', metrics, totals: line(chosen), previous: earlier ? line(earlier) : metrics.map(() => null), now: history.map(item => ({ date: item.date, values: line(item) })),
    tables: [keywordTable('Placed in AI Overview', 'Keywords with a Fortinet placement in the AI Overview', ours, earlier), keywordTable('Other placements', 'Keywords with an AI Overview but another best placement', rest, earlier), ...(earlier ? [keywordTable('Gained', `Placed in the AI Overview now, but not on ${since}`, gained, earlier), keywordTable('Lost', `Placed in the AI Overview on ${since}, but not now`, lost, earlier)] : []), ...(versus && !versus.after ? [websiteTable(versus)] : [])].filter(item => item.rows.length),
    bands: [{ name: 'Best placement in the AI Overview', value: ours.length, color: COLORS[3] }, { name: 'Best placement elsewhere, or not found', value: rest.length, color: '#9aa7a0' }].filter(item => item.value), bandNote: 'Tracked keywords with an AI Overview.', bandLabel: 'Best placements',
    notices: [...common.notices, 'A placement means that Ahrefs found a link to the site in the AI Overview. When another result ranks higher, a link in the AI Overview may not be listed, so placements are a minimum.'],
    insights: [{ title: 'Presence', text: `Google showed an AI Overview for ${count(shown.length)} of ${count(chosen.rows.length)} tracked keywords. For ${count(ours.length)} of them, the best placement is inside it.` }, ...(earlier ? [{ title: 'Change', text: `Since ${since}, ${plural(gained.length, 'keyword')} gained a placement in the AI Overview and ${count(lost.length)} lost one.` }] : []), ...(rest.length ? [{ title: 'Recommendation: keywords without a known placement', text: `Review the ${plural(rest.length, 'keyword')} under Other placements, starting with the highest search volume. Clear definitions and short answers near the top of the page help Google quote it.` }] : [])],
  };
}

type Rivalry = { chosen: Competition; earlier: Competition | null; history: Competition[]; after: boolean; own: ShareRow; others: ShareRow[] };
const hostOf = (row: { competitor: string }) => row.competitor.replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/\/$/, ''); const OWN = /^(?:fortinet\.com|example\.com)$/;
const websiteIn = (item: Competition | null, row: ShareRow) => item?.rows.find(other => hostOf(other) === hostOf(row)) ?? null;
/** The measurement of the competitors for the period, the one before it, and all up to it. Dates on which nothing was measured are left out. */
function rivalry(data: AhrefsData, query: AhrefsReportQuery): Rivalry | null {
  const good = data.shares.filter(item => item.device === query.device && wasMeasured(item)).sort((a, b) => a.date.localeCompare(b.date)); const found = choose(good, query.range.end); if (!found) return null;
  const { item: chosen, after } = found; const own = chosen.rows.find(row => OWN.test(hostOf(row))); if (!own) return null;
  data.used?.push({ at: chosen.retrievedAt, ...(chosen.live ? { live: chosen.reused ? 'cache' as const : 'live' as const } : {}) });
  const before = good.filter(item => item.date < chosen.date); return { chosen, after, own, others: chosen.rows.filter(row => row !== own), earlier: before.filter(item => item.date < query.range.start).at(-1) ?? before.at(-1) ?? null, history: good.filter(item => item.date <= chosen.date) };
}
function websiteTable({ chosen, earlier, own, others }: Rivalry): PayloadTable {
  return { tab: 'Competitors', title: `AI Overview placements by website, ${day(chosen.date)}`, nameLabel: 'Website', metrics: [metric('w-ai', 'AI Overview Placements', 3), ...(earlier ? [metric('w-ai-before', `AI Overview Placements, ${day(earlier.date)}`, 6)] : []), metric('w-snippets', 'Featured Snippets', 1)], rows: [own, ...others].sort((a, b) => (b.aiOverviews ?? 0) - (a.aiOverviews ?? 0)).map(row => ({ name: hostOf(row), values: [row.aiOverviews, ...(earlier ? [websiteIn(earlier, row)?.aiOverviews ?? null] : []), row.snippets] })) };
}
const kindOf = (kind: string | null) => PLACEMENT[kind === null ? 'none' : kind === 'ai_overview' ? 'ai' : kind === 'organic' ? 'organic' : 'other'];
/** Keywords for which a competitor has a placement, next to the placement of this website. */
function rivalTable(tab: string, title: string, { chosen }: Rivalry, keep: (row: NonNullable<Competition['keywords']>[number]) => boolean): PayloadTable {
  const rows = (chosen.keywords ?? []).filter(keep).sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));
  return { tab, title, nameLabel: 'Keyword', noteLabel: 'Placements', metrics: [metric('h-rival', 'Competitor Position', 3, 'count', { lower: true, description: 'Position inside the type of result named next to the keyword.' }), metric('h-own', 'Fortinet Position', 0, 'count', { lower: true }), metric('k-volume', 'Search Volume', 1, 'count', { description: 'Ahrefs estimate of monthly searches in the United States.' })], rows: rows.map(row => ({ name: row.keyword, ...(row.rival.url ? { url: row.rival.url } : {}), note: `${hostOf({ competitor: row.rival.name })}: ${kindOf(row.rival.kind)}, Fortinet: ${kindOf(row.own.position === null ? null : row.own.kind)}`, values: [row.rival.position, row.own.position, row.volume] })) };
}
const websiteColors = [0, 3, 2, 1]; const comparedWith = (others: ShareRow[]) => `Only competitors set up in Ahrefs Rank Tracker are compared: ${others.map(hostOf).join(', ') || 'none yet'}.`;
/** What both competitor reports share: this website first, then up to three competitors, by date. */
function versusBase(data: AhrefsData, query: AhrefsReportQuery, versus: Rivalry, unit: 'count' | 'percent', label: (row: ShareRow) => string, description: string, read: (row: ShareRow) => Value) {
  const { chosen, earlier, history, after, own, others } = versus; const shown = [own, ...[...others].sort((a, b) => (read(b) ?? 0) - (read(a) ?? 0)).slice(0, 3)]; const at = (item: Competition | null): Value[] => shown.map(row => { const found = websiteIn(item, row); return found ? read(found) : null; });
  return {
    ...base(data, query, trackedDetail(query)), kind: 'Keywords' as const, period: { start: history[0].date, end: chosen.date }, asOf: day(chosen.date), ...(earlier ? { previousLabel: day(earlier.date) } : {}), metrics: shown.map((row, index) => metric(`v-${index}`, label(row), websiteColors[index], unit, { description })), totals: at(chosen), previous: at(earlier), now: history.map(item => ({ date: item.date, values: at(item) })), before: [],
    notices: [...(after ? [`These figures are as of ${day(chosen.date)}, the earliest date available.`] : []), comparedWith(others)],
  };
}
const NO_RIVALS = 'Ahrefs has no competitor data for these keywords yet.';

function competitions(data: AhrefsData, query: AhrefsReportQuery): ReportPayload | ReportUnavailable {
  const versus = rivalry(data, query); if (!versus) return { unavailable: NO_RIVALS }; const { own, others } = versus; const rows = [own, ...others].sort((a, b) => (b.aiOverviews ?? 0) - (a.aiOverviews ?? 0)); const [first] = [...others].sort((a, b) => (b.aiOverviews ?? 0) - (a.aiOverviews ?? 0));
  const shared = versusBase(data, query, versus, 'count', hostOf, 'Tracked keywords with a placement in the AI Overview.', row => row.aiOverviews); const both = rivalTable('Competitor keywords', 'Keywords with a competitor in the AI Overview', versus, row => row.rival.kind === 'ai_overview'); const alone = both.rows.filter(row => !/Fortinet: AI Overview$/.test(row.note ?? '')).length;
  return {
    ...shared, subject: 'AIO Competition', context: 'AI Overview placements counted by Ahrefs', tables: [websiteTable(versus), both].filter(table => table.rows.length),
    bands: rows.filter(row => row.aiOverviews).map((row, index) => ({ name: hostOf(row), value: row.aiOverviews!, color: COLORS[[0, 3, 2, 1, 4, 5, 6][index % 7]] })), bandNote: 'Placements per website. Several websites can appear in the same AI Overview.', bandLabel: 'Websites', bandUnit: 'Placements',
    notices: [...shared.notices, 'These are counts of placements in Google\u2019s AI Overviews. They are not a share of voice across AI assistants.'],
    insights: [{ title: 'Comparison', text: first ? `${hostOf(own)} has ${plural(own.aiOverviews ?? 0, 'placement')} in AI Overviews, and ${hostOf(first)} has ${count(first.aiOverviews ?? 0)}, for the same tracked keywords.` : 'No competitor is set up in Ahrefs yet.' }, ...(both.rows.length ? [{ title: 'Where competitors appear', text: `A tracked competitor is in the AI Overview for ${plural(new Set(both.rows.map(row => row.name)).size, 'keyword')}. For ${count(alone)} of them, Fortinet has no known placement there.` }] : []), ...(others.length < 3 ? [{ title: 'Recommendation: add competitors', text: 'Add the main competitors to the Ahrefs project to see who else appears in the AI Overviews for these keywords.' }] : [])],
  };
}

const SHARE = 'Share of the estimated Google visits of all tracked keywords that go to the website.'; const points = (value: Value) => `${(value ?? 0).toFixed(2)}%`;
/** Share of voice in Google Search, for the tracked keywords. AI assistants are not part of it. */
function shareOfVoice(data: AhrefsData, query: AhrefsReportQuery): ReportPayload | ReportUnavailable {
  const versus = rivalry(data, query); if (!versus || versus.own.shareOfVoice === null) return { unavailable: NO_RIVALS }; const { chosen, earlier, own, others } = versus; const domains = [...(chosen.domains ?? [])].sort((a, b) => (b.shareOfVoice ?? 0) - (a.shareOfVoice ?? 0)); const old = new Map(earlier?.domains?.map(row => [row.domain, row.shareOfVoice]));
  const shared = versusBase(data, query, versus, 'percent', row => `${hostOf(row)} Share`, SHARE, row => row.shareOfVoice); const [leader] = domains.filter(row => !OWN.test(row.domain)); const rank = domains.findIndex(row => OWN.test(row.domain)) + 1;
  const largest = domains.filter(row => !OWN.test(row.domain) && row.shareOfVoice).slice(0, 5); const listed = [{ name: hostOf(own), value: own.shareOfVoice!, color: COLORS[0] }, ...largest.map((row, index) => ({ name: row.domain, value: row.shareOfVoice!, color: [COLORS[3], COLORS[2], COLORS[1], '#e0a93f', '#b3362f'][index] }))]; const rest = Math.round((100 - listed.reduce((sum, band) => sum + band.value, 0)) * 100) / 100;
  const competitorTable: PayloadTable = { tab: 'Competitors', title: `Search share of voice, ${day(chosen.date)}`, nameLabel: 'Website', metrics: [metric('s-share', 'Share of Voice', 0, 'percent', { description: SHARE }), ...(earlier ? [metric('s-before', `Share of Voice, ${day(earlier.date)}`, 6, 'percent')] : []), metric('s-value', 'Share of Traffic Value', 2, 'percent', { description: 'The same share, weighted by what the visits would cost as advertising.' }), metric('s-visits', 'Estimated Visits', 1), metric('s-position', 'Average Position', 3, 'rank', { lower: true }), metric('s-p1_3', 'Positions 1\u20133', 4, 'count', { description: 'Tracked keywords in positions 1 to 3.' }), metric('s-p4_10', 'Positions 4\u201310', 4, 'count', { description: 'Tracked keywords in positions 4 to 10.' })], rows: [own, ...others].map(row => ({ name: hostOf(row), values: [row.shareOfVoice, ...(earlier ? [websiteIn(earlier, row)?.shareOfVoice ?? null] : []), row.shareOfValue, row.visits, row.averagePosition, row.top3, exclusiveFromCumulative(row).p4_10] })) };
  const leading: PayloadTable = { tab: 'Leading websites', title: `Websites with the largest share for the tracked keywords, ${day(chosen.date)}`, note: `Showing ${domains.length} available records.`, nameLabel: 'Website', metrics: [metric('s-share', 'Share of Voice', 0, 'percent', { description: SHARE }), ...(old.size ? [metric('s-before', `Share of Voice, ${day(earlier!.date)}`, 6, 'percent')] : []), metric('s-visits', 'Estimated Visits', 1), metric('s-keywords', 'Keywords', 4, 'count', { description: 'Tracked keywords for which the website was found.' })], rows: domains.map(row => ({ name: row.domain, values: [row.shareOfVoice, ...(old.size ? [old.get(row.domain) ?? null] : []), row.visits, row.keywords] })) };
  return {
    ...shared, subject: 'Search Share of Voice', context: 'share of estimated Google visits for the tracked keywords', tables: [competitorTable, leading].filter(table => table.rows.length),
    ...(largest.length && rest > 0 ? { bands: [...listed, { name: 'All other websites', value: rest, color: '#9aa7a0' }], bandNote: 'Estimated Google visits of all tracked keywords, by website.', bandLabel: 'Websites', bandUnit: 'Share of voice (%)' } : {}),
    notices: [...shared.notices, 'This is a share of voice in Google Search: each website\u2019s part of the estimated visits for the tracked keywords. It is not the share of voice in answers of AI assistants, which is measured differently and is not part of this data.', 'Other websites that do not compete with Fortinet, such as encyclopedias and dictionaries, take part of the total too.'],
    insights: [{ title: 'Share in Google Search', text: `${hostOf(own)} has ${points(own.shareOfVoice)} of the estimated visits for the tracked keywords${others.length ? `, and ${others.slice(0, 3).map(row => `${hostOf(row)} has ${points(row.shareOfVoice)}`).join(', ')}` : ''}.` }, ...(leader ? [{ title: 'Leading websites', text: `${leader.domain} has the largest share (${points(leader.shareOfVoice)}) of the other websites.${rank ? ` Fortinet is number ${rank} of all websites for these keywords.` : ''}` }] : []), ...(others.length < 3 ? [{ title: 'Recommendation: add competitors', text: 'Only competitors set up in the Ahrefs project have a history here. Adding the main ones shows how the shares move over time.' }] : [])],
  };
}

/** Pages Ahrefs has found for the first time. The day of the find is not the day of publication. */
function newContent(data: AhrefsData, query: AhrefsReportQuery): ReportPayload | ReportUnavailable {
  const item = purchased(data, 'crawled-pages', query.range.end); if (!item) return { unavailable: 'Newly detected pages are not part of the available Ahrefs data yet. They are added with the next approved data request.' };
  const seen = (row: Record<string, unknown>) => String(row.first_seen ?? '').slice(0, 10); const every = listOf(item, 'pages').filter(row => /^\d{4}-/.test(seen(row))).sort((a, b) => seen(b).localeCompare(seen(a))); const rows = every.filter(row => seen(row) >= query.range.start && seen(row) <= query.range.end);
  if (!rows.length) return { unavailable: every.length ? `The available list of newly detected pages covers ${formatRange({ start: seen(every.at(-1)!), end: seen(every[0]) })}.` : 'Ahrefs found no new pages.' };
  const months = [...new Set(rows.map(row => seen(row).slice(0, 7)))].sort(); const dated = (list: Record<string, unknown>[]) => list.filter(row => /^\d{4}-/.test(String(row.publish_date ?? ''))).length; const values = (list: Record<string, unknown>[]): Value[] => [list.length, dated(list)]; const full = every.length >= Number(item.params?.limit ?? Infinity);
  return {
    ...base(data, query, 'pages found by Ahrefs'), kind: 'Traffic', subject: 'New Content', context: 'pages newly detected by Ahrefs', period: { start: seen(rows.at(-1)!), end: seen(rows[0]) }, metrics: [metric('d-pages', 'Newly Detected Pages', 0, 'count', { description: 'Pages that Ahrefs found for the first time in the period.' }), metric('d-dated', 'Pages With a Stated Date', 1, 'count', { description: 'Pages on which Ahrefs also read a date. It has not been confirmed.' })], totals: values(rows), previous: [null, null], now: months.map(month => ({ date: `${month}-01`, values: values(rows.filter(row => seen(row).startsWith(month))) })), before: [],
    tables: [{ tab: 'Detected pages', title: 'Pages newly detected by Ahrefs', ...(full ? { note: `Showing ${rows.length} available records.` } : {}), nameLabel: 'Page', noteLabel: 'Dates', metrics: [metric('d-days', 'Days Since Detected', 6, 'count', { description: `Counted up to ${day(item.retrievedAt.slice(0, 10))}, when the list was retrieved.` })], rows: rows.map(row => ({ name: String(row.url), url: String(row.url), note: `first seen ${seen(row)}${dated([row]) ? `, page states ${String(row.publish_date).slice(0, 10)}` : ''}`, values: [Math.max(0, Math.round((Date.parse(item.retrievedAt.slice(0, 10)) - Date.parse(seen(row))) / 86_400_000))] })) }],
    notices: ['First seen is the day Ahrefs found a page. It is not a confirmed publication date: an older page can be found late, and a new one after some days.', 'Where a page states a date, it is listed as Ahrefs read it and has not been confirmed.', ...(full ? ['The list holds the most recent finds only, so the counts are minimums.'] : [])],
    insights: [{ title: 'Newly detected pages', text: `Ahrefs found ${full ? 'at least ' : ''}${plural(rows.length, 'page')} for the first time in this period.` }],
  };
}

const PLATFORMS: Record<string, string> = { google_ai_overviews: 'Google AI Overviews', google_ai_mode: 'Google AI Mode', chatgpt: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity', copilot: 'Microsoft Copilot', grok: 'Grok' };
function citation(data: AhrefsData, query: AhrefsReportQuery): ReportPayload | ReportUnavailable {
  const dateIn = (entry: Purchased) => entry.date ?? entry.retrievedAt.slice(0, 10); const byDate = new Map([...data.purchased].filter(entry => entry.endpoint === '/site-explorer/ai-responses-count').sort((a, b) => a.retrievedAt.localeCompare(b.retrievedAt)).map(entry => [dateIn(entry), entry]));
  const dates = [...byDate.keys()].sort().map(date => ({ date, item: byDate.get(date)! })); const found = choose(dates, query.range.end); if (!found) return { unavailable: 'No Ahrefs data about AI answers is available yet.' };
  const { date, item } = found.item; const history = dates.filter(entry => entry.date <= date); const before = history.slice(0, -1); const earlier = before.filter(entry => entry.date < query.range.start).at(-1) ?? before.at(-1) ?? null; data.used?.push({ at: item.retrievedAt });
  const countsOf = (entry: Purchased | undefined, platform: string): Value[] => { const counts = (entry?.data.ai_responses_count as Record<string, { citations?: number; pages?: number }> | undefined)?.[platform]; return [value(counts?.citations), value(counts?.pages)]; };
  const rows = Object.keys(item.data.ai_responses_count as object).map(id => ({ id, name: PLATFORMS[id] ?? id, values: countsOf(item, id) })).sort((a, b) => (b.values[0] ?? 0) - (a.values[0] ?? 0)); const top = rows.slice(0, 4); const answers = (entry: Purchased | undefined) => top.map(row => countsOf(entry, row.id)[0]);
  const metrics = top.map((row, index) => metric(`p-${index}`, row.name, [0, 3, 1, 2][index], 'count', { description: 'AI answers that contain at least one page of the website.' }));
  return {
    ...base(data, query, 'AI answers collected by Ahrefs, all countries'), kind: 'Keywords', subject: 'AI Answer', context: 'AI answers that contain Fortinet pages, counted by Ahrefs', period: { start: history[0].date, end: date }, asOf: day(date), ...(earlier ? { previousLabel: day(earlier.date) } : {}), metrics, totals: answers(item), previous: answers(earlier?.item), now: history.map(entry => ({ date: entry.date, values: answers(entry.item) })), before: [],
    tables: [{ tab: 'AI platforms', title: 'AI answers containing Fortinet pages, by platform', nameLabel: 'Platform', metrics: [metric('q-answers', 'Answers', 3), ...(earlier ? [metric('q-before', `Answers, ${day(earlier.date)}`, 6)] : []), metric('q-pages', 'Different Pages', 0, 'count', { description: 'Different pages of the website found in those answers. The same page can appear on several platforms, so pages cannot be added up.' })], rows: rows.map(row => ({ name: row.name, values: [row.values[0], ...(earlier ? [countsOf(earlier.item, row.id)[0]] : []), row.values[1]] })) }],
    bands: rows.filter(row => row.values[0]).map((row, index) => ({ name: row.name, value: row.values[0]!, color: ['#7953bd', '#176655', '#3fa58c', '#2f6fb0', '#e0a93f', '#b9722a', '#9aa7a0'][index % 7] })), bandNote: 'Answers per platform.', bandLabel: 'AI platforms', bandUnit: 'Answers',
    notices: [...(found.after ? [`These figures are as of ${day(date)}, the earliest date available.`] : []), 'An answer counts when it contains a page of the website. Ahrefs does not say whether the page was cited as a source, so these are not confirmed citations. They are also not brand mentions or a share of voice.', ...(earlier ? ['The number of answers Ahrefs collects changes over time, so a change is not only a change in visibility.'] : [])],
    insights: [{ title: 'Where pages appear', text: `${rows[0].name} has the most answers with a page of this website (${count(rows[0].values[0] ?? 0)}). How many answers Ahrefs collects differs by platform, so platforms cannot be compared as if they were equal.` }, { title: 'Recommendation: set up Brand Radar', text: 'Mentions, confirmed citations and AI share of voice need a Brand Radar report in Ahrefs. None is set up yet.' }],
  };
}

type Month = { date: string; values: Value[] };
/** The twelve months up to the end of the period, and the values of the last one with the comparison before it. */
function monthsFor(months: Month[], range: Range) {
  const until = months.filter(item => item.date <= range.end); const shown = (until.length ? until : months.slice(0, 1)).slice(-12); const last = shown.at(-1)!;
  const compared = months.filter(item => item.date < last.date && item.date.slice(0, 7) < range.start.slice(0, 7)).at(-1) ?? months.filter(item => item.date < last.date).at(-1) ?? null;
  return { shown, last, compared, after: !until.length };
}
const monthName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthOf = (row: Record<string, unknown>) => String(row.date).slice(0, 10);
const incomplete = (last: Month, item: Purchased) => last.date.slice(0, 7) >= item.retrievedAt.slice(0, 7) ? [`${monthName(last.date)} includes data up to ${day(item.retrievedAt.slice(0, 10))}.`] : [];

/** The groups as Ahrefs supplies them. They are exclusive already; positions 1 to 3 and everything after 50 come as one number each. */
const BUCKETS: [string, string, string][] = [[FIRST_THREE.label, 'top3', FIRST_THREE.color], ['Positions 4\u201310', 'top4_10', '#20cbb9'], ['Positions 11\u201320', 'top11_20', '#8dd7b9'], ['Positions 21\u201350', 'top21_50', '#e9b359'], ['Positions 51 and lower', 'top51_plus', '#a0640b']];
/** Everything Ahrefs discovered, for Organic Traffic (visits first) and Search Metrics (keywords first). */
function organicEstimate(data: AhrefsData, query: AhrefsReportQuery): ReportPayload | ReportUnavailable {
  const search = query.report === 'search'; const arrange = <T>(list: T[]): T[] => (search ? [list[1], list[0], ...list.slice(2)] : list);
  const traffic = purchased(data, 'metrics-history', query.range.end, us); const keywords = purchased(data, 'keywords-history', query.range.end, us); if (!traffic || !keywords) return { unavailable: 'No Ahrefs estimates of organic visits are available yet.' };
  const buckets = new Map(listOf(keywords, 'keywords').map(row => [monthOf(row), row])); const groupsOf = (row: Record<string, unknown> | undefined): Value[] => BUCKETS.map(([, field]) => value(row?.[field])); const total = (groups: Value[]): Value => (groups.some(item => item === null) ? null : groups.reduce<number>((sum, item) => sum + item!, 0));
  const months = listOf(traffic, 'metrics').map(row => { const groups = groupsOf(buckets.get(monthOf(row))); return { date: monthOf(row), values: [value(row.org_traffic), total(groups), ...groups] }; });
  const { shown, last, compared, after } = monthsFor(months, query.range);
  const metrics = [metric('e-visits', 'Estimated Organic Visits', 0, 'count', { description: 'Ahrefs estimate for the month, from keyword positions and search volume. Not measured visits.' }), metric('e-all', search ? 'Organic Keywords' : 'Discovered Keywords', 3, 'count', { description: 'All keywords for which Ahrefs found the website, tracked or not.', ...(search ? {} : { shownIn: 'chart' as const }) }),
    // Website-wide estimates of discovered keywords, not the tracked keywords. Organic Traffic shows them in the chart and the table only.
    ...BUCKETS.map(([label, field, color], index) => ({ ...metric(`e-${field}`, label, 0, 'count', { description: `Keywords discovered by Ahrefs in ${label.toLowerCase()}. Each keyword is counted in one group only.`, ...(index ? { neutral: true } : {}), ...(search ? {} : { shownIn: 'chart' as const }) }), color }))];
  const drops = shown.slice(1).map((item, index) => ({ item, from: shown[index], change: item.values[1] !== null && shown[index].values[1] ? item.values[1] / shown[index].values[1]! - 1 : 0 })).filter(entry => Math.abs(entry.change) >= 0.3);
  const pages = purchased(data, 'top-pages', query.range.end, us); const competitors = purchased(data, 'organic-competitors', query.range.end, us); const countries = purchased(data, 'metrics-by-country', query.range.end); const pageRows = listOf(pages, 'pages'); const discovered = discoveredTable(data, query.range.end); const tables: PayloadTable[] = [];
  if (pages && pageRows.length) tables.push({ tab: 'Pages', title: `Pages with the most estimated visits, ${dateOf(pages)}`, ...listNote(pages, pageRows), nameLabel: 'Page', metrics: [metric('g-visits', 'Estimated Visits', 0), metric('g-before', `Estimated Visits${pages.dateCompared ? `, ${day(pages.dateCompared)}` : ' Before'}`, 6), metric('g-keywords', 'Keywords', 1)], rows: pageRows.map(row => ({ name: String(row.url), values: [value(row.sum_traffic), value(row.sum_traffic_prev), value(row.keywords)] })) });
  if (discovered) tables[search ? 'unshift' : 'push'](discovered);
  const rivals = listOf(competitors, 'competitors'); const visits = rivals.some(row => value(row.traffic) !== null);
  if (competitors) tables.push({ tab: 'Competitors', title: `Websites ranking for the same keywords, ${dateOf(competitors)}`, ...listNote(competitors, listOf(competitors, 'competitors')), nameLabel: 'Website', metrics: [metric('o-common', 'Common Keywords', 0), metric('o-all', 'Their Other Keywords', 3), metric('o-rating', 'Domain Rating', 1), ...(visits ? [metric('o-visits', 'Estimated Visits', 4)] : [])], rows: rivals.map(row => ({ name: String(row.competitor_domain), values: [value(row.keywords_common), value(row.keywords_competitor), value(row.domain_rating), ...(visits ? [value(row.traffic)] : [])] })) });
  if (countries) tables.push({ tab: 'Countries', title: `Estimated visits by country, ${dateOf(countries)}`, ...listNote(countries, listOf(countries, 'metrics')), nameLabel: 'Country', metrics: [metric('n-visits', 'Estimated Visits', 0), metric('n-keywords', 'Keywords', 1), metric('n-top3', 'Keywords in Positions 1\u20133', 4)], rows: listOf(countries, 'metrics').map(row => ({ name: countryName(String(row.country)) ?? String(row.country), values: [value(row.org_traffic), value(row.org_keywords), value(row.org_keywords_1_3)] })) });
  const bandsFor = (month: string): PayloadBand[] => { const row = buckets.get(month); return row ? BUCKETS.map(([name, field, color]) => ({ name, value: Number(row[field] ?? 0), color })).filter(band => band.value > 0) : []; }; const partial = incomplete(last, traffic);
  const change = compared?.values[0] && last.values[0] !== null ? (last.values[0] / compared.values[0] - 1) * 100 : null;
  return {
    ...base(data, query, 'estimated visits from Google in the United States'), kind: 'Traffic', subject: search ? 'Search Visibility' : 'Estimated Organic Traffic', context: 'estimated by Ahrefs, not measured', period: { start: shown[0].date, end: last.date }, asOf: monthName(last.date), previousLabel: compared ? monthName(compared.date) : undefined, metrics: arrange(metrics), totals: arrange(last.values), previous: compared ? arrange(compared.values) : metrics.map(() => null), now: shown.map(item => ({ date: item.date, values: arrange(item.values) })), before: [], tables, shareUnit: 'Estimated visits',
    bands: bandsFor(last.date), timelineBands: shown.map(item => ({ date: item.date, bands: bandsFor(item.date) })).filter(item => item.bands.length), bandNote: 'Discovered keywords by position. Ahrefs changes how many positions it checks, so the lower groups can move without a change in rankings.',
    ...(partial.length ? { provisional: partial[0] } : {}), ...(drops.length ? { flags: ['Large keyword change to confirm'] } : {}),
    notices: ['These visits are an Ahrefs estimate from keyword positions. For measured traffic, choose GA4 or Search Console as the source; the figures are not interchangeable.', ...(after ? [`Estimates are available from ${monthName(last.date)}.`] : []), ...partial, ...drops.map(entry => `Discovered keywords ${entry.change < 0 ? 'fell' : 'rose'} by ${Math.abs(entry.change * 100).toFixed(0)}% between ${monthName(entry.from.date)} and ${monthName(entry.item.date)}. A step this large can come from a change in what Ahrefs or Google covers, and is not a confirmed ${entry.change < 0 ? 'loss' : 'gain'}.`)],
    insights: [{ title: 'Estimate for the month', text: `Ahrefs estimates ${count(last.values[0] ?? 0)} organic visits from the United States for ${monthName(last.date)}${change === null ? '' : `, ${Math.abs(change).toFixed(1)}% ${change < 0 ? 'less' : 'more'} than for ${monthName(compared!.date)}`}.` }, ...(drops.length ? [{ title: 'Recommendation: confirm keyword changes first', text: 'Check the large steps in discovered keywords against Search Console clicks before treating them as a change in performance.' }] : [])],
  };
}

function backlinks(data: AhrefsData, query: AhrefsReportQuery): ReportPayload | ReportUnavailable {
  const domains = purchased(data, 'refdomains-history', query.range.end); const ratings = purchased(data, 'domain-rating-history', query.range.end); if (!domains || !ratings) return { unavailable: 'No Ahrefs backlink data is available yet.' };
  const rating = new Map(listOf(ratings, 'domain_ratings').map(row => [monthOf(row), value(row.domain_rating)])); const { shown, last, compared, after } = monthsFor(listOf(domains, 'refdomains').map(row => ({ date: monthOf(row), values: [value(row.refdomains), rating.get(monthOf(row)) ?? null] })), query.range);
  const stats = purchased(data, 'backlinks-stats', query.range.end); const live = (stats?.data.metrics ?? {}) as Record<string, unknown>;
  const metrics = [metric('b-domains', 'Referring Domains', 0, 'count', { description: 'Websites with at least one link to this website.' }), metric('b-rating', 'Domain Rating', 3, 'count', { description: 'Ahrefs score from 0 to 100 for the strength of a website\u2019s backlinks.' }), ...(stats ? [metric('b-live', 'Live Backlinks', 1, 'count', { description: `Counted on ${dateOf(stats)}.` }), metric('b-all', 'All-Time Backlinks', 6, 'count', { description: `Counted on ${dateOf(stats)}. Includes links that no longer exist.` })] : [])];
  const now = value(live.live); const ever = value(live.all_time); const extra: Value[] = stats ? [now, ever] : []; const none = extra.map(() => null);
  const list = (endpoint: string, field: string, table: Omit<PayloadTable, 'rows'>, row: (item: Record<string, unknown>) => PayloadRow): PayloadTable | null => { const item = purchased(data, endpoint, query.range.end); const rows = listOf(item, field); return item && rows.length ? { ...table, title: `${table.title}, ${dateOf(item)}`, ...listNote(item, rows), rows: rows.map(row) } : null; };
  const linkColumns = [metric('l-rating', 'Domain Rating of Source', 3)];
  const tables = [
    list('refdomains', 'refdomains', { tab: 'Referring domains', title: 'Referring domains with the highest rating', nameLabel: 'Website', noteLabel: 'First seen', metrics: [metric('r-rating', 'Domain Rating', 3), metric('r-links', 'Links', 0), metric('r-follow', 'Followed Links', 1)] }, row => ({ name: String(row.domain), note: `since ${String(row.first_seen ?? '').slice(0, 10)}`, values: [value(row.domain_rating), value(row.links_to_target), value(row.dofollow_links)] })),
    list('all-backlinks', 'backlinks', { tab: 'New and lost', title: 'New and lost backlinks', nameLabel: 'Linking page', noteLabel: 'Status', metrics: linkColumns }, row => ({ name: String(row.url_from), url: String(row.url_to ?? ''), note: [row.is_lost ? 'lost' : row.is_new ? 'new' : 'live', row.is_dofollow ? '' : 'nofollow'].filter(Boolean).join(', '), values: [value(row.domain_rating_source)] })),
    list('broken-backlinks', 'backlinks', { tab: 'Broken', title: 'Backlinks to pages that do not work', nameLabel: 'Linking page', noteLabel: 'Status', metrics: linkColumns }, row => ({ name: String(row.url_from), url: String(row.url_to ?? ''), note: `HTTP ${row.http_code_target ?? 'error'}`, values: [value(row.domain_rating_source)] })),
    list('anchors', 'anchors', { tab: 'Anchor texts', title: 'Link texts used most', nameLabel: 'Link text', metrics: [metric('x-links', 'Links', 0), metric('x-domains', 'Referring Domains', 1)] }, row => ({ name: String(row.anchor || '(no text)'), values: [value(row.links_to_target), value(row.refdomains)] })),
  ].filter((item): item is PayloadTable => item !== null);
  const broken = tables.find(item => item.tab === 'Broken'); const difference = compared?.values[0] !== null && compared && last.values[0] !== null ? last.values[0] - compared.values[0]! : null;
  return {
    ...base(data, query, 'links to the whole website, all countries'), kind: 'Traffic', subject: 'Backlink', context: 'links found by Ahrefs', period: { start: shown[0].date, end: last.date }, asOf: monthName(last.date), previousLabel: compared ? monthName(compared.date) : undefined, metrics, totals: [...last.values, ...extra], previous: compared ? [...compared.values, ...none] : metrics.map(() => null), now: shown.map(item => ({ ...item, values: [...item.values, ...none] })), before: [], tables,
    ...(incomplete(last, domains).length ? { provisional: incomplete(last, domains)[0] } : {}),
    notices: [...(after ? [`Figures are available from ${monthName(last.date)}.`] : []), ...incomplete(last, domains), ...(stats ? [`Referring domains and domain rating are for ${monthName(last.date)}. Backlink counts are as of ${dateOf(stats)}.`] : [])],
    insights: [{ title: 'Referring domains', text: `${count(last.values[0] ?? 0)} websites linked to this website in ${monthName(last.date)}${difference === null ? '' : `, ${count(Math.abs(difference))} ${difference < 0 ? 'fewer' : 'more'} than in ${monthName(compared!.date)}`}.` }, ...(broken ? [{ title: 'Recommendation: repair broken links', text: 'Redirect the addresses under Broken to a matching page. The linking websites already exist, so this recovers their value without new outreach.' }] : [])],
  };
}
