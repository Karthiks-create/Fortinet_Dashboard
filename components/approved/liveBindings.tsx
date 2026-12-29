'use client';
import { countryName } from '@/lib/country-names';
import { useEffect, useRef, useState } from 'react';
import { longDate, searchMetrics, type Filters, type Metric, type Report } from './reportData';
import { isHighImpressionLowCtr, lowCtrCriteria } from '@/lib/low-ctr';
import type { DataStatus } from '@/lib/data-status';
import type { SemrushRefreshStatus } from '@/lib/semrush-live-service';
import type { GscScopeId, GscScopeInfo } from '@/lib/gsc-scope';
import { toProblem, type Problem } from './providerBindings';
import { businessPeriod, formatRange, precedingRange } from '@/lib/reporting-periods';
import { countExactPositionOne, semrushPositionOne } from '@/lib/ranking-metrics';
import { fetchJsonCached, invalidateCachedJson, ReportRequestError } from '@/lib/client-response-cache';
import { loadGscReport } from '@/lib/gsc-loader';
import { GSC_LISTS, type GscListName } from '@/lib/gsc-report';

type GscPoint = {date: string; clicks:number; impressions:number; ctr:number; position:number};
type GscApiRow = { query?: string; page?: string; country?: string; device?: string; clicks:number; impressions:number; ctr:number; position:number };
/** Whether a list holds every row Search Console has, reported for each list on its own. */
type GscList = 'queries' | 'pages' | 'queryPages';
type GscCoverage = { truncated: boolean } & Partial<Record<GscList, { rows: number; truncated: boolean }>>;
type GscApiResponse = { /** The comparison period has no figures, or only a part of them. */ unavailable?: boolean; scope?: GscScopeInfo; totals:GscPoint; trend:GscPoint[]; queries:GscApiRow[]; pages:GscApiRow[]; queryPages?:GscApiRow[]; devices?:GscApiRow[]; countries?:GscApiRow[]; fetchedAt:string; origin?: 'live' | 'cache'; coverage?: GscCoverage; keywordTimeline?:{grain:string;truncated:boolean;intervals:Array<{start:string;end:string;observedKeywords:number;top3:number;top10:number;top20:number;top50:number;top100:number;positionBuckets:{positions1to3:number;positions4to10:number;positions11to20:number;positions21to50:number;positions51to100:number;above100:number};coverage:{rows:number;pages:number;truncated:boolean}}>}};
const values = (r:GscPoint) => [r.clicks,r.impressions,r.ctr*100,r.position];
const gscMetric = (id: string, label: string, unit: 'count'|'percent'|'rank' = 'count', lower = false, description?: string) => ({ ...searchMetrics[0], id, label, unit, lower, description, color: id === 'gsc-position-1' ? '#e52b25' : id === 'gsc-top-3' ? '#17796a' : id === 'gsc-top-10' ? '#20cbb9' : id === 'gsc-top-20' ? '#8dd7b9' : id === 'gsc-top-50' ? '#e9b359' : id === 'gsc-top-100' ? '#d39a2c' : searchMetrics[0].color });

/** Search Console is asked for final data only, so nothing shown here can still change. */
export const gscStatus = (current: Pick<GscApiResponse, 'fetchedAt' | 'origin'>, range: { start: string; end: string }): DataStatus => ({ source: 'GSC', origin: current.origin ?? 'cache', retrievedAt: current.fetchedAt ?? null, reportingDate: formatRange(range) });

const whole = (value: number) => Math.round(value).toLocaleString('en-US');
const showing = (count: number) => `Showing ${whole(count)} available records.`;
/** A longer list than could be retrieved. The totals are asked for separately and are always complete. */
const cut = (current: GscApiResponse, list: GscList) => Boolean(current.coverage?.[list]?.truncated);
/** Belongs to a table that shows the page of each keyword. */
const pageNote = (current: GscApiResponse) => (cut(current, 'queryPages') ? 'Page addresses are shown where available.' : '');
/** Search Console keeps about 16 months. An older period has no figures, or only those of its last days. */
const KEPT_DAYS = 470;
const beginsLate = (answer: GscApiResponse, start: string) => (answer.trend[0]?.date ?? '9999') > start && Date.now() - Date.parse(start) > KEPT_DAYS * 86_400_000;
export const isEmptyPeriod = (answer: GscApiResponse) => !answer.trend.length && !answer.totals.impressions;
/** Zeros or a part of the days would make every change wrong, so such a period is not compared with. */
export const comparablePeriod = (answer: GscApiResponse, start: string): GscApiResponse => (isEmptyPeriod(answer) || beginsLate(answer, start) ? { ...answer, unavailable: true, trend: [], queries: [], pages: [] } : answer);
const earlier = (previous: GscApiResponse, figures: number[]): (number | null)[] => figures.map(value => (previous.unavailable ? null : value));
/** Said in the details and in files when the selected period itself starts before the first day Google still has. */
export const firstDayNote = (answer: GscApiResponse, start: string) => (beginsLate(answer, start) && answer.trend.length ? [`Search Console has figures for this period from ${formatRange({ start: answer.trend[0].date, end: answer.trend[0].date })} on.`] : []);
const tableNote = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ') || undefined;
/** Which devices and countries the clicks come from. */
function breakdownInsight(current: GscApiResponse, devices: { name: string; values: number[] }[], countries: { name: string; values: number[] }[]) {
  const share = (row: { name: string; values: number[] } | undefined) => (row && current.totals.clicks ? `${row.name} (${Math.round(row.values[0] / current.totals.clicks * 100)}%)` : ''); const leaders = [share(devices[0]), share(countries[0])].filter(Boolean);
  return leaders.length ? [{ title: 'Devices and countries', text: `Most clicks come from ${leaders.join(' and ')}.` }] : [];
}

/** Readable names (countries by name, devices in title case), most clicks first. */
function breakdownRows(rows: GscApiRow[] | undefined, key: 'country' | 'device') {
  const label = (value: unknown) => { const raw = String(value ?? 'Unknown'); return key === 'country' ? countryName(raw) : raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase(); };
  return [...(rows ?? [])].sort((a, b) => b.clicks - a.clicks).map(row => ({ name: label(row[key]), url: '', values: [row.clicks, row.impressions, row.ctr * 100, row.position] }));
}

