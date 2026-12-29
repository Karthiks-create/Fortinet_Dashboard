import './semrush-fixture';
import { loadSemrushAiContext } from '../lib/semrush-ai-context';
import { buildSemrushDeck } from '../lib/source-aware-deck';

async function main() {
const context = await loadSemrushAiContext('historical', '2026-11');
if (!context) throw new Error('Historical Semrush snapshot was not loaded.');
const deck = await buildSemrushDeck('Show November organic keyword performance and individual keyword rankings', context, false, undefined, false);
const kpis = deck.slides.find(slide => slide.type === 'kpi_tiles');
if (!kpis || kpis.type !== 'kpi_tiles') throw new Error('Semrush KPI slide was not created.');
const values = Object.fromEntries(kpis.totals.map(total => [total.key, total.current]));
if (values.overall_keywords_semrush !== 7001 || values.semrush_organic_traffic !== 3002 || values.semrush_rank !== 94) throw new Error('Semrush aggregate values were not preserved.');
const table = deck.slides.find(slide => slide.type === 'page_table');
if (!table || table.type !== 'page_table' || table.rows.length !== 20) throw new Error('Limited keyword dataset was not exposed as 20 rows.');
for (const [prompt, title] of [['Show top competitors', 'Organic competitors'], ['Show top landing pages', 'Organic landing pages'], ['Show subdomain performance', 'Organic subdomains']] as const) {
  const report = await buildSemrushDeck(prompt, context, false, undefined, false);
  const dataTable = report.slides.find(slide => slide.type === 'page_table' && slide.title === title);
  if (!dataTable || dataTable.type !== 'page_table' || dataTable.rows.length !== 20) throw new Error(`${title} dataset was not exposed.`);
}
const combined = await buildSemrushDeck('Compare GSC clicks with Semrush estimated traffic', context, true, { report: { totals: { clicks: 10, impressions: 100, ctr: 0.1, position: 5 }, trend: [{ date: '2026-11-01', clicks: 10, impressions: 100, ctr: 0.1, position: 5 },], fetchedAt: '2026-12-12T00:00:00.000Z' }, previous: null }, false);
const combinedKeys = combined.slides.flatMap(slide => slide.type === 'kpi_tiles' ? slide.totals.map(total => total.key) : []);
if (!combinedKeys.includes('gsc_clicks') || !combinedKeys.includes('semrush_organic_traffic')) throw new Error('Combined source metrics were not kept separate.');
console.log(JSON.stringify({ passed: true, reportingPeriod: context.snapshot.reportingPeriod, keywordRows: table.rows.length, semrushOrganicKeywords: values.overall_keywords_semrush, combinedSources: ['gsc', 'semrush'] }));
}
void main();
