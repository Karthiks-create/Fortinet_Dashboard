import './no-local-data';
import { convertSemrushRows, parseSemrushDelimited } from '../lib/semrush-import';

const csv = `Keyword,Position,Date,Domain,Database\nfirewall,2,2026-11-01,fortinet.com,us\nnetwork security,12,2026-11-01,fortinet.com,us`;
const complete = convertSemrushRows(parseSemrushDelimited(csv), { sourceFile: 'synthetic.csv', format: 'csv' });
if (complete.periods[0]?.coverage !== 'complete' || complete.periods[0].data[0].positions_1_3 !== 1 || complete.periods[0].data[0].positions_11_20 !== 1) throw new Error('Synthetic keyword-position import failed.');
const trend = convertSemrushRows([{ date: '2026-10', organic_keywords: '100', organic_traffic: '2500', rank: '42' }], { sourceFile: 'synthetic.xlsx', format: 'xlsx', domain: 'fortinet.com', database: 'us' });
if (trend.periods[0]?.coverage !== 'limited' || trend.periods[0].data[0].organic_keywords !== 100) throw new Error('Synthetic trend import failed.');
console.log(JSON.stringify({ passed: true, completeCoverage: complete.periods[0].coverage, trendCoverage: trend.periods[0].coverage, noLiveData: true }));