export function buildTrafficReport(current: GscApiResponse, previous: GscApiResponse, filters: Filters, start: string, previousLabel = 'the previous period'): Report {
  const clicks = gscMetric('organic-clicks', 'Organic Search Clicks', 'count', false, 'Google Search Console clicks from organic web search; not sessions or users.');
  const impressions = searchMetrics[1];
  const clickShare = gscMetric('click-share', 'Click Contribution', 'percent', false, 'Page clicks as a percentage of total organic search clicks in the selected period.');
  const clickChange = gscMetric('click-change', 'Click Change', 'count', false, 'Current page clicks minus the comparable previous-period page clicks.');
  const pageRows = (current.pages ?? []).map(row => ({ name: String(row.page ?? 'Unknown page'), url: String(row.page ?? ''), values: [row.clicks, current.totals.clicks ? row.clicks / current.totals.clicks * 100 : 0, row.impressions] }));
  const previousByPage = new Map((previous.pages ?? []).map(row => [row.page, row]));
  const movementRows = (current.pages ?? []).map(row => ({ name: String(row.page ?? 'Unknown page'), url: String(row.page ?? ''), delta: row.clicks - (previousByPage.get(row.page)?.clicks ?? 0), values: [row.clicks, row.clicks - (previousByPage.get(row.page)?.clicks ?? 0)] }));
  const movementMetrics = [clicks, clickChange];
  const gained = movementRows.filter(row => !previous.unavailable && row.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 20).map(({ delta: _delta, ...row }) => row);
  const lost = movementRows.filter(row => !previous.unavailable && row.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 20).map(({ delta: _delta, ...row }) => row);
  const breakdownMetrics = [gscMetric('breakdown-clicks', 'Clicks'), gscMetric('breakdown-impressions', 'Impressions'), gscMetric('breakdown-ctr', 'CTR', 'percent'), gscMetric('breakdown-position', 'Average Position', 'rank', true)];
  const pageCount = pageRows.length;
  const deviceRows = breakdownRows(current.devices, 'device');
  const countryRows = breakdownRows(current.countries, 'country');
  return {
    kind: 'Traffic', metrics: [clicks, impressions], totals: [current.totals.clicks, current.totals.impressions], previous: earlier(previous, [previous.totals.clicks, previous.totals.impressions]),
    now: current.trend.map(row => ({ date: row.date, values: [row.clicks, row.impressions] })), before: previous.trend.map(row => ({ date: row.date, values: [row.clicks, row.impressions] })),
    rows: pageRows, tableMetrics: [clicks, clickShare, impressions], supplementalTables: [
      gained.length ? { title: 'Pages gaining clicks', metrics: movementMetrics, rows: gained } : null,
      lost.length ? { title: 'Pages losing clicks', metrics: movementMetrics, rows: lost } : null,
      deviceRows.length ? { title: 'Organic clicks by device', metrics: breakdownMetrics, rows: deviceRows } : null,
      countryRows.length ? { title: 'Organic clicks by country', metrics: breakdownMetrics, rows: countryRows } : null,
    ].filter(Boolean) as Report['supplementalTables'],
    insights: [
      { title: 'Organic search clicks', text: `${current.totals.clicks.toLocaleString()} clicks in the selected period${previous.unavailable ? '' : `, compared with ${previous.totals.clicks.toLocaleString()} in ${previousLabel}`}. GSC clicks are not sessions or users.` },
      { title: 'Landing pages', text: `${pageCount.toLocaleString()} pages appeared in search results. The table shows each page's share of the clicks in the selected period.` },
      ...breakdownInsight(current, deviceRows, countryRows),
    ],
    disclaimer: `Google Search Console · finalized data · clicks are not sessions or users`,
    tableNote: tableNote(cut(current, 'pages') && showing(pageCount)), tableTitle: 'Top organic landing pages by clicks', timelineTitle: 'Organic Click Trend', distributionDescription: 'Page click contribution within the selected organic-search period.',
  };
}

