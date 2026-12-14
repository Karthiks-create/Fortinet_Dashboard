'use client';
import { useEffect, useRef, useState } from 'react';
import { searchMetrics, type Filters, type Report } from './reportData';
import { DeckStage } from '../DeckStage';
import { DeckToolbar } from '../DeckToolbar';
import { MicButton, SpeakerToggle, useVoiceInput, speak, stopSpeaking, deckSummaryForSpeech } from '../VoiceInput';
import type { ResolvedDeck } from '@/lib/report-types';

type GscPoint = {date: string; clicks:number; impressions:number; ctr:number; position:number};
const values = (r:GscPoint) => [r.clicks,r.impressions,r.ctr*100,r.position];
export function useLiveReport(filters:Filters, enabled:boolean) {
  const [report,setReport]=useState<Report|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setReport(null); setError('');
    if(!enabled) {setLoading(false); return;}
    setLoading(true);
    async function load() {
      const span=Math.round((Date.parse(filters.end)-Date.parse(filters.start))/86400000)+1;
      const end=new Date(Date.parse(filters.start)-86400000).toISOString().slice(0,10);
      const start=new Date(Date.parse(filters.start)-span*86400000).toISOString().slice(0,10);
      async function query(start:string,end:string) {
        const response=await fetch(`/api/gsc?${new URLSearchParams({start,end})}`,{signal:controller.signal});
        const body=await response.json();
        if(!response.ok) throw new Error(body.error || 'Search Console request failed');
        return body as {totals:GscPoint;trend:GscPoint[];fetchedAt:string};
      }
      try {
        const [current,previous]=await Promise.all([query(filters.start,filters.end),query(start,end)]);
        if(controller.signal.aborted)return;
        setReport({kind:'Search Metrics',metrics:searchMetrics,totals:values(current.totals),previous:values(previous.totals),now:current.trend.map(r=>({date:r.date,values:values(r)})),before:previous.trend.map(r=>({date:r.date,values:values(r)})),rows:[],insights:[{title:'Selected reporting period',text:`${current.totals.clicks.toLocaleString()} clicks and ${current.totals.impressions.toLocaleString()} impressions. Last fetched: ${current.fetchedAt}`}],disclaimer:'Live Google Search Console · finalized data',tableTitle:'Query details unavailable from the current API'});
      }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Unable to load report');}
      finally{if(!controller.signal.aborted)setLoading(false);}
    }
    void load();
    return ()=>controller.abort();
  },[filters.start,filters.end,enabled,revision]);
  return {report,error,loading,refresh:()=>setRevision(v=>v+1)};
}

