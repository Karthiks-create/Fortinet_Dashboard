import { changeWords } from './ai-evidence';
import { METRIC_BY_KEY } from './metrics';
import { businessPeriod, describePeriod, formatRange } from './reporting-periods';
import type { SemrushDeckData, SearchPerformanceDeckData, ToolOutcome } from './gsc-ai-tools';
import type { ProviderDeckData, ProviderFigure } from './provider-ai-tools';
import type { SourceId } from './query-intent';
import { SOURCE_LABEL } from './provider-intent';
import type { MetricTotal, ResolvedSlide, SourceNote, TableColumn, UpdatedAt } from './report-types';

/** How GA4, Ahrefs, Semrush lists and answers from several sources are shown in an Ask AI answer. */
const n0 = (value: number) => Math.round(value).toLocaleString('en-US');
const capital = (text: string) => text.replace(/^./, letter => letter.toUpperCase());
const providerData = (outcome: ToolOutcome) => (outcome.deckData?.kind === 'provider_report' ? outcome.deckData : null);
export const isProvider = (outcome: ToolOutcome) => outcome.tool === 'ga4_report' || outcome.tool === 'ahrefs_report' || outcome.tool === 'page_comparison';

export function sourcesOf(outcome: ToolOutcome): SourceId[] {
  if (outcome.tool === 'ga4_report') return ['ga4']; if (outcome.tool === 'ahrefs_report') return ['ahrefs']; if (outcome.tool === 'semrush_snapshot') return ['semrush'];
  if (outcome.tool === 'page_comparison') return ['gsc', 'ga4', ...((outcome.input as { tracked_keywords?: boolean }).tracked_keywords ? ['ahrefs' as const] : [])];
  return ['gsc'];
}
export const allSources = (outcomes: readonly ToolOutcome[]) => [...new Set(outcomes.flatMap(sourcesOf))];

const dayOnly = (value: string) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const invented = (data: ProviderDeckData) => data.synthetic || data.origin === 'synthetic';
const fetched = (data: ProviderDeckData): UpdatedAt | undefined => (data.fetchedAt && !invented(data) ? { at: data.fetchedAt, ...(data.oldestFetchedAt ? { oldest: data.oldestFetchedAt } : {}) } : undefined);
/** Both retrievals as one span. */
const joined = (first?: UpdatedAt, second?: UpdatedAt): UpdatedAt | undefined => { if (!first || !second) return first ?? second; const times = [first.at, second.at, first.oldest ?? first.at, second.oldest ?? second.at].sort(); return { at: times.at(-1)!, ...(times[0] !== times.at(-1) ? { oldest: times[0] } : {}) }; };
/** When Search Console or Semrush supplied the figures; the oldest of the lists used. */
export const answerUpdated = (outcomes: readonly ToolOutcome[]): UpdatedAt | undefined => { const oldest = outcomes.map(outcome => (outcome.deckData?.kind === 'semrush_snapshot' ? outcome.deckData.retrievedAt : sourcesOf(outcome).includes('gsc') ? outcome.updatedAt : undefined)).filter((at): at is string => Boolean(at)).sort()[0]; return oldest ? { at: oldest } : undefined; };
/** The day an Ahrefs list was measured, when it is not the period of the key figures. */
const listDay = (data: ProviderDeckData) => { if (data.provider !== 'ahrefs' || !data.list?.range) return null; const label = formatRange(data.list.range); return label === data.periodLabel ? null : label; };
/** One short line per source: what it covers, for which period, and how recent it is. */
export function sourceNotes(outcomes: readonly ToolOutcome[]): SourceNote[] {
  const notes: SourceNote[] = []; const add = (source: SourceId, covers: string, period: string, status: string, updated?: UpdatedAt) => { const same = notes.find(note => note.source === SOURCE_LABEL[source] && note.period === period.replace(/ \(.*\)$/, '') && note.status === status); if (same) { if (!same.covers.includes(covers)) same.covers += `; ${covers}`; const span = joined(same.updated, updated); if (span) same.updated = span; } else notes.push({ source: SOURCE_LABEL[source], covers, period: period.replace(/ \(.*\)$/, ''), status, ...(updated ? { updated } : {}) }); };
  for (const outcome of outcomes) {
    const data = outcome.deckData; const at = answerUpdated([outcome]); const final = at ? '' : 'Final data';
    if (data?.kind === 'provider_report') {
      if (data.provider === 'combined') { add('gsc', `Clicks and positions, ${data.covers}`, data.periodLabel, final, at); add('ga4', `Organic sessions, ${data.covers}`, data.periodLabel, fetched(data) ? '' : final, fetched(data)); if (sourcesOf(outcome).includes('ahrefs')) add('ahrefs', 'Tracked keywords per page, desktop, United States', data.notices.find(note => /^Ahrefs tracked keywords/.test(note))?.match(/measured ([^,]+(?:, \d{4})?)/)?.[1] ?? 'latest measurement', ''); }
      else add(data.provider === 'semrush' ? 'semrush' : data.provider, capital(data.covers), `${data.periodLabel}${listDay(data) ? `; list: ${listDay(data)}` : ''}`, [data.estimated && 'Estimates', invented(data) && 'Invented preview figures'].filter(Boolean).join('. '), fetched(data));
    } else if (data?.kind === 'semrush_snapshot') add('semrush', 'Whole website, United States', data.period ? businessPeriod({ start: `${data.period}-01`, end: lastDay(data.period) }) : 'latest data', 'Estimates', at);
    else add('gsc', capital(outcome.scope?.label ?? 'whole website, all countries'), describePeriod(outcome.range), final, at);
  }
  return notes;
}
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