export function buildSearchMetricsReport(current: GscApiResponse, previous: GscApiResponse, filters: Filters, start: string): Report {
  // The page that brought the keyword the most clicks.
  const topPages = new Map<string | undefined, GscApiRow>();
  for (const row of current.queryPages ?? []) { const best = topPages.get(row.query); if (!best || row.clicks > best.clicks || (row.clicks === best.clicks && row.impressions > best.impressions)) topPages.set(row.query, row); }
  const queryPages = new Map([...topPages].map(([query, row]) => [query, row.page ?? '']));
  const rows = (current.queries ?? []).map(row => ({ name: String(row.query ?? 'Unknown query'), url: queryPages.get(row.query) ?? '', values: [row.clicks, row.impressions, row.ctr * 100, row.position] }));
  const criteria = lowCtrCriteria(current.queries ?? []);
  const opportunities = (current.queries ?? []).filter(row => isHighImpressionLowCtr(row, criteria)).sort((a, b) => b.impressions - a.impressions).slice(0, 5);
  const breakdownMetrics = [gscMetric('breakdown-clicks', 'Clicks'), gscMetric('breakdown-impressions', 'Impressions'), gscMetric('breakdown-ctr', 'CTR', 'percent'), gscMetric('breakdown-position', 'Average Position', 'rank', true)];
  const deviceRows = breakdownRows(current.devices, 'device');
  const countryRows = breakdownRows(current.countries, 'country');
  return {
    kind: 'Search Metrics', metrics: searchMetrics, totals: values(current.totals), previous: earlier(previous, values(previous.totals)),
    now: current.trend.map(row => ({ date: row.date, values: values(row) })), before: previous.trend.map(row => ({ date: row.date, values: values(row) })),
    rows, tableMetrics: searchMetrics, insights: [
      { title: 'Search visibility', text: `${current.totals.impressions.toLocaleString()} impressions and ${current.totals.clicks.toLocaleString()} clicks in the selected period.` },
      { title: 'CTR opportunities', text: opportunities.length ? `Queries with high impressions and below-average CTR (${(criteria.maxCtr * 100).toFixed(2)}%): ${opportunities.map(row => String(row.query ?? 'Unknown')).join(', ')}.` : 'No query combines high impressions with a below-average CTR in this period.' },
      ...breakdownInsight(current, deviceRows, countryRows),
    ],
    supplementalTables: [
      current.pages?.length ? { title: 'Search performance by page', note: tableNote(cut(current, 'pages') && showing(current.pages.length)), metrics: breakdownMetrics, rows: current.pages.map(row => ({ name: String(row.page ?? 'Unknown page'), url: String(row.page ?? ''), values: [row.clicks, row.impressions, row.ctr * 100, row.position] })) } : null,
      deviceRows.length ? { title: 'Search performance by device', metrics: breakdownMetrics, rows: deviceRows } : null,
      countryRows.length ? { title: 'Search performance by country', metrics: breakdownMetrics, rows: countryRows } : null,
    ].filter(Boolean) as Report['supplementalTables'],
    disclaimer: `Google Search Console · finalized data · keyword counts include observed searches only`,
    tableNote: tableNote(cut(current, 'queries') && showing(rows.length), pageNote(current)), tableTitle: 'Keyword-level search performance', timelineTitle: 'Search Visibility, CTR and Position Trend', distributionDescription: 'GSC search metrics by observed query; average position is weighted by impressions in the KPI summary.',
  };
}
/** Ranking keywords of the whole website, or of one part of it when the answer has a scope. */
export function buildKeywordsReport(current: GscApiResponse, previous: GscApiResponse, filters: Filters, start: string, previousLabel?: string): Report {
  const rows = current.queries ?? [];
  const bands = [['Positions 1–3', 0, 3, '#17796a'], ['Positions 4–10', 3, 10, '#20cbb9'], ['Positions 11–20', 10, 20, '#8dd7b9'], ['Positions 21–50', 20, 50, '#e9b359'], ['Positions 51–100', 50, 100, '#d39a2c'], ['Positions above 100', 100, Number.POSITIVE_INFINITY, '#a0640b']].map(([name, min, max, color]) => ({ name: String(name), value: rows.filter(row => row.position > Number(min) && row.position <= Number(max)).length, color: String(color) })).filter(item => item.value > 0);
  const top = (limit:number) => rows.filter(row => row.position > 0 && row.position <= limit).length;
  const previousRows = previous.queries ?? [];
  const previousTop = (limit:number) => previousRows.filter(row => row.position > 0 && row.position <= limit).length;
  const positionOne = countExactPositionOne(rows);
  const previousPositionOne = countExactPositionOne(previousRows);
  const metrics = [gscMetric('gsc-position-1', 'Position 1', 'count', false, 'Exact average position of 1 in returned GSC query rows. Values such as 1.4 are excluded.'), gscMetric('gsc-top-3', 'Top 3'), gscMetric('gsc-top-10', 'Top 10'), gscMetric('gsc-top-20', 'Top 20'), gscMetric('gsc-top-50', 'Top 50'), gscMetric('gsc-top-100', 'Top 100')];
  const totals = [positionOne, top(3), top(10), top(20), top(50), top(100)];
  const previousTotals = [previousPositionOne, previousTop(3), previousTop(10), previousTop(20), previousTop(50), previousTop(100)];
  const observed = new Set(rows.map(row => row.query));
  const previousByQuery = new Map(previousRows.map(row => [row.query, row]));
  const improved = rows.filter(row => { const before = previousByQuery.get(row.query); return before && row.position < before.position; }).length;
  const declined = rows.filter(row => { const before = previousByQuery.get(row.query); return before && row.position > before.position; }).length;
  const unchanged = rows.filter(row => { const before = previousByQuery.get(row.query); return before && row.position === before.position; }).length;
  const newObserved = rows.filter(row => !previousByQuery.has(row.query)).length;
  const noLongerObserved = previousRows.filter(row => !observed.has(row.query)).length;
  const overlapping = rows.map(row => ({ current: row, before: previousByQuery.get(row.query) })).filter(item => item.before);
  const positionDelta = overlapping.reduce((sum, item) => sum + ((item.before?.position ?? item.current.position) - item.current.position), 0);
  const clicksDelta = overlapping.reduce((sum, item) => sum + item.current.clicks - (item.before?.clicks ?? 0), 0);
  const impressionsDelta = overlapping.reduce((sum, item) => sum + item.current.impressions - (item.before?.impressions ?? 0), 0);
  const tableMetrics = [gscMetric('gsc-position', 'Average Position', 'rank', true), gscMetric('gsc-clicks', 'Clicks'), gscMetric('gsc-impressions', 'Impressions'), gscMetric('gsc-ctr', 'CTR', 'percent')];
  const urlsByQuery = new Map<string, string[]>();
  // Pages with the most clicks first.
  for (const row of [...(current.queryPages ?? [])].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)) {
    if (!row.query || !row.page) continue;
    const urls = urlsByQuery.get(row.query) ?? [];
    if (!urls.includes(row.page)) urls.push(row.page);
    urlsByQuery.set(row.query, urls);
  }
  const tableRows = rows.map(row => { const urls = urlsByQuery.get(String(row.query)) ?? []; return { name: String(row.query ?? 'Unknown query'), url: urls[0] ?? '', urls, values: [row.position, row.clicks, row.impressions, row.ctr * 100] }; });
  const intervalRows = current.keywordTimeline?.intervals ?? [];
  const timelineEntries = intervalRows.map(interval => ({ date: interval.start, values: [Number.NaN, interval.top3, interval.top10, interval.top20, interval.top50, interval.top100] }));
  const partial = cut(current, 'queries') || cut(previous, 'queries'); const largest = Math.max(0, ...intervalRows.filter(interval => interval.coverage.truncated).map(interval => interval.coverage.rows)); const lastInterval = intervalRows.at(-1);
  // Counts of a list that is not complete are minimums, so the details say what they are based on.
  const notices = [
    ...(partial ? [`Keyword counts are based on ${cut(current, 'queries') ? `the ${whole(rows.length)} available keywords` : 'the available keywords'}${cut(previous, 'queries') ? ` and, for the comparison, on ${whole(previousRows.length)}` : ''}, so they are minimums. Clicks, impressions, CTR and position of each keyword are exact.`] : []),
    ...(largest ? [`Keyword counts over time are based on up to ${whole(largest)} available keywords per interval.`] : []),
    ...(current.keywordTimeline?.truncated && lastInterval ? [`The chart over time covers the days up to ${formatRange({ start: lastInterval.end, end: lastInterval.end })}.`] : []),
  ];
  const timelineBands = intervalRows.map(interval => ({ date: interval.start, bands: [['Positions 1–3', interval.positionBuckets.positions1to3, '#17796a'], ['Positions 4–10', interval.positionBuckets.positions4to10, '#20cbb9'], ['Positions 11–20', interval.positionBuckets.positions11to20, '#8dd7b9'], ['Positions 21–50', interval.positionBuckets.positions21to50, '#e9b359'], ['Positions 51–100', interval.positionBuckets.positions51to100, '#d39a2c'], ['Positions above 100', interval.positionBuckets.above100, '#a0640b']].map(([name, value, color]) => ({ name: String(name), value: Number(value), color: String(color) })).filter(band => band.value > 0) }));
  return {status:gscStatus(current,filters),kind:'Keywords',metrics,totals,previous:earlier(previous, previousTotals),previousLabel,now:timelineEntries.length ? timelineEntries : [{date:filters.end,values:totals}],before:timelineEntries.length || previous.unavailable ? [] : [{date:start,values:previousTotals}],rows:tableRows,keywordRows:tableRows,tableMetrics,bands,timelineBands,keywordChanges:previous.unavailable ? undefined : {categories:[{name:'Improved',value:improved,color:'#17796a'},{name:'Declined',value:-declined,color:'#c0403a'},{name:'Unchanged',value:unchanged,color:'#82958b'},{name:'Newly observed',value:newObserved,color:'#3366e8'},{name:'No longer observed',value:-noLongerObserved,color:'#a0640b'}],positionDelta,clicksDelta,impressionsDelta,limited:partial},insights:[{title:'Observed GSC ranking keywords',text:`${rows.length.toLocaleString()} distinct queries in the selected period. These are observed queries, not an absolute Google keyword count.`},...(timelineEntries.length ? [{title:'Rankings over time',text:`The chart has ${timelineEntries.length} ${filters.grain.toLowerCase()} interval${timelineEntries.length === 1 ? '' : 's'}. Counts are distinct observed queries within each interval.`}] : []),...(previous.unavailable ? [] : [{title:'Comparable period movement',text:`${improved} improved and ${declined} declined among overlapping observed queries; ${newObserved} were newly observed. Missing queries are not treated as lost rankings.`}])],disclaimer:`Google Search Console · finalized data · keyword counts include observed searches only`,notices,tableNote:tableNote(cut(current,'queries') && showing(rows.length),pageNote(current)),tableTitle:'Observed query performance',distributionTitle:'Observed ranking distribution',distributionDescription:'Mutually exclusive buckets based on unrounded GSC average position.'};
}

