'use client';

import { useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

type Point = { date?: string; period?: string; clicks: number; impressions: number; ctr: number; position: number };
type Data = { property: string; period: { start: string; end: string }; fetchedAt: string; totals: Point; trend: Point[] };
type MetricKey = 'clicks' | 'impressions' | 'ctr' | 'position';

const metricMeta: { key: MetricKey; label: string; color: string; icon: string }[] = [
  { key: 'clicks', label: 'Total Clicks', color: '#ef2b2d', icon: '↗' },
  { key: 'impressions', label: 'Total Impressions', color: '#0e9da0', icon: '◉' },
  { key: 'ctr', label: 'Average CTR', color: '#c27b13', icon: '%' },
  { key: 'position', label: 'Average Position', color: '#7652c7', icon: '◎' },
];

function aggregate(rows: Point[], granularity: string): Point[] {
  if (granularity === 'Daily') return rows;
  const buckets = new Map<string, Point[]>();
  for (const row of rows) {
    const d = new Date(`${row.date}T00:00:00Z`);
    const period = granularity === 'Monthly' ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}` : `${d.getUTCFullYear()}-W${String(Math.ceil((d.getUTCDate() + d.getUTCDay()) / 7)).padStart(2, '0')}`;
    buckets.set(period, [...(buckets.get(period) ?? []), row]);
  }
  return [...buckets].map(([period, group]) => {
    const clicks = group.reduce((n, r) => n + r.clicks, 0); const impressions = group.reduce((n, r) => n + r.impressions, 0);
    return { period, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? group.reduce((n, r) => n + r.position * r.impressions, 0) / impressions : 0 };
  });
}

export function StandardReports() {
  const [category, setCategory] = useState('Traffic');
  const [source, setSource] = useState('Overall');
  const [days, setDays] = useState(30);
  const [appliedDays, setAppliedDays] = useState(30);
  const [granularity, setGranularity] = useState('Daily');
  const [metric, setMetric] = useState<MetricKey>('clicks');
  const [chart, setChart] = useState('Line chart');
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function load(nextDays = appliedDays) {
    setLoading(true); setError('');
    try { const response = await fetch(`/api/gsc?days=${nextDays}`); const json = await response.json(); if (!response.ok) throw new Error(json.error ?? 'GSC request failed'); setData(json); setAppliedDays(nextDays); }
    catch (e) { setError(e instanceof Error ? e.message : 'GSC request failed'); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);
  const points = useMemo(() => aggregate(data?.trend ?? [], granularity), [data, granularity]);
  const value = (key: MetricKey) => key === 'ctr' ? `${((data?.totals[key] ?? 0) * 100).toFixed(2)}%` : key === 'position' ? (data?.totals[key] ?? 0).toFixed(1) : (data?.totals[key] ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
  const chartProps = { data: points, margin: { top: 10, right: 18, left: 0, bottom: 0 } };

  return <main className="mx-auto max-w-[1480px] px-4 pb-10 pt-7 sm:px-6 xl:px-10">
    <div className="flex items-start justify-between gap-6"><div><div className="flex items-center gap-2 text-sm font-bold uppercase tracking-[.14em] text-[#176c5e]"><span className="h-2 w-2 rounded-full bg-[#20c6b8]" /> Organic Search Intelligence</div><h1 className="mt-4 text-6xl font-semibold tracking-[-.05em] text-[#0d342d]">Traffic Overview</h1><p className="mt-3 text-xl text-[#5a6c82]">Track organic search performance and discover what’s driving visibility for Fortinet.</p></div><div className="rounded-full border border-[#ead8a4] bg-[#fff9e9] px-5 py-3 text-sm font-semibold text-[#805d18]">◉ &nbsp; Live GSC data</div></div>
    <div className="mt-12 flex w-fit gap-2 rounded-full border border-[#dce4dc] bg-[#e9eee7] p-2">{['Keywords', 'Traffic', 'Conversion', 'LLM Visibility'].map((item) => <button key={item} onClick={() => item === 'Traffic' && setCategory(item)} className={`rounded-full px-6 py-3 text-base font-semibold ${category === item ? 'bg-[#0c4439] text-white' : 'text-[#465e58]'}`}>{item}</button>)}</div>
    <div className="mt-8 flex items-center gap-8 border-b border-[#dbe2d8] text-base font-semibold text-[#5a6c82]">{['Overall', 'Google Search Console', 'Semrush', 'GA4', 'Ahrefs'].map((item) => <button key={item} onClick={() => setSource(item)} className={`border-b-2 px-2 pb-4 ${source === item ? 'border-[#128b79] text-[#126c5e]' : 'border-transparent'}`}>{item}{['GA4', 'Ahrefs'].includes(item) && <span className="ml-2 rounded-full border border-[#d2ded3] px-2 py-0.5 text-xs">Coming Soon</span>}</button>)}</div>
    {source === 'Semrush' ? <div className="mt-8 rounded-3xl border border-[#dfe6df] bg-white p-8 text-[#173b34]"><h2 className="text-2xl font-semibold">Semrush Organic Keywords</h2><p className="mt-2 text-[#64748b]">The connector is preserved and ready for an approved paid API test. No request has been executed.</p></div> : <>
      <section className="mt-8 rounded-3xl border border-[#dfe6df] bg-white p-6 shadow-[0_2px_8px_rgba(23,59,52,.04)]"><div className="flex items-center justify-between border-b border-[#e4ebe3] pb-5"><h2 className="text-xl font-semibold text-[#173b34]">☷ &nbsp; Report filters</h2><div className="flex gap-3"><select value={granularity} onChange={e => setGranularity(e.target.value)} className="rounded-xl border border-[#d8e2d8] px-5 py-3 text-base"><option>Daily</option><option>Weekly</option><option>Monthly</option></select><select value={chart} onChange={e => setChart(e.target.value)} className="rounded-xl border border-[#d8e2d8] px-5 py-3 text-base"><option>Line chart</option><option>Bar chart</option><option>Area chart</option><option>Table</option></select></div></div><div className="grid items-end gap-5 pt-5 md:grid-cols-[1.15fr_.45fr_1.5fr_1.8fr_auto]"><label className="text-sm font-semibold text-[#5a6c82]">Data source<select value={source} onChange={e => setSource(e.target.value)} className="mt-2 w-full rounded-xl border border-[#d8e2d8] px-4 py-3 text-base font-normal text-[#173b34]"><option>Overall</option><option>Google Search Console</option><option>Semrush</option></select></label><label className="text-sm font-semibold text-[#5a6c82]">Days<input type="number" min={1} max={480} value={days} onChange={e => setDays(Number(e.target.value))} className="mt-2 w-full rounded-xl border border-[#d8e2d8] px-4 py-3 text-base font-normal text-[#173b34]" /></label><div><div className="text-sm font-semibold text-[#5a6c82]">Quick range</div><div className="mt-2 flex rounded-xl bg-[#f1f4ef] p-1">{[7, 30, 90, 180, 365].map(n => <button key={n} onClick={() => setDays(n)} className={`flex-1 rounded-lg px-3 py-3 text-sm font-semibold ${days === n ? 'bg-[#d8f1ea] text-[#126c5e]' : 'text-[#5a6c82]'}`}>{n}d</button>)}</div></div><div><div className="text-sm font-semibold text-[#5a6c82]">Date range</div><div className="mt-2 rounded-xl border border-[#d8e2d8] px-4 py-3 text-base text-[#173b34]">▣ &nbsp; {data?.period.start ?? '—'} - {data?.period.end ?? '—'}</div></div><button onClick={() => load(days)} className="rounded-xl bg-[#0c4439] px-5 py-3 text-sm font-bold text-white">↻ &nbsp; {loading ? 'Loading...' : 'Apply & Refresh'}</button></div></section>
      {error && <p className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>}
      <div className="mt-10 flex items-end justify-between"><div><h2 className="text-3xl font-semibold text-[#0d342d]">Performance at a glance</h2></div><div className="text-sm text-[#5a6c82]">▣ &nbsp; {data?.period.start ?? '—'} - {data?.period.end ?? '—'}</div></div>
      <div className="mt-5 grid gap-5 lg:grid-cols-4">{metricMeta.map(item => <div key={item.key} className="rounded-3xl border border-[#dfe6df] bg-white p-6 shadow-[0_2px_8px_rgba(23,59,52,.04)]"><div className="flex items-center justify-between"><h3 className="text-lg font-semibold text-[#5a6c82]">{item.label}</h3><span style={{ color: item.color }} className="rounded-xl bg-[#f4f6f1] px-4 py-3 text-xl font-bold">{item.icon}</span></div><div className="mt-6 text-5xl font-extrabold tracking-[-.04em] text-[#0d342d]">{value(item.key)}</div><div className="mt-4 text-sm text-[#64748b]">Live selected reporting period</div></div>)}</div>
      <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]"><section className="rounded-3xl border border-[#dfe6df] bg-white p-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-3xl font-semibold text-[#0d342d]">Performance Timeline</h2><p className="mt-2 text-lg text-[#5a6c82]">{granularity} trend across the selected period</p></div><div className="flex flex-wrap gap-2">{metricMeta.map(item => <button key={item.key} onClick={() => setMetric(item.key)} className={`rounded-xl border px-3 py-2 text-sm font-semibold ${metric === item.key ? 'border-[#b7ddd2] bg-[#eff9f5]' : 'border-[#e1e8e0] text-[#5a6c82]'}`}><span style={{ color: item.color }}>●</span> {item.label.replace('Total ', '').replace('Average ', 'Avg. ')}</button>)}</div></div><div className="mt-6 h-[360px]">{chart === 'Table' ? <div className="overflow-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-[#e2e8e0] text-[#64748b]"><th className="p-3">Period</th><th className="p-3">Clicks</th><th className="p-3">Impressions</th><th className="p-3">CTR</th><th className="p-3">Position</th></tr></thead><tbody>{points.map((r, i) => <tr key={i} className="border-b border-[#eef2ed]"><td className="p-3">{r.date ?? r.period}</td><td className="p-3">{r.clicks.toLocaleString()}</td><td className="p-3">{r.impressions.toLocaleString()}</td><td className="p-3">{(r.ctr * 100).toFixed(2)}%</td><td className="p-3">{r.position.toFixed(1)}</td></tr>)}</tbody></table></div> : <ResponsiveContainer width="100%" height="100%">{chart === 'Bar chart' ? <BarChart {...chartProps}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8e0"/><XAxis dataKey={granularity === 'Daily' ? 'date' : 'period'}/><YAxis/><Tooltip/><Bar dataKey={metric} fill={metricMeta.find(x => x.key === metric)?.color} radius={[5,5,0,0]}/></BarChart> : chart === 'Area chart' ? <AreaChart {...chartProps}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8e0"/><XAxis dataKey={granularity === 'Daily' ? 'date' : 'period'}/><YAxis/><Tooltip/><Area dataKey={metric} stroke={metricMeta.find(x => x.key === metric)?.color} fill={metricMeta.find(x => x.key === metric)?.color} fillOpacity={.14}/></AreaChart> : <LineChart {...chartProps}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8e0"/><XAxis dataKey={granularity === 'Daily' ? 'date' : 'period'}/><YAxis/><Tooltip/><Line dataKey={metric} stroke={metricMeta.find(x => x.key === metric)?.color} strokeWidth={3} dot={false}/></LineChart>}</ResponsiveContainer>}</div></section><aside className="rounded-3xl border border-[#dfe6df] bg-white p-7"><h2 className="text-2xl font-semibold text-[#0d342d]">✧ &nbsp; Key Insights</h2><div className="mt-6 rounded-2xl bg-[#f3f7f1] p-5"><h3 className="font-semibold text-[#173b34]">Live data connected</h3><p className="mt-2 text-[#5a6c82]">These metrics are retrieved directly from the authorized Fortinet Search Console property.</p></div><div className="mt-4 rounded-2xl bg-[#f3f7f1] p-5"><h3 className="font-semibold text-[#173b34]">No fabricated metrics</h3><p className="mt-2 text-[#5a6c82]">Charts use the selected GSC period and preserve actual CTR and weighted position calculations.</p></div></aside></div>
    </>}
  </main>;
}