const semrushMetric = (id: string, label: string, color: string, lower = false, unit: 'count'|'percent'|'rank' = 'count') => ({ ...searchMetrics[0], id, label, color, tint: '#f4f0ff', lower, unit });
export function useSemrushReport(filters: Filters, enabled: boolean, mode: 'keywords' | 'traffic' = 'keywords') {
  const [report, setReport] = useState<Report|null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    if (!enabled) { setReport(null); setError(''); setLoading(false); return () => controller.abort(); }
    setLoading(true); setError('');
    fetch('/api/semrush/snapshot?data=1', { signal: controller.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Semrush snapshot request failed');
      return body as { periods: Array<{ snapshotType: 'historical'|'current'; period: string|null; reportingPeriod: string|null; coverage: 'complete'|'limited'; retrievedAt: string; data?: Record<string, unknown>[]; datasets?: Array<{ report: string; rows: Record<string, unknown>[]; reportingPeriod: string|null; coverage: 'complete'|'limited'; retrievedAt: string }> }> };
    }).then(body => {
      const current = body.periods.find(item => item.snapshotType === 'current' && item.data?.length);
      const available = body.periods.filter(item => item.snapshotType === 'historical' && item.data?.length && item.reportingPeriod && item.reportingPeriod >= filters.start.slice(0, 7) && item.reportingPeriod <= filters.end.slice(0, 7));
      const source = filters.semrushSnapshot === 'current'
        ? (current ? [current] : [])
        : available;
      if (!source.length) throw new Error('No imported Semrush snapshots are available. Add a CSV or Excel export and run npm run semrush:import.');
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
        const value = Number(item.data?.[0]?.[key]);
        return Number.isFinite(value);
      }));
      if (!supported.length) throw new Error('Imported Semrush files contain no supported numeric metrics.');
      const isCurrentOnly = source.length === 1 && source[0].snapshotType === 'current';
      const entries = source.map(item => {
        const rawDate = String(item.data?.[0]?.date ?? '');
        const sourceDate = /^\d{8}$/.test(rawDate) ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}` : null;
        return { date: sourceDate ?? (item.snapshotType === 'current' ? 'latest' : `${item.reportingPeriod}-01`), values: supported.map(([key]) => Number(item.data?.[0]?.[key] ?? 0)) };
      });
      const isCurrent = isCurrentOnly;
      const latest = entries.at(-1)?.values ?? [];
      const coverage = source.some(item => item.coverage === 'complete') ? 'complete keyword-position export' : 'limited aggregate/trend export';
      const metrics = supported.map(([, metric]) => metric);
      const bands = [['Positions 1–3', 'positions_1_3', '#17796a'], ['Positions 4–10', 'positions_4_10', '#20cbb9'], ['Positions 11–20', 'positions_11_20', '#8dd7b9'], ['Positions 21–30', 'positions_21_30', '#e9b359'], ['Positions 31–40', 'positions_31_40', '#e9b359'], ['Positions 41–50', 'positions_41_50', '#e9b359'], ['Positions 51–60', 'positions_51_60', '#e9b359'], ['Positions 61–70', 'positions_61_70', '#e9b359'], ['Positions 71–80', 'positions_71_80', '#e9b359'], ['Positions 81–90', 'positions_81_90', '#e9b359'], ['Positions 91–100', 'positions_91_100', '#e9b359']]
        .map(([name, key, color]) => ({ name, color, value: Number(source.at(-1)?.data?.[0]?.[key] ?? 0) }))
        .filter(item => item.value > 0);
      const updatedAt = current?.retrievedAt ? new Date(current.retrievedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : source.at(-1)?.retrievedAt ? new Date(source.at(-1)!.retrievedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'unknown date';
      const coverageDataset = source.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'resource_organic_unique');
      const subdomainDataset = source.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'domain_organic_subdomains');
      const competitorDataset = source.flatMap(item => item.datasets ?? []).find(dataset => dataset.report === 'domain_organic_organic');
      const keywordRows = mode === 'keywords' ? source.flatMap(item => (item.data ?? []).slice(1).filter(row => typeof row.keyword === 'string' && row.keyword.trim())) : [];
      const keywordTableMetrics = keywordRows.length ? [semrushMetric('keyword-position', 'Position', '#7953bd', true, 'rank'), semrushMetric('keyword-volume', 'Search Volume', '#a0640b'), semrushMetric('keyword-traffic', 'Estimated Traffic', '#078887')] : undefined;
      const trafficTableMetrics = coverageDataset?.rows.length ? [semrushMetric('page-keywords', 'Ranking Keywords', '#17796a'), semrushMetric('page-traffic', 'Estimated Traffic', '#078887'), semrushMetric('page-traffic-share', 'Traffic Share', '#a0640b', false, 'percent')] : undefined;
      const subdomainMetrics = subdomainDataset?.rows.length ? [semrushMetric('subdomain-keywords', 'Ranking Keywords', '#17796a'), semrushMetric('subdomain-traffic', 'Estimated Traffic', '#078887'), semrushMetric('subdomain-share', 'Traffic Share', '#a0640b', false, 'percent')] : undefined;
      const competitorMetrics = competitorDataset?.rows.length ? [semrushMetric('common-keywords', 'Common Keywords', '#17796a'), semrushMetric('competitor-keywords', 'Organic Keywords', '#7953bd'), semrushMetric('competitor-traffic', 'Estimated Traffic', '#078887')] : undefined;
      const tableRows = mode === 'keywords' && keywordRows.length
        ? keywordRows.map(row => ({ name: String(row.keyword), url: String(row.url ?? ''), values: [Number(row.position ?? 0), Number(row.search_volume ?? row.volume ?? 0), Number(row.traffic ?? 0)] }))
        : mode === 'traffic' && coverageDataset?.rows.length
          ? coverageDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown page'), url: String(row.url ?? ''), values: [Number(row.keywords_count ?? row.number_of_keywords ?? 0), Number(row.traffic ?? row.organic_traffic ?? 0), Number(row.traffic_share ?? 0)] }))
          : entries.map(entry => ({ name: isCurrent ? 'Latest snapshot' : entry.date.slice(0, 7), url: 'Stored Semrush snapshot', values: entry.values }));
      const supplementalTables = mode === 'traffic' ? [
        coverageDataset?.rows.length && trafficTableMetrics ? { title: 'Top organic landing pages', metrics: trafficTableMetrics, rows: coverageDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown page'), url: String(row.url ?? ''), values: [Number(row.keywords_count ?? row.number_of_keywords ?? 0), Number(row.traffic ?? row.organic_traffic ?? 0), Number(row.traffic_share ?? 0)] })) } : null,
        subdomainDataset?.rows.length && subdomainMetrics ? { title: 'Top organic subdomains', metrics: subdomainMetrics, rows: subdomainDataset.rows.map(row => ({ name: String(row.url ?? 'Unknown subdomain'), url: String(row.url ?? ''), values: [Number(row.keywords_count ?? row.number_of_keywords ?? 0), Number(row.traffic ?? row.organic_traffic ?? 0), Number(row.traffic_share ?? 0)] })) } : null,
        competitorDataset?.rows.length && competitorMetrics ? { title: 'Organic competitors', metrics: competitorMetrics, rows: competitorDataset.rows.map(row => ({ name: String(row.domain ?? 'Unknown domain'), url: String(row.domain ?? ''), values: [Number(row.common_keywords ?? 0), Number(row.organic_keywords ?? 0), Number(row.organic_traffic ?? 0)] })) } : null,
      ].filter(Boolean) as Array<{ title: string; rows: { name: string; url: string; values: number[] }[]; metrics: typeof metrics }> : undefined;
      setReport({
        kind: mode === 'traffic' ? 'Traffic' : 'Keywords', metrics, totals: latest, previous: supported.map(() => null), now: entries, before: [],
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
    }).catch(error => { if (!controller.signal.aborted) { setReport(null); setError(error instanceof Error ? error.message : 'Unable to load Semrush snapshot'); } }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters.start, filters.end, enabled, revision]);
  return { report, error, loading, refresh: () => setRevision(value => value + 1) };
}

type LiveAssistantProps = { client: string; page: string; filters: Filters; selectedSources: string[] };
export function LiveAssistant({ client, page, filters, selectedSources }: LiveAssistantProps){
  const [prompt,setPrompt]=useState('');
  const [deck,setDeck]=useState<ResolvedDeck|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [readAloud,setReadAloud]=useState(true);
  const pending=useRef(false);
  async function ask(question:string,spoken=false){
    if(pending.current||!question.trim())return;
    pending.current=true;setLoading(true);setError('');
    try{
      stopSpeaking();
      const res=await fetch('/api/ask',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:question,client,page,sources:selectedSources,timeline:{start:filters.start,end:filters.end,grain:filters.grain,semrushSnapshot:filters.semrushSnapshot},granularity:filters.grain==='Daily'?'day':filters.grain==='Weekly'?'week':'month'})});
      const json=await res.json();
      if(!res.ok)throw new Error(json.error||'Report generation failed');
      if(!json.deck)throw new Error('The server returned no report.');
      setDeck(json.deck);
      if(spoken&&readAloud)speak(deckSummaryForSpeech(json.deck));
    }catch(e){setError(e instanceof Error?e.message:'Report generation failed');}
    finally{pending.current=false;setLoading(false);}
  }
  const voice=useVoiceInput(setPrompt,text=>void ask(text,true));
  async function refresh(){
    const res=await fetch('/api/data',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({spec:deck?.spec})});
    const json=await res.json();if(!res.ok)throw new Error(json.error||'Refresh failed');setDeck(json.deck);return 'Live report refreshed';
  }
  return <div className="grid gap-3"><section className="rounded-xl border border-edge bg-white p-4"><h2 className="font-display text-xl font-extrabold">Report Assistant</h2><p className="mt-1 text-muted">Ask a question about your search performance.</p><form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();void ask(prompt)}}><input aria-label="Ask for a report" value={prompt} onChange={e=>setPrompt(e.target.value)} className="min-h-11 min-w-0 grow basis-40 rounded-lg border border-edge px-3" placeholder="Ask for an organic search report…"/><MicButton supported={voice.supported} listening={voice.listening} onClick={()=>voice.listening?voice.stop():voice.start()}/><button type="submit" disabled={loading||!prompt.trim()} className="min-h-11 rounded-lg bg-pine px-4 font-semibold text-white disabled:opacity-50">{loading?'Generating…':'Send'}</button></form><SpeakerToggle on={readAloud} onChange={setReadAloud}/>{loading&&<p role="status">Generating your report…</p>}{(error||voice.error)&&<p role="alert" className="mt-3 text-red-700">{error||voice.error}</p>}</section>{deck&&<DeckStage deck={deck} toolbar={<DeckToolbar deck={deck} onRefresh={refresh}/>}/>}</div>;
}