const SCOPE_NAME: Record<GscScopeId, string> = { cyber: 'Cyberglossary', 'cyber-category': 'Cyberglossary', primary: 'Primary', 'cyber-primary': 'Cyberglossary Primary', 'articles-primary': 'Articles Primary' };
/** Adds what belongs to a part of the website: its totals, pages and categories, and how it was selected. */
export function scopedReport(report: Report, current: GscApiResponse, previous: GscApiResponse): Report {
  const scope = current.scope!; const section = scope.id.startsWith('cyber') ? 'Cyberglossary' : scope.id === 'articles-primary' ? 'Articles' : null; const name = [SCOPE_NAME[scope.id], scope.category?.name].filter(Boolean).join(' ');
  const named = (current.queries ?? []).reduce((sum, row) => sum + row.clicks, 0); const share = current.totals.clicks ? Math.round(named / current.totals.clicks * 100) : 100; const performance = [gscMetric('breakdown-clicks', 'Clicks'), gscMetric('breakdown-impressions', 'Impressions'), gscMetric('breakdown-ctr', 'CTR', 'percent'), gscMetric('breakdown-position', 'Average Position', 'rank', true)];
  const before = new Map((previous.scope?.categories ?? []).map(row => [row.id, row])); const tables: NonNullable<Report['supplementalTables']> = [];
  if (scope.categories?.length) tables.push({ tab: 'Categories', title: 'Cyberglossary keywords by category', nameLabel: 'Category', note: tableNote(cut(current, 'queryPages') && `Keyword counts are based on the ${whole(current.queryPages?.length ?? 0)} available keyword and page pairs, so they are minimums. Clicks and impressions include every page.`), metrics: [gscMetric('category-keywords', 'Keywords'), gscMetric('category-top-10', 'Keywords in Top 10'), gscMetric('category-clicks', 'Clicks'), ...(previous.unavailable ? [] : [gscMetric('category-click-change', 'Click Change')]), gscMetric('category-impressions', 'Impressions')], rows: scope.categories.map(row => ({ name: row.name, url: '', values: [row.keywords, row.top10, row.clicks, ...(previous.unavailable ? [] : [row.clicks - (before.get(row.id)?.clicks ?? 0)]), row.impressions] })) });
  if (current.pages?.length) tables.push({ tab: 'Pages', title: `${name} pages by clicks`, nameLabel: 'Page', showUrl: false, note: tableNote(cut(current, 'pages') && showing(current.pages.length)), metrics: performance, rows: current.pages.map(row => ({ name: String(row.page ?? 'Unknown page'), url: String(row.page ?? ''), values: [row.clicks, row.impressions, row.ctr * 100, row.position] })) });
  const notices = [
    ...(report.notices ?? []),
    ...(section ? [`Keywords belong to ${section === 'Articles' ? 'Articles' : 'the Cyberglossary'} when they led to a page under /resources/${section.toLowerCase()}, in any language version. Search Console applied this filter, so positions are averages over these pages only.`] : []),
    ...(section && !scope.approved ? ['Google lists more rare searches when a report covers one part of the website. Keyword counts here can therefore be higher than in Overall Keywords and must not be compared with them. Clicks and impressions are complete in both.'] : []),
    ...(scope.approved ? [`Primary keywords are the ${whole(scope.approved.count)} keywords approved on ${scope.approved.approvedOn}. ${whole(current.queries?.length ?? 0)} of them were seen in this period.`] : []),
    ...(scope.categories || scope.category ? ['Categories come from words in the page address. A page can belong to several, so category figures do not add up to the total.'] : []),
    ...(!scope.approved && share < 100 ? [`Google does not name rare searches. The listed keywords bring ${share}% of the clicks; totals, pages and category clicks include all of them.`] : []),
  ];
  const [first, ...others] = report.insights;
  return { ...report, subject: `${name} Keyword`, notices, ...(scope.topics ? { categories: scope.topics } : {}), supplementalTables: tables,
    insights: [{ title: `${name} performance`, text: `${whole(current.totals.clicks)} clicks and ${whole(current.totals.impressions)} impressions in the selected period${previous.unavailable ? '' : `, compared with ${whole(previous.totals.clicks)} clicks and ${whole(previous.totals.impressions)} impressions in ${report.previousLabel ?? 'the previous period'}`}.` }, first, ...others] };
}

/** The lists each report shows. A comparison needs only what a change is calculated from. */
const SUMMARY = ['totals', 'date'] as const;
export const gscLists = (mode: 'keywords' | 'traffic' | 'search', scoped: boolean): { selected: GscListName[]; before: GscListName[] } =>
  mode === 'traffic' ? { selected: [...SUMMARY, 'page', 'device', 'country'], before: [...SUMMARY, 'page'] }
    : mode === 'search' ? { selected: [...GSC_LISTS], before: [...SUMMARY] }
      : { selected: [...SUMMARY, 'query', 'query,page', ...(scoped ? ['page' as const] : [])], before: [...SUMMARY, 'query', ...(scoped ? ['page' as const] : [])] };

