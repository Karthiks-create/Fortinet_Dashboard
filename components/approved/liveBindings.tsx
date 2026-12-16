'use client';
import { useEffect, useState } from 'react';
import { searchMetrics, type Filters, type Report } from './reportData';
import { countExactPositionOne, semrushPositionOne } from '@/lib/ranking-metrics';
import { fetchJsonCached, invalidateCachedJson } from '@/lib/client-response-cache';

type GscPoint = {date: string; clicks:number; impressions:number; ctr:number; position:number};
const values = (r:GscPoint) => [r.clicks,r.impressions,r.ctr*100,r.position];
const gscMetric = (id: string, label: string, unit: 'count'|'percent'|'rank' = 'count', lower = false, description?: string) => ({ ...searchMetrics[0], id, label, unit, lower, description, color: id === 'gsc-position-1' ? '#e52b25' : id === 'gsc-top-3' ? '#17796a' : id === 'gsc-top-10' ? '#20cbb9' : id === 'gsc-top-20' ? '#8dd7b9' : id === 'gsc-top-50' ? '#e9b359' : id === 'gsc-top-100' ? '#d39a2c' : searchMetrics[0].color });
export function useLiveReport(filters:Filters, enabled:boolean, mode: 'keywords'|'traffic'|'search' = 'search') {
  const [report,setReport]=useState<Report|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [revision,setRevision]=useState(0);
  const [loadedFilters,setLoadedFilters]=useState<Filters | null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    setError('');
    if(!enabled) {setLoading(false); return;}
    setLoading(true);
    async function load() {
      const span=Math.round((Date.parse(filters.end)-Date.parse(filters.start))/86400000)+1;
      const end=new Date(Date.parse(filters.start)-86400000).toISOString().slice(0,10);
      const start=new Date(Date.parse(filters.start)-span*86400000).toISOString().slice(0,10);
      async function query(start:string,end:string, includeTimeline = false) {
        const params = new URLSearchParams({start,end});
        if (includeTimeline && mode === 'keywords') { params.set('keywordTimeline', '1'); params.set('grain', filters.grain); }
        return fetchJsonCached(`/api/gsc?${params}`, controller.signal, 'Search Console request failed') as Promise<{totals:GscPoint;trend:GscPoint[];queries:Array<{query?:string;clicks:number;impressions:number;ctr:number;position:number}>;pages:Array<{page?:string;clicks:number;impressions:number;ctr:number;position:number}>;queryPages?:Array<{query?:string;page?:string;clicks:number;impressions:number;ctr:number;position:number}>;fetchedAt:string;coverage?:{truncated:boolean};keywordTimeline?:{grain:string;truncated:boolean;intervals:Array<{start:string;end:string;observedKeywords:number;top3:number;top10:number;top20:number;top50:number;top100:number;positionBuckets:{positions1to3:number;positions4to10:number;positions11to20:number;positions21to50:number;positions51to100:number;above100:number};coverage:{rows:number;pages:number;truncated:boolean}}>}} >;
      }
      try {
        const [current,previous]=await Promise.all([query(filters.start,filters.end,mode === 'keywords'),query(start,end)]);
        if(controller.signal.aborted)return;
        if (mode === 'keywords') {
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
          const previousByQuery = new Map(previousRows.map(row => [row.query, row]));
          const improved = rows.filter(row => { const before = previousByQuery.get(row.query); return before && row.position < before.position; }).length;
          const declined = rows.filter(row => { const before = previousByQuery.get(row.query); return before && row.position > before.position; }).length;
          const unchanged = rows.filter(row => { const before = previousByQuery.get(row.query); return before && row.position === before.position; }).length;
          const newObserved = rows.filter(row => !previousByQuery.has(row.query)).length;
          const noLongerObserved = previousRows.filter(row => !rows.some(currentRow => currentRow.query === row.query)).length;
          const overlapping = rows.map(row => ({ current: row, before: previousByQuery.get(row.query) })).filter(item => item.before);
          const positionDelta = overlapping.reduce((sum, item) => sum + ((item.before?.position ?? item.current.position) - item.current.position), 0);
          const clicksDelta = overlapping.reduce((sum, item) => sum + item.current.clicks - (item.before?.clicks ?? 0), 0);
          const impressionsDelta = overlapping.reduce((sum, item) => sum + item.current.impressions - (item.before?.impressions ?? 0), 0);
          const tableMetrics = [gscMetric('gsc-position', 'Average Position', 'rank', true), gscMetric('gsc-clicks', 'Clicks'), gscMetric('gsc-impressions', 'Impressions'), gscMetric('gsc-ctr', 'CTR', 'percent')];
          const urlsByQuery = new Map<string, string[]>();
          for (const row of current.queryPages ?? []) {
            if (!row.query || !row.page) continue;
            const urls = urlsByQuery.get(row.query) ?? [];
            if (!urls.includes(row.page)) urls.push(row.page);
            urlsByQuery.set(row.query, urls);
          }
          for (const urls of urlsByQuery.values()) urls.sort();
          const tableRows = rows.map(row => { const urls = urlsByQuery.get(String(row.query)) ?? []; return { name: String(row.query ?? 'Unknown query'), url: urls[0] ?? '', urls, values: [row.position, row.clicks, row.impressions, row.ctr * 100] }; });
          const intervalRows = current.keywordTimeline?.intervals ?? [];
          const timelineEntries = intervalRows.map(interval => ({ date: interval.start, values: [Number.NaN, interval.top3, interval.top10, interval.top20, interval.top50, interval.top100] }));
          const timelineCoverage = current.keywordTimeline?.truncated || intervalRows.some(interval => interval.coverage.truncated);
          const timelineBands = intervalRows.map(interval => ({ date: interval.start, bands: [['Positions 1–3', interval.positionBuckets.positions1to3, '#17796a'], ['Positions 4–10', interval.positionBuckets.positions4to10, '#20cbb9'], ['Positions 11–20', interval.positionBuckets.positions11to20, '#8dd7b9'], ['Positions 21–50', interval.positionBuckets.positions21to50, '#e9b359'], ['Positions 51–100', interval.positionBuckets.positions51to100, '#d39a2c'], ['Positions above 100', interval.positionBuckets.above100, '#a0640b']].map(([name, value, color]) => ({ name: String(name), value: Number(value), color: String(color) })).filter(band => band.value > 0) }));
          setReport({kind:'Keywords',metrics,totals,previous:previousTotals,now:timelineEntries.length ? timelineEntries : [{date:filters.end,values:totals}],before:timelineEntries.length ? [] : [{date:start,values:previousTotals}],rows:tableRows,keywordRows:tableRows,tableMetrics,bands,timelineBands,keywordChanges:{categories:[{name:'Improved',value:improved,color:'#17796a'},{name:'Declined',value:-declined,color:'#c0403a'},{name:'Unchanged',value:unchanged,color:'#82958b'},{name:'Newly observed',value:newObserved,color:'#3366e8'},{name:'No longer observed',value:-noLongerObserved,color:'#a0640b'}],positionDelta,clicksDelta,impressionsDelta,limited:Boolean(current.coverage?.truncated || previous.coverage?.truncated)},insights:[{title:'Observed GSC ranking keywords',text:`${rows.length.toLocaleString()} distinct queries returned for the selected period. These are observed queries, not an absolute Google keyword count.`},{title:'Ranking timeline coverage',text:timelineEntries.length ? `${timelineEntries.length} ${filters.grain.toLowerCase()} interval${timelineEntries.length === 1 ? '' : 's'} retrieved${timelineCoverage ? ' with a coverage cap' : ''}. Counts are distinct observed queries within each interval.` : 'A ranking timeline was not returned for this selection.'},{title:'Comparable period movement',text:`${improved} improved and ${declined} declined among overlapping observed queries; ${newObserved} were newly observed. Missing queries are not treated as lost rankings.`}],disclaimer:`Google Search Console · finalized data · ${current.coverage?.truncated || timelineCoverage ? 'row coverage capped' : 'complete returned rows'} · KPI counts use all returned query rows, not the visible table page`,tableTitle:'Observed query performance',distributionTitle:'Observed ranking distribution',distributionDescription:'Mutually exclusive buckets based on unrounded GSC average position.'});
          setLoadedFilters(filters);
        } else {
          const pageRows = (current.pages ?? []).map(row => ({ name: String(row.page ?? 'Unknown page'), url: String(row.page ?? ''), values: [row.clicks, row.impressions, row.ctr * 100, row.position] }));
          setReport({kind:'Search Metrics',metrics:searchMetrics,totals:values(current.totals),previous:values(previous.totals),now:current.trend.map(r=>({date:r.date,values:values(r)})),before:previous.trend.map(r=>({date:r.date,values:values(r)})),rows:pageRows,tableMetrics:searchMetrics,insights:[{title:'Selected reporting period',text:`${current.totals.clicks.toLocaleString()} clicks and ${current.totals.impressions.toLocaleString()} impressions. Last fetched: ${current.fetchedAt}`}],disclaimer:'Google Search Console · organic search clicks · finalized data',tableTitle:'Observed landing-page performance'});
          setLoadedFilters(filters);
        }
      }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Unable to load report');}
      finally{if(!controller.signal.aborted)setLoading(false);}
    }
    void load();
    return ()=>controller.abort();
  },[filters.start,filters.end,filters.grain,filters,enabled,revision,mode]);
  return {report,error,loading,loadedFilters,refresh:()=>{ invalidateCachedJson('/api/gsc?'); setRevision(v=>v+1); }};
}