type Row = { source: string; metric: string; unit: 'count' | 'percent' | 'position'; value: number | null; previous: number | null; period: string };
const show = (unit: Row['unit'], value: number | null) => (value === null ? 'Not available' : unit === 'percent' ? `${value.toFixed(2)}%` : unit === 'position' ? value.toFixed(2) : n0(value));
function rowsOf(outcome: ToolOutcome, name: string): Row[] {
  const data = outcome.deckData; const source = name;
  if (data?.kind === 'search_performance') { const { totals: t, previousTotals: p } = data as SearchPerformanceDeckData; const period = businessPeriod(outcome.range); return [{ source, metric: 'Clicks', unit: 'count', value: t.clicks, previous: p?.clicks ?? null, period }, { source, metric: 'Impressions', unit: 'count', value: t.impressions, previous: p?.impressions ?? null, period }, { source, metric: 'CTR', unit: 'percent', value: t.ctr * 100, previous: p ? p.ctr * 100 : null, period }, { source, metric: 'Average position', unit: 'position', value: t.impressions ? t.position : null, previous: p?.impressions ? p.position : null, period }]; }
  if (data?.kind === 'provider_report') return data.figures.map(item => ({ source, metric: item.label, unit: item.unit, value: item.value, previous: item.previous, period: data.periodLabel.replace(/ \(.*\)$/, '') }));
  if (data?.kind === 'semrush_snapshot') { const snapshot = data as SemrushDeckData; const period = snapshot.period ? businessPeriod({ start: `${snapshot.period}-01`, end: lastDay(snapshot.period) }) : dayOnly(snapshot.retrievedAt); return snapshot.aggregate.filter(item => !item.band).map(item => ({ source, metric: item.label.replace(/ \(Semrush( estimate)?\)/, ''), unit: 'count' as const, value: item.value, previous: item.previous ?? null, period })); }
  return [];
}
/** Whether an outcome has totals that can stand in the table of all sources. */
export const hasFigures = (outcome: ToolOutcome) => outcome.deckData?.kind === 'search_performance' || outcome.deckData?.kind === 'semrush_snapshot' || Boolean(providerData(outcome)?.figures.length);