export function useLiveReport(filters:Filters, enabled:boolean, mode: 'keywords'|'traffic'|'search' = 'search', scope?: GscScopeId) {
  const renew = useRef(false); const category = scope === 'cyber-category' ? filters.options?.category : undefined;
  const [report,setReport]=useState<Report|null>(null);
  const [problem,setProblem]=useState<Problem | null>(null);
  const [missing,setMissing]=useState(false);
  const [loading,setLoading]=useState(false);
  const [revision,setRevision]=useState(0);
  const [loadedFilters,setLoadedFilters]=useState<Filters | null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    setProblem(null);
    if(!enabled) {setLoading(false); return;}
    setLoading(true); const fresh = renew.current; renew.current = false;
    async function load() {
      // Whole-month reports compare with complete calendar months; other ranges with the same number of days.
      const {start,end}=precedingRange({start:filters.start,end:filters.end});
      const previousLabel=businessPeriod({start,end});
      try {
        const part = { scope, category, fresh }; const lists = gscLists(mode, Boolean(scope));
        const [current,before]=await Promise.all([
          loadGscReport({ ...part, start: filters.start, end: filters.end, timeline: mode === 'keywords' ? filters.grain : undefined, lists: lists.selected }, controller.signal),
          loadGscReport({ ...part, start, end, lists: lists.before }, controller.signal),
        ]) as unknown as [GscApiResponse, GscApiResponse];
        if(controller.signal.aborted)return;
        setMissing(isEmptyPeriod(current));
        if (isEmptyPeriod(current)) { setReport(null); setLoadedFilters(filters); return; }
        const previous = comparablePeriod(before, start); const daysNote = firstDayNote(current, filters.start);
        const withNote = (report: Report): Report => (daysNote.length ? { ...report, notices: [...daysNote, ...(report.notices ?? [])] } : report);
        if (mode === 'keywords') {
          const base = buildKeywordsReport(current, previous, filters, start, previousLabel);
          setReport(withNote(current.scope ? scopedReport(base, current, previous) : base));
          setLoadedFilters(filters);
        } else {
          setReport(withNote({ ...(mode === 'traffic' ? buildTrafficReport(current, previous, filters, start, previousLabel) : buildSearchMetricsReport(current, previous, filters, start)), previousLabel, status: gscStatus(current, filters) }));
          setLoadedFilters(filters);
        }
      }catch(e){if(!controller.signal.aborted)setProblem(toProblem(e,'Search Console did not answer. Please try again in a moment.'));}
      finally{if(!controller.signal.aborted)setLoading(false);}
    }
    void load();
    return ()=>controller.abort();
  },[filters.start,filters.end,filters.grain,filters,enabled,revision,mode,scope,category]);
  /** `fresh` asks Search Console again; otherwise the copy kept by the server is used while there is one. */
  return {report,problem,missing,loading,loadedFilters,refresh:(fresh = false)=>{ invalidateCachedJson('/api/gsc?'); renew.current = fresh; setRevision(v=>v+1); }};
}