const semrushMetric = (id: string, label: string, color: string, lower = false, unit: 'count'|'percent'|'rank' = 'count', description?: string) => ({ ...searchMetrics[0], id, label, color, tint: '#f4f0ff', lower, unit, description });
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
export type SemrushLiveStatus = { enabled: boolean; authorized: boolean; ledgerStatus: 'stopped' | 'enabled'; confirmedConsumedUnits: number; authorizedAdditionalUnits: number; lastRetrievedAt: string | null; plan?: { estimatedMaxUnits: number; requests: Array<{ report: string; estimatedMaxUnits: number; limit: number }> } };
type SemrushSnapshotResponse = {
  message?: string;
  periods: Array<{
    snapshotType: 'historical' | 'current';
    period: string | null;
    reportingPeriod: string | null;
    coverage: 'complete' | 'limited';
    retrievedAt: string;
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
export function useSemrushReport(filters: Filters, enabled: boolean, mode: 'keywords' | 'traffic' = 'keywords') {
  const [report, setReport] = useState<Report|null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [live, setLive] = useState<SemrushLiveStatus | null>(null);
  const [loadedFilters, setLoadedFilters] = useState<Filters | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    if (!enabled) { setError(''); setLoading(false); return () => controller.abort(); }
    setLoading(true); setError('');
    fetchJsonCached<SemrushSnapshotResponse>('/api/semrush/snapshot?data=1', controller.signal, 'Semrush snapshot request failed').then(body => {
      if (controller.signal.aborted) return;
      setLive(body.live ?? null);
      const current = body.periods.find(item => item.snapshotType === 'current' && item.data?.length);
      const available = body.periods.filter(item => item.snapshotType === 'historical' && item.data?.length && item.reportingPeriod && item.reportingPeriod >= filters.start.slice(0, 7) && item.reportingPeriod <= filters.end.slice(0, 7));
      const source = filters.semrushSnapshot === 'current'
        ? (current ? [current] : [])
        : available;
      if (!source.length) throw new Error(body.message ?? 'Semrush report data is unavailable for the selected period. Google Search Console reporting remains available.');
      const keywordRows = mode === 'keywords' ? source.flatMap(item => (item.data ?? []).slice(1).filter(row => typeof row.keyword === 'string' && row.keyword.trim())) : [];
      const keys = mode === 'traffic' ? [
        ['organic_traffic', semrushMetric('organic-traffic', 'Estimated Organic Traffic', '#078887')],
        ['organic_cost', semrushMetric('organic-traffic-cost', 'Organic Traffic Cost', '#a0640b')],
        ['organic_keywords', semrushMetric('organic-keywords', 'Ranking Keywords', '#17796a')],
        ['rank', semrushMetric('semrush-rank', 'Semrush Rank', '#7953bd', true, 'rank')],
      ] as const : [
        ['organic_keywords', semrushMetric('organic-keywords', 'Ranking Keywords', '#17796a')],
        ['organic_traffic', semrushMetric('organic-traffic', 'Estimated Organic Traffic', '#078887')],
        ['rank', semrushMetric('semrush-rank', 'Semrush Rank', '#a0640b', true, 'rank')],
        ['avg_position', semrushMetric('average-position', 'Average Position', '#7953bd', true, 'rank')],
      ] as const;
      const supported = keys.filter(([key]) => source.some(item => {
        const value = semrushValue(item.data?.[0], key);
        return Number.isFinite(value);
      }));
      if (!supported.length) throw new Error('Imported Semrush files contain no supported numeric metrics.');
      const positionOneSample = mode === 'keywords' ? semrushPositionOne(keywordRows) : null;
      const isCurrentOnly = source.length === 1 && source[0].snapshotType === 'current';
      const entries = source.map(item => {
        const rawDate = String(item.data?.[0]?.date ?? '');
        const sourceDate = /^\d{8}$/.test(rawDate) ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}` : null;
        return { date: sourceDate ?? (item.snapshotType === 'current' ? 'latest' : `${item.reportingPeriod}-01`), values: [ ...(mode === 'keywords' ? [positionOneSample ?? Number.NaN] : []), ...supported.map(([key]) => semrushValue(item.data?.[0], key) || 0) ] };
      });
      const isCurrent = isCurrentOnly;
      const latest = entries.at(-1)?.values ?? [];
      const coverage = source.some(item => item.coverage === 'complete') ? 'complete keyword-position export' : 'limited aggregate/trend export';
      const positionOneMetric = semrushMetric('semrush-position-1', positionOneSample === null ? 'Position 1' : 'Position 1 (sample)', '#e52b25', false, 'count', positionOneSample === null ? 'Unavailable: domain_rank provides only the combined Positions 1–3 bucket.' : 'Exact position 1 count from the limited retrieved keyword sample; not a domain-wide count.');
      const metrics = mode === 'keywords' ? [positionOneMetric, ...supported.map(([, metric]) => metric)] : supported.map(([, metric]) => metric);
      const bands = [['Positions 1–3', 'positions_1_3', '#17796a'], ['Positions 4–10', 'positions_4_10', '#20cbb9'], ['Positions 11–20', 'positions_11_20', '#8dd7b9'], ['Positions 21–30', 'positions_21_30', '#e9b359'], ['Positions 31–40', 'positions_31_40', '#e9b359'], ['Positions 41–50', 'positions_41_50', '#e9b359'], ['Positions 51–60', 'positions_51_60', '#e9b359'], ['Positions 61–70', 'positions_61_70', '#e9b359'], ['Positions 71–80', 'positions_71_80', '#e9b359'], ['Positions 81–90', 'positions_81_90', '#e9b359'], ['Positions 91–100', 'positions_91_100', '#e9b359']]
        .map(([name, key, color]) => ({ name, color, value: Number(source.at(-1)?.data?.[0]?.[key] ?? 0) }))
        .filter(item => item.value > 0);
      const updatedAt = current?.retrievedAt ? new Date(current.retrievedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : source.at(-1)?.retrievedAt ? new Date(source.at(-1)!.retrievedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'unknown date';
      const coverageDataset = source.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'resource_organic_unique');
      const subdomainDataset = source.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'domain_organic_subdomains');
      const competitorDataset = source.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'domain_organic_organic');
      const keywordTableMetrics = keywordRows.length ? [
        semrushMetric('keyword-position', 'Position', '#7953bd', true, 'rank'),
        semrushMetric('keyword-volume', 'Search Volume', '#a0640b'),
        semrushMetric('keyword-cpc', 'CPC', '#078887'),
        semrushMetric('keyword-traffic', 'Traffic (%)', '#17796a', false, 'percent'),
        semrushMetric('keyword-traffic-cost', 'Traffic Cost (%)', '#d39a2c', false, 'percent'),
        semrushMetric('keyword-competition', 'Competition', '#64748b'),
        semrushMetric('keyword-results', 'Number of Results', '#7953bd'),
      ] : undefined;
      const trafficTableMetrics = coverageDataset?.rows.length ? [semrushMetric('page-keywords', 'Ranking Keywords', '#17796a'), semrushMetric('page-traffic', 'Estimated Traffic', '#078887'), semrushMetric('page-traffic-share', 'Traffic Share', '#a0640b', false, 'percent')] : undefined;
      const subdomainMetrics = subdomainDataset?.rows.length ? [semrushMetric('subdomain-keywords', 'Ranking Keywords', '#17796a'), semrushMetric('subdomain-traffic', 'Estimated Traffic', '#078887'), semrushMetric('subdomain-share', 'Traffic Share', '#a0640b', false, 'percent')] : undefined;
      const competitorMetrics = competitorDataset?.rows.length ? [semrushMetric('common-keywords', 'Common Keywords', '#17796a'), semrushMetric('competitor-keywords', 'Organic Keywords', '#7953bd'), semrushMetric('competitor-traffic', 'Estimated Traffic', '#078887')] : undefined;
      const tableRows = mode === 'keywords' && keywordRows.length
        ? keywordRows.map(row => {
          const url = String(row.url ?? '');
          return { name: String(row.keyword), url, category: semrushContentCategory(url), values: [Number(row.position ?? 0), Number(row.search_volume ?? row.volume ?? 0), Number(row.cpc ?? 0), Number(row.traffic ?? 0), Number(row.traffic_cost ?? 0), Number(row.competition ?? 0), Number(row.number_of_results ?? row.results ?? 0)] };
        })
        : mode === 'traffic' && coverageDataset?.rows.length
          ? coverageDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown page'), url: String(row.url ?? ''), values: [Number(row.keywords_count ?? row.number_of_keywords ?? 0), Number(row.traffic ?? row.organic_traffic ?? 0), Number(row.traffic_share ?? 0)] }))
          : entries.map(entry => ({ name: isCurrent ? 'Latest snapshot' : entry.date.slice(0, 7), url: 'Stored Semrush snapshot', values: entry.values }));
      const supplementalTables = mode === 'traffic' ? [
        coverageDataset?.rows.length && trafficTableMetrics ? { title: 'Top organic landing pages', metrics: trafficTableMetrics, rows: coverageDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown page'), url: String(row.url ?? ''), values: [Number(row.keywords_count ?? row.number_of_keywords ?? 0), Number(row.traffic ?? row.organic_traffic ?? 0), Number(row.traffic_share ?? 0)] })) } : null,
        subdomainDataset?.rows.length && subdomainMetrics ? { title: 'Top organic subdomains', metrics: subdomainMetrics, rows: subdomainDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown subdomain'), url: String(row.url ?? ''), values: [Number(row.keywords_count ?? row.number_of_keywords ?? 0), Number(row.traffic ?? row.organic_traffic ?? 0), Number(row.traffic_share ?? 0)] })) } : null,
        competitorDataset?.rows.length && competitorMetrics ? { title: 'Organic competitors', metrics: competitorMetrics, rows: competitorDataset.rows.map(row => ({ name: String(row.domain ?? 'Unknown domain'), url: String(row.domain ?? ''), values: [Number(row.common_keywords ?? 0), Number(row.organic_keywords ?? 0), Number(row.organic_traffic ?? 0)] })) } : null,
      ].filter(Boolean) as Array<{ title: string; rows: { name: string; url: string; values: number[] }[]; metrics: typeof metrics }> : undefined;
      setReport({
        kind: mode === 'traffic' ? 'Traffic' : 'Keywords', metrics, totals: latest, previous: mode === 'keywords' ? [null, ...supported.map(() => null)] : supported.map(() => null), now: entries, before: [],
        rows: tableRows,
        keywordRows: mode === 'keywords' && keywordRows.length ? tableRows : undefined,
        supplementalTables,
        tableMetrics: mode === 'traffic' ? trafficTableMetrics : keywordTableMetrics,
        bands: bands.length ? bands : undefined,
        insights: [{ title: isCurrent ? 'Latest Semrush snapshot' : 'Stored Semrush snapshot', text: `${coverage} · ${isCurrent ? 'Reporting period not supplied' : source.map(item => item.period).join(', ')}` }],
        disclaimer: `Semrush · Retrieved ${updatedAt} · ${isCurrent ? 'Latest Snapshot · reporting period not supplied' : 'Historical snapshot'} · ${coverage}`,
        tableTitle: mode === 'traffic' && coverageDataset?.rows.length ? 'Top organic landing pages' : keywordRows.length ? 'Sample organic keyword positions' : 'Stored Semrush metrics',
        timelineTitle: isCurrentOnly ? 'Latest Semrush Snapshot' : 'Semrush Historical Trend',
        distributionDescription: bands.length ? 'Ranking distribution supplied by the Semrush export; it is not exhaustive.' : 'Ranking distribution unavailable in this export.'
      });
      setLoadedFilters(filters);
    }).catch(error => { if (!controller.signal.aborted) { setError(error instanceof Error ? error.message : 'Unable to load Semrush snapshot'); } }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters.start, filters.end, filters.semrushSnapshot, filters, enabled, revision, mode]);
  async function refreshLive(report: 'domain_rank' | 'resource_organic') {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/semrush/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ report, confirm: true }) });
      const body = await response.json() as { error?: string; live?: SemrushLiveStatus };
      if (!response.ok) throw new Error(body.error ?? 'Live Semrush retrieval failed.');
      if (body.live) setLive(body.live);
      setRevision(value => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Live Semrush retrieval failed.'); }
    finally { setLoading(false); }
  }
  return { report, error, loading, loadedFilters, live, refresh: () => { invalidateCachedJson('/api/semrush/snapshot?'); setRevision(value => value + 1); }, refreshLive };
}