/** The figures of every source side by side, each with its own period. Nothing is added up across sources. */
export function sourceTable(outcomes: readonly ToolOutcome[]): Extract<ResolvedSlide, { type: 'data_table' }> | null {
  const used = outcomes.filter(hasFigures); if (!used.length) return null;
  const name = (outcome: ToolOutcome) => {
    const [source] = sourcesOf(outcome); const label = SOURCE_LABEL[source]; const others = used.filter(item => sourcesOf(item)[0] === source); if (others.length < 2) return label;
    const data = providerData(outcome); const sameReport = others.every(item => providerData(item)?.report === data?.report); return `${label}, ${sameReport ? String((outcome.input as { device?: string }).device ?? outcome.scope?.label ?? data?.title ?? '') : (data?.title ?? 'search').toLowerCase()}`;
  };
  const rows = used.flatMap(outcome => rowsOf(outcome, name(outcome))); const compared = rows.some(row => row.previous !== null); const periods = new Set(rows.map(row => row.period));
  const columns: TableColumn[] = [{ key: 'source', label: 'Source', type: 'text', width: 'label' }, { key: 'metric', label: 'Metric', type: 'text', width: 'label' }, { key: 'value', label: 'Value', type: 'text', align: 'right' }, ...(compared ? [{ key: 'previous', label: 'Before', type: 'text' as const, align: 'right' as const }, { key: 'change', label: 'Change', type: 'text' as const, align: 'right' as const }] : []), ...(periods.size > 1 ? [{ key: 'period', label: 'Measured for', type: 'text' as const }] : [])];
  const exportColumns: TableColumn[] = [{ key: 'source', label: 'Source', type: 'text' }, { key: 'metric', label: 'Metric', type: 'text' }, { key: 'value', label: 'Value', type: 'number' }, ...(compared ? [{ key: 'previous', label: 'Before', type: 'number' as const }, { key: 'change', label: 'Change', type: 'number' as const }] : []), { key: 'period', label: 'Measured for', type: 'text' }];
  const several = new Set(used.flatMap(sourcesOf)).size > 1;
  return {
    section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'data_table', title: several ? 'Figures by source' : 'Figures', columns, totalRows: rows.length,
    rows: rows.map(row => ({ source: row.source, metric: row.metric, value: show(row.unit, row.value), ...(compared ? { previous: row.previous === null ? 'Not available' : show(row.unit, row.previous), change: row.value === null || row.previous === null ? '' : changeWords(row.unit, row.value, row.previous) } : {}), ...(periods.size > 1 ? { period: row.period } : {}) })),
    exportTable: { columns: exportColumns, rows: rows.map(row => ({ source: row.source, metric: row.unit === 'percent' ? `${row.metric} (%)` : row.metric, value: row.value, ...(compared ? { previous: row.previous, change: row.value !== null && row.previous !== null ? row.value - row.previous : null } : {}), period: row.period })) },
    note: several ? 'Each source measures something different, so figures of different sources are shown side by side and never added up.' : undefined,
  };
}