const semrushMetric = (id: string, label: string, color: string, lower = false, unit: Metric['unit'] = 'count', description?: string) => ({ ...searchMetrics[0], id, label, color, tint: '#f4f0ff', lower, unit, description });
function semrushValue(row: Record<string, unknown> | undefined, key: string) {
  if (!row) return Number.NaN;
  const value = key === 'organic_cost' ? row.organic_cost ?? row.organic_traffic_cost : row[key];
  return Number(value);
}
function semrushContentCategory(url: string): 'Cyberglossary' | 'Articles' | undefined {
  const path = url.toLowerCase();
  if (path.includes('/resources/cyberglossary/')) return 'Cyberglossary';
  if (path.includes('/resources/articles/')) return 'Articles';
  return undefined;
}
/** Semrush names its databases after countries, with "uk" for the United Kingdom. */
const semrushCountry = (database: string) => { const code = database.trim().toUpperCase(); try { return /^[A-Z]{2}$/.test(code) ? new Intl.DisplayNames('en', { type: 'region' }).of(code === 'UK' ? 'GB' : code) ?? code : database; } catch { return database; } };
export type SemrushLiveStatus = SemrushRefreshStatus;
type SemrushSnapshotResponse = {
  message?: string;
  periods: Array<{
    snapshotType: 'historical' | 'current';
    period: string | null;
    reportingPeriod: string | null;
    coverage: 'complete' | 'limited';
    retrievedAt: string; oldestRetrievedAt?: string;
    data?: Record<string, unknown>[];
    datasets?: Array<{
      report: string;
      rows: Record<string, unknown>[];
      reportingPeriod: string | null;
      coverage: 'complete' | 'limited';
      retrievedAt: string;
    }>;
  }>;
  live?: SemrushLiveStatus;
};
/** A value the snapshot does not contain is not zero. */
const figure = (row: Record<string, unknown>, ...names: string[]) => { const raw = names.map(name => row[name]).find(value => value !== undefined && value !== null && value !== ''); return raw === undefined ? Number.NaN : Number(raw); };
/** The day Semrush gives for a row: "date" of a country or month, "timestamp" (seconds) of a keyword. Not every list has one. */
export const semrushDay = (row: Record<string, unknown>) => { const digits = String(row.date ?? '').replace(/-/g, ''); const seconds = Number(row.timestamp); return /^\d{8}$/.test(digits) ? Date.parse(`${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`) : seconds > 1e9 ? Math.floor(seconds / 86_400) * 86_400_000 : Number.NaN; };
/** What the dates of a list of the latest data are; without dates of its own, the day it was retrieved. */
export function semrushDates(rows: Record<string, unknown>[], retrievedAt: string, keywords = false) {
  const days = rows.map(semrushDay).filter(Number.isFinite); const day = (value: number) => longDate(new Date(value).toISOString().slice(0, 10)); const first = day(days.length ? Math.min(...days) : Date.parse(retrievedAt)); const last = days.length ? day(Math.max(...days)) : first;
  return !days.length ? `Latest data available on ${first}.` : `${keywords ? 'Semrush last checked these keywords' : 'Semrush data'} ${first === last ? `${keywords ? 'on' : 'of'} ${first}` : `${keywords ? 'between' : 'from'} ${first} ${keywords ? 'and' : 'to'} ${last}`}.`;
}
const monthName = (value: string) => new Date(`${value}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** Snapshots are saved copies. Only a snapshot retrieved by a confirmed request in this view counts as live. */
export function semrushStatus(source: Pick<SemrushSnapshotResponse['periods'][number], 'snapshotType' | 'reportingPeriod' | 'retrievedAt' | 'oldestRetrievedAt'>[], liveAt: string | null): DataStatus {
  const dates = source.flatMap(item => [item.retrievedAt, item.oldestRetrievedAt ?? item.retrievedAt]).sort(); const latest = source.at(-1)!.snapshotType === 'current';
  const months = source.map(item => item.reportingPeriod).filter((value): value is string => Boolean(value)).map(monthName);
  return {
    source: 'Semrush', origin: liveAt && liveAt === dates.at(-1) ? 'live' : 'stored', retrievedAt: dates.at(-1) ?? null, ...(dates[0] !== dates.at(-1) ? { oldestRetrievedAt: dates[0] } : {}),
    reportingDate: latest ? 'Latest available data' : months.length > 1 ? `${months[0]} to ${months.at(-1)}` : months[0] ?? 'Not recorded',
  };
}
export function useSemrushReport(filters: Filters, enabled: boolean, mode: 'keywords' | 'traffic' | 'search' = 'keywords') {
  const [report, setReport] = useState<Report|null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [missing, setMissing] = useState(false);
  const [liveAt, setLiveAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [live, setLive] = useState<SemrushLiveStatus | null>(null);
  const [loadedFilters, setLoadedFilters] = useState<Filters | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    if (!enabled) { setProblem(null); setLoading(false); return () => controller.abort(); }
    setLoading(true); setProblem(null); setMissing(false);
    fetchJsonCached<SemrushSnapshotResponse>('/api/semrush/snapshot?data=1', controller.signal, 'The Semrush data could not be loaded. Please try again in a moment.').then(body => {
      if (controller.signal.aborted) return;
      setLive(body.live ?? null);
      const current = body.periods.find(item => item.snapshotType === 'current' && item.data?.length);
      const available = body.periods.filter(item => item.snapshotType === 'historical' && item.data?.length && item.reportingPeriod && item.reportingPeriod >= filters.start.slice(0, 7) && item.reportingPeriod <= filters.end.slice(0, 7));
      const source = filters.semrushSnapshot === 'current'
        ? (current ? [current] : [])
        : available;
      // Another month is not shown in place of the selected one.
      if (!source.length) { if (body.message || !body.periods.length) throw new ReportRequestError(body.message ?? 'No Semrush data is available yet.', 503); setReport(null); setMissing(true); return; }
      const keywordsOf = (item: SemrushSnapshotResponse['periods'][number]) => (item.data ?? []).slice(1).filter(row => typeof row.keyword === 'string' && row.keyword.trim());
      // The newest month that has a list supplies it, as the key metrics are for the newest month too. Lists of several months would repeat keywords.
      const newest = [...source].reverse(); const listed = mode !== 'traffic' ? newest.find(item => keywordsOf(item).length) : undefined; const keywordRows = listed ? keywordsOf(listed) : [];
      const keys = mode === 'search' ? [
        ['organic_keywords', semrushMetric('organic-keywords', 'Organic Keywords', '#17796a')],
        ['organic_traffic', semrushMetric('organic-traffic', 'Estimated Organic Traffic', '#078887')],
        ['organic_cost', semrushMetric('organic-traffic-cost', 'Organic Traffic Cost', '#a0640b')],
        ['rank', semrushMetric('semrush-rank', 'Semrush Rank', '#7953bd', true)],
      ] as const : mode === 'traffic' ? [
        ['organic_traffic', semrushMetric('organic-traffic', 'Estimated Organic Traffic', '#078887')],
        ['organic_cost', semrushMetric('organic-traffic-cost', 'Organic Traffic Cost', '#a0640b')],
        ['organic_keywords', semrushMetric('organic-keywords', 'Ranking Keywords', '#17796a')],
        ['rank', semrushMetric('semrush-rank', 'Semrush Rank', '#7953bd', true)],
      ] as const : [
        ['organic_keywords', semrushMetric('organic-keywords', 'Ranking Keywords', '#17796a')],
        ['organic_traffic', semrushMetric('organic-traffic', 'Estimated Organic Traffic', '#078887')],
        ['rank', semrushMetric('semrush-rank', 'Semrush Rank', '#a0640b', true)],
        ['avg_position', semrushMetric('average-position', 'Average Position', '#7953bd', true, 'rank')],
      ] as const;
      const supported = keys.filter(([key]) => source.some(item => {
        const value = semrushValue(item.data?.[0], key);
        return Number.isFinite(value);
      }));
      if (!supported.length) throw new ReportRequestError('No Semrush data is available for this selection.', 503);
      const positionOneOf = (item: SemrushSnapshotResponse['periods'][number]) => semrushPositionOne(keywordsOf(item).filter((row, index, all) => all.findIndex(other => other.keyword === row.keyword && Number(other.position) === Number(row.position)) === index).map(row => ({ position: row.position === null || row.position === '' ? undefined : Number(row.position) })));
      const positionOneSample = mode === 'keywords' ? positionOneOf(source.at(-1)!) : null;
      const isCurrentOnly = source.length === 1 && source[0].snapshotType === 'current';
      const entries = source.map(item => {
        const rawDate = String(item.data?.[0]?.date ?? '');
        const sourceDate = /^\d{8}$/.test(rawDate) ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}` : null;
        return { date: sourceDate ?? (item.snapshotType === 'current' ? 'latest' : `${item.reportingPeriod}-01`), values: [ ...(mode === 'keywords' ? [positionOneOf(item) ?? Number.NaN] : []), ...supported.map(([key]) => semrushValue(item.data?.[0], key)) ] };
      });
      const isCurrent = isCurrentOnly;
      const latest = entries.at(-1)?.values ?? [];
      const positionOneMetric = semrushMetric('semrush-position-1', positionOneSample === null ? 'Position 1' : 'Position 1 (listed keywords)', '#e52b25', false, 'count', positionOneSample === null ? 'Semrush gives positions 1 to 3 together for the whole website.' : 'Keywords in position 1 among those in the Keywords table, not of the whole website.');
      const metrics = mode === 'keywords' ? [positionOneMetric, ...supported.map(([, metric]) => metric)] : supported.map(([, metric]) => metric);
      const bands = ([['Positions 1–3', ['1_3'], '#17796a'], ['Positions 4–10', ['4_10'], '#20cbb9'], ['Positions 11–20', ['11_20'], '#8dd7b9'], ['Positions 21–50', ['21_30', '31_40', '41_50'], '#e9b359'], ['Positions 51–100', ['51_60', '61_70', '71_80', '81_90', '91_100'], '#a0640b']] as [string, string[], string][])
        .map(([name, ranges, color]) => ({ name, color, value: ranges.reduce((sum, range) => sum + Number(source.at(-1)?.data?.[0]?.[`positions_${range}`] ?? 0), 0) }))
        .filter(item => item.value > 0);
      // A list that Semrush did not mark as complete: the table says how many records it shows.
      const listNote = (coverage: string | undefined, rows: number, month?: string | null, dates?: string | false) => tableNote(coverage !== 'complete' && showing(rows), dates ?? false, source.length > 1 && Boolean(month) && `Figures for ${monthName(month!)}.`);
      const coverageDataset = newest.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'resource_organic_unique');
      const subdomainDataset = newest.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'domain_organic_subdomains');
      const competitorDataset = newest.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'domain_organic_organic');
      const dataset = (id: string) => newest.flatMap(item => item.datasets ?? []).find(item => item.report === id && item.rows.length);
      const datesOf = (item: { rows: Record<string, unknown>[]; retrievedAt: string }, keywords = false) => isCurrentOnly && semrushDates(item.rows, item.retrievedAt, keywords); const checked = semrushMetric('last-checked', 'Last Checked', '#64748b', false, 'date', 'The day Semrush last checked this keyword.');
      const positionColumns = [semrushMetric('change-position', 'Position', '#7953bd', true), semrushMetric('change-previous', 'Previous Position', '#a0640b', true), semrushMetric('change-volume', 'Search Volume', '#17796a')];
      const changeTables = ([['new', 'New keywords'], ['lost', 'Lost keywords'], ['rise', 'Improved keywords'], ['fall', 'Declined keywords']] as const).flatMap(([kind, title]) => { const found = dataset(`resource_organic_${kind}`); const dated = found?.rows.some(row => Number.isFinite(semrushDay(row))); return found ? [{ title, tab: title.replace(' keywords', ''), nameLabel: 'Keyword', showUrl: true, note: listNote(found.coverage, found.rows.length, found.reportingPeriod, datesOf(found, true)), metrics: dated ? [...positionColumns, checked] : positionColumns, rows: found.rows.map(row => ({ name: String(row.keyword ?? ''), url: String(row.url ?? ''), values: [kind === 'lost' ? Number.NaN : figure(row, 'position') || Number.NaN, kind === 'new' ? Number.NaN : figure(row, 'previous_position') || Number.NaN, figure(row, 'search_volume', 'volume'), ...(dated ? [semrushDay(row)] : [])] })) }] : []; });
      const history = dataset('resource_rank_history'); const countries = dataset('domain_ranks'); const gap = dataset('domain_domains'); const totalsColumns = [semrushMetric('table-keywords', 'Ranking Keywords', '#17796a'), semrushMetric('table-traffic', 'Estimated Traffic', '#078887'), semrushMetric('table-rank', 'Semrush Rank', '#7953bd', true)]; const totalsOf = (row: Record<string, unknown>) => [figure(row, 'organic_keywords'), figure(row, 'organic_traffic'), figure(row, 'rank')];
      const monthOf = (row: Record<string, unknown>) => { const digits = String(row.date ?? '').replace(/-/g, ''); return /^\d{8}$/.test(digits) ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}` : ''; }; const months = (history?.rows ?? []).filter(row => monthOf(row) && monthOf(row) < history!.retrievedAt.slice(0, 7)).sort((a, b) => monthOf(b).localeCompare(monthOf(a)));
      const rivals = [...new Set((gap?.rows ?? []).flatMap(row => Object.keys(row).filter(key => key.startsWith('position:'))))];
      const widerTables = [
        months.length ? { title: 'Estimates by month', tab: 'Months', nameLabel: 'Month', metrics: totalsColumns, rows: months.map(row => ({ name: monthName(monthOf(row)), url: '', values: totalsOf(row) })) } : null,
        countries ? { title: 'Estimates by country', tab: 'Countries', nameLabel: 'Country', note: listNote(countries.coverage, countries.rows.length, null, datesOf(countries)), metrics: totalsColumns, rows: countries.rows.map(row => ({ name: semrushCountry(String(row.database ?? '')), url: '', values: totalsOf(row) })) } : null,
        gap && mode === 'search' ? { title: 'Keywords only competitors rank for', tab: 'Keyword gap', nameLabel: 'Keyword', note: listNote(gap.coverage, gap.rows.length), metrics: [...rivals.map((key, index) => semrushMetric(`gap-${index}`, `Position of ${key.slice('position:'.length)}`, '#7953bd', true)), semrushMetric('gap-volume', 'Search Volume', '#17796a')], rows: gap.rows.map(row => ({ name: String(row.keyword ?? ''), url: '', values: [...rivals.map(key => figure(row, key) || Number.NaN), figure(row, 'search_volume')] })) } : null,
      ].filter(item => item !== null);
      // Only columns the snapshot contains: a missing value is not zero.
      const keywordColumns = ([
        [['position'], semrushMetric('keyword-position', 'Position', '#7953bd', true)],
        [['search_volume', 'volume'], semrushMetric('keyword-volume', 'Search Volume', '#a0640b')],
        [['traffic'], semrushMetric('keyword-traffic', 'Estimated Traffic', '#17796a', false, 'count', 'Estimated monthly visits from this keyword.')],
        [['cpc'], semrushMetric('keyword-cpc', 'CPC', '#078887', false, 'rank')],
        [['traffic_share'], semrushMetric('keyword-traffic-share', 'Traffic Share', '#17796a', false, 'percent', 'Share of the estimated organic traffic of the whole domain.')],
        [['traffic_cost'], semrushMetric('keyword-traffic-cost', 'Traffic Cost', '#d39a2c')],
        [['competition'], semrushMetric('keyword-competition', 'Competition', '#64748b', false, 'rank')],
        [['number_of_results', 'results'], semrushMetric('keyword-results', 'Number of Results', '#7953bd')],
        [['timestamp'], checked],
      ] as const).map(([keys, metric]) => ({ metric, value: (row: Record<string, unknown>) => { if (metric === checked) return semrushDay(row); const raw = keys.map(key => row[key]).find(item => item !== undefined && item !== null && item !== ''); return raw === undefined ? Number.NaN : Number(raw); } })).filter(column => keywordRows.some(row => Number.isFinite(column.value(row))));
      const keywordTableMetrics = keywordRows.length ? keywordColumns.map(column => column.metric) : undefined;
      const trafficTableMetrics = coverageDataset?.rows.length ? [semrushMetric('page-keywords', 'Ranking Keywords', '#17796a'), semrushMetric('page-traffic', 'Estimated Traffic', '#078887'), semrushMetric('page-traffic-share', 'Traffic Share', '#a0640b', false, 'percent')] : undefined;
      const subdomainMetrics = subdomainDataset?.rows.length ? [semrushMetric('subdomain-keywords', 'Ranking Keywords', '#17796a'), semrushMetric('subdomain-traffic', 'Estimated Traffic', '#078887'), semrushMetric('subdomain-share', 'Traffic Share', '#a0640b', false, 'percent')] : undefined;
      const competitorMetrics = competitorDataset?.rows.length ? [semrushMetric('common-keywords', 'Common Keywords', '#17796a'), semrushMetric('competitor-keywords', 'Organic Keywords', '#7953bd'), semrushMetric('competitor-traffic', 'Estimated Traffic', '#078887')] : undefined;
      const tableRows = mode !== 'traffic' && keywordRows.length
        ? keywordRows.map(row => {
          const url = String(row.url ?? '');
          return { name: String(row.keyword), url, category: semrushContentCategory(url), values: keywordColumns.map(column => column.value(row)) };
        })
        : mode === 'traffic' && coverageDataset?.rows.length
          ? coverageDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown page'), url: String(row.url ?? ''), values: [figure(row, 'keywords_count', 'number_of_keywords'), figure(row, 'traffic', 'organic_traffic'), figure(row, 'traffic_share')] }))
          : entries.map(entry => ({ name: isCurrent ? 'Latest' : entry.date.slice(0, 7), url: '', values: entry.values }));
      const supplementalTables = mode !== 'keywords' ? [
        coverageDataset?.rows.length && trafficTableMetrics ? { title: 'Top organic landing pages', note: listNote(coverageDataset.coverage, coverageDataset.rows.length, coverageDataset.reportingPeriod, datesOf(coverageDataset)), metrics: trafficTableMetrics, rows: coverageDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown page'), url: String(row.url ?? ''), values: [figure(row, 'keywords_count', 'number_of_keywords'), figure(row, 'traffic', 'organic_traffic'), figure(row, 'traffic_share')] })) } : null,
        subdomainDataset?.rows.length && subdomainMetrics ? { title: 'Top organic subdomains', note: listNote(subdomainDataset.coverage, subdomainDataset.rows.length, subdomainDataset.reportingPeriod, datesOf(subdomainDataset)), metrics: subdomainMetrics, rows: subdomainDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown subdomain'), url: String(row.url ?? ''), values: [figure(row, 'keywords_count', 'number_of_keywords'), figure(row, 'traffic', 'organic_traffic'), figure(row, 'traffic_share')] })) } : null,
        competitorDataset?.rows.length && competitorMetrics ? { title: 'Organic competitors', note: listNote(competitorDataset.coverage, competitorDataset.rows.length, competitorDataset.reportingPeriod, datesOf(competitorDataset)), metrics: competitorMetrics, rows: competitorDataset.rows.map(row => ({ name: String(row.domain ?? 'Unknown domain'), url: String(row.domain ?? ''), values: [figure(row, 'common_keywords'), figure(row, 'organic_keywords'), figure(row, 'organic_traffic')] })) } : null,
        ...widerTables,
      ].filter(Boolean) as Array<{ title: string; nameLabel?: string; note?: string; rows: { name: string; url: string; values: number[] }[]; metrics: typeof metrics }> : changeTables.length ? changeTables : undefined;
      const newestRow = source.at(-1)!.data?.[0]; const ranked = Number(newestRow?.distribution_total); const estimated = semrushValue(newestRow, 'organic_keywords'); const visits = semrushValue(newestRow, 'organic_traffic');
      const estimates = [Number.isFinite(visits) && `${whole(visits)} organic visits`, Number.isFinite(estimated) && `${whole(estimated)} ranking keywords`].filter(Boolean).join(' and ');
      setReport({
        status: semrushStatus(source, liveAt), ...(mode === 'search' ? { subject: 'Search Visibility' } : {}),
        kind: mode === 'keywords' ? 'Keywords' : 'Traffic', shareUnit: 'Keywords in the listed countries', metrics, totals: latest, previous: mode === 'keywords' ? [null, ...supported.map(() => null)] : supported.map(() => null), now: entries, before: [],
        rows: tableRows,
        keywordRows: mode === 'keywords' && keywordRows.length ? tableRows : undefined,
        supplementalTables,
        tableMetrics: mode === 'traffic' ? trafficTableMetrics : keywordTableMetrics,
        bands: bands.length ? bands : undefined, ...(bands.length ? { bandNote: ranked > 0 && ranked < estimated ? `Keywords by position. Semrush gives a position for ${whole(ranked)} of ${whole(estimated)} keywords.` : 'Keywords by position.' } : {}),
        tableNote: mode === 'traffic' ? (coverageDataset ? listNote(coverageDataset.coverage, coverageDataset.rows.length, coverageDataset.reportingPeriod, datesOf(coverageDataset)) : undefined) : listed ? listNote(listed.coverage, keywordRows.length, listed.reportingPeriod, datesOf({ rows: keywordRows, retrievedAt: String(keywordRows[0]._retrieved_at ?? listed.retrievedAt) }, true)) : undefined,
        notices: ['Semrush figures are third-party estimates for organic search. They are not measured clicks or sessions.', ...(source.some(item => item.coverage !== 'complete') ? ['The key metrics cover the whole website. The tables show the available records, not every keyword or page.'] : [])],
        insights: estimates ? [{ title: 'Semrush estimate', text: `Semrush estimates ${estimates}${isCurrent ? '' : ` for ${monthName(source.at(-1)!.reportingPeriod!)}`}.` }] : [],
        disclaimer: 'Semrush estimates · not measured clicks or sessions',
        tableTitle: mode === 'traffic' && coverageDataset?.rows.length ? 'Top organic landing pages' : keywordRows.length ? 'Available keyword data' : 'Semrush estimates',
        timelineTitle: isCurrentOnly ? 'Latest Semrush estimates' : 'Semrush estimates by month',
        distributionDescription: 'Keywords by position, estimated by Semrush.'
      });
      setLoadedFilters(filters);
    }).catch(error => { if (!controller.signal.aborted) { setReport(null); setProblem(toProblem(error, 'The Semrush data could not be loaded. Please try again in a moment.')); } }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters.start, filters.end, filters.semrushSnapshot, filters, enabled, revision, mode, liveAt]);
  /** After a confirmed request: the stored snapshots are read again, and the new one counts as live in this view. */
  const updated = (retrievedAt: string) => { invalidateCachedJson('/api/semrush/snapshot?'); setLiveAt(retrievedAt); setRevision(value => value + 1); };
  return { report, problem, missing, loading, loadedFilters, live, updated, refresh: () => { invalidateCachedJson('/api/semrush/snapshot?'); setLiveAt(null); setRevision(value => value + 1); } };
}