const totalsOf = (figures: ProviderFigure[]): MetricTotal[] => figures.filter(item => METRIC_BY_KEY[item.key]).map(item => ({ key: item.key, current: item.value, previous: item.previous, pctChange: item.value !== null && item.previous ? (item.value - item.previous) / item.previous * 100 : null, perPeriod: item.value, goalProgress: null }));
/** Cards and charts of one report; its list is added by the caller, which knows the stored table. */
export function providerSlides(data: ProviderDeckData, options: { cards: boolean }): { group: 'kpis' | 'charts'; slide: ResolvedSlide }[] {
  const section = { section: 'traffic' as const, sectionLabel: 'Traffic', sectionIndex: '03' }; const slides: { group: 'kpis' | 'charts'; slide: ResolvedSlide }[] = []; const source = data.provider === 'combined' ? '' : SOURCE_LABEL[data.provider];
  const totals = totalsOf(data.figures); if (options.cards && totals.length) slides.push({ group: 'kpis', slide: { ...section, type: 'kpi_tiles', title: 'Key Metrics', subtitle: `${source}, ${data.periodLabel}${data.previousLabel ? ` vs ${data.previousLabel}` : ''}.`, totals } });
  // Only metrics that have a value in several periods make a line.
  const metrics = data.figures.map(item => item.key).filter(key => METRIC_BY_KEY[key] && data.series.filter(point => typeof point[key] === 'number').length > 1).slice(0, 4);
  if (metrics.length) slides.push({ group: 'charts', slide: { ...section, type: 'trend_chart', title: `${data.title} over time`, subtitle: `${source}${data.estimated ? ' estimates' : ''}, ${data.covers}. Each metric has its own axis.`, chart: 'line', indexed: false, metrics, series: data.series } });
  if (data.bands) slides.push({ group: 'charts', slide: { ...section, type: 'share_chart', title: data.bands.title, subtitle: `${source}, ${data.covers}, ${data.periodLabel}.`, chart: 'bar', valueLabel: data.bands.valueLabel, unit: 'count', rows: data.bands.rows, ...(data.bands.note ? { note: data.bands.note } : {}) } });
  if (data.list?.chart) slides.push({ group: 'charts', slide: { ...section, type: 'share_chart', title: data.list.title, subtitle: `${listDay(data) ?? data.periodLabel}. Same rows as the table.`, chart: 'bar', valueLabel: data.list.chart.valueLabel, unit: data.list.chart.unit, rows: data.list.chart.rows } });
  return slides;
}

/** "Referring Domains" in running text; names such as AI Overview keep their capitals. */
const soft = (label: string) => label.replace(/(?<!AI )\b[A-Z][a-z-]+\b/g, word => word.toLowerCase());
const phrase = (item: ProviderFigure, before: string | null, first: 'value' | 'label' = 'value') => `${first === 'value' ? `${show(item.unit, item.value)} ${soft(item.label)}` : `${soft(item.label)}: ${show(item.unit, item.value)}`}${item.previous !== null && item.value !== null && before ? ` (${changeWords(item.unit, item.value, item.previous)} than in ${before})`.replace(/unchanged( \([^)]*\))? than in/, 'unchanged from') : ''}`;
/** A sentence with the calculated figures, used when no AI text is needed or available. */
export function providerSentence(outcome: ToolOutcome, asked: readonly string[] = []): string | null {
  const data = outcome.deckData;
  if (data?.kind === 'search_performance') { const { totals: t, previousTotals: p } = data as SearchPerformanceDeckData; return `Google Search Console recorded ${n0(t.clicks)} clicks${p ? ` (${changeWords('count', t.clicks, p.clicks)} than in ${businessPeriod(outcome.comparison!.range)})` : ''} and ${n0(t.impressions)} impressions${outcome.scope ? ` for ${outcome.scope.label}` : ''} in ${businessPeriod(outcome.range)}.`; }
  if (data?.kind === 'semrush_snapshot') {
    const of = (key: string) => data.aggregate.find(item => item.cite.startsWith(`${key}:`)); const words = of('semrush_organic_keywords'); const visits = of('semrush_estimated_traffic'); const than = data.comparedWith; const when = data.period ? `for ${businessPeriod({ start: `${data.period}-01`, end: lastDay(data.period) })}` : `in its latest data (${dayOnly(data.reportedAt ?? data.retrievedAt)})`;
    const part = (item: typeof words, name: string) => (item?.value ? `${n0(item.value)} ${name}${than && item.previous ? ` (${changeWords('count', item.value, item.previous)} than for ${than})`.replace(/unchanged( \([^)]*\))? than for/, 'the same as for') : ''}` : null);
    const parts = [part(words, 'organic keywords'), part(visits, 'organic visits a month')].filter(Boolean); const first = data.keywords[0]; const listed = (outcome.input as { report?: string }).report === 'keywords' && first;
    return parts.length || listed ? `${parts.length ? `Semrush estimates ${parts.join(' and ')} in the United States ${when}.` : ''}${listed ? ` First in its keyword list: “${first.keyword}”${first.position !== null ? ` (position ${n0(first.position)})` : ''}.` : ''}`.trim() : null;
  }
  if (data?.kind !== 'provider_report') return null;
  const period = data.periodLabel.replace(/ \(.*\)$/, ''); const before = data.previousLabel?.replace(/ \(.*\)$/, '') ?? null;
  if (data.provider === 'combined') { const what = data.title.replace(/^Pages/, 'pages'); return data.list?.total ? `${data.list.checked ? `Of the ${n0(data.list.checked)} pages compared, ${n0(data.list.total)} are ${what}` : `${n0(data.list.total)} ${what}`}, ${period} compared with ${before}.${data.list.leader ? ` ${data.list.leader} is first in the table.` : ''}` : `No ${what} were found for ${period} compared with ${before}.`; }
  if (data.provider === 'semrush') return data.list?.total ? `Semrush lists ${n0(data.list.total)} ${data.title.replace(/ \(Semrush estimates\)$/, '').replace(/^./, letter => letter.toLowerCase()).replace('estimates by country', 'countries and devices with estimates')} (${period}).${data.list.leader ? ` First in the list: ${data.list.leader}.` : ''}` : null;
  const given = data.figures.filter(item => item.value !== null); const named = data.provider === 'ga4' ? asked.map(key => given.find(item => item.key === key)).filter((item): item is ProviderFigure => Boolean(item)) : []; const known = named.length > 1 ? named : named.length && named[0] !== given[0] ? [named[0], given[0]] : given.slice(0, data.provider === 'ga4' ? 1 : 4); const lead = data.list?.leader ? ` First in the list${listDay(data) ? ` (${listDay(data)})` : ''}: ${data.list.leader}.` : '';
  if (data.empty) return `${SOURCE_LABEL[data.provider as 'ga4' | 'ahrefs']} has no data for this selection in ${period} (${data.covers}).`;
  if (!known.length) return data.list?.leader ? `${data.title}, ${period}.${lead}` : null;
  return data.provider === 'ga4' ? `Google Analytics recorded ${known.map(item => item.unit === 'percent' ? `an ${phrase(item, before, 'label').replace(': ', ' of ')}` : phrase(item, before)).join(' and ')} in ${period} (${data.covers}).${lead}` : `Ahrefs, ${data.covers}, ${period}. ${data.list?.counted ? `${n0(data.list.total)} ${data.list.counted}. ` : ''}${known.map(item => phrase(item, before, 'label')).join('; ').replace(/^[a-z]/, letter => letter.toUpperCase())}.${lead}`;
}
/** Sources whose main figure an answer does not give, because it was left out or its sentence did not pass the checks. */
export function missingFigures(outcomes: readonly ToolOutcome[], text: string, asked: readonly string[] = []): string[] {
  const said = new Set<string>();
  return outcomes.flatMap(outcome => { const data = outcome.deckData; if (data?.kind !== 'provider_report' || data.provider === 'combined') return []; const same = `${data.provider} ${data.report} ${data.covers} ${data.periodLabel}`; if (said.has(same)) return []; said.add(same); const main = data.figures.find(item => item.key === asked[0] && item.value !== null) ?? data.figures.find(item => item.value !== null); if (data.empty) return [providerSentence(outcome)!]; const sentence = main && !text.includes(show(main.unit, main.value!)) ? providerSentence(outcome, asked) : null; return sentence ? [sentence] : []; });
}
export function providerFigureLine(data: ProviderDeckData): string { return `${data.provider === 'combined' ? 'Search Console and Google Analytics' : SOURCE_LABEL[data.provider]}, ${data.title}, ${data.periodLabel}${data.previousLabel ? ` vs ${data.previousLabel}` : ''}: ${data.figures.filter(item => item.value !== null).map(item => `${item.label} ${show(item.unit, item.value)}${item.previous === null ? '' : ` (before ${show(item.unit, item.previous)})`}`).join(' · ') || `${n0(data.list?.total ?? 0)} rows`}.`; }
