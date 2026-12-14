import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import fs from 'node:fs/promises';
import { writeSnapshot } from '../lib/semrush-snapshots';

const diagnosticPath = 'data/fortinet/semrush/diagnostics/2026-12-12T08-19-53-284Z-resource_rank_history.json';
const split = (line: string) => line.split(';').map(value => value.replace(/^"|"$/g, '').trim());

async function main() {
  const diagnostic = JSON.parse(await fs.readFile(diagnosticPath, 'utf8')) as { capturedAt: string; payload?: { structuredContent?: { data?: string } } };
  const text = diagnostic.payload?.structuredContent?.data ?? '';
  const lines = text.split(/\r?\n/).filter(Boolean);
  const headers = split(lines[0]).map(value => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''));
  const values = split(lines.slice(1).map((line) => line).find(line => line.endsWith('20261115')) ?? '');
  if (!values.length) throw new Error('November row was not found in the retained diagnostic.');
  const data: Record<string, unknown> = {};
  headers.forEach((header, index) => { if (header) data[header] = values[index] ?? ''; });
  data.serp_ai_overview_keywords = values[15] ?? '';
  data.serp_ai_overview_positions = values[16] ?? '';
  data.date = values[17] ?? '';
  const bands = ['positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100'];
  bands.forEach((key, index) => { data[key] = values[index + 2] ?? ''; });
  const number = (value: unknown) => Number(String(value ?? '').replace(/[,\s$]/g, '')) || 0;
  const distributionTotal = bands.reduce((sum, key) => sum + number(data[key]), 0);
  const keywords = number(data.organic_keywords);
  const notes = [`Source date returned by Semrush: ${data.date}.`, ...(distributionTotal !== keywords ? [`Returned ranking distribution totals ${distributionTotal} while organic_keywords is ${keywords}; values are preserved without normalization.`] : [])];
  await writeSnapshot({ client: 'fortinet', domain: process.env.SEMRUSH_DOMAIN ?? 'fortinet.com', database: process.env.SEMRUSH_DATABASE ?? 'us', snapshotType: 'historical', reportingPeriod: '2026-11', period: '2026-11', sourcePeriod: '2026-11', retrievedAt: diagnostic.capturedAt, reportType: 'resource_rank_history', sourceReport: 'resource_rank_history', coverage: 'limited', rowCount: 1, apiUnits: 20, notes, data: [{ ...data, distribution_total: distributionTotal, distribution_gap: keywords - distributionTotal }] });
  console.log(JSON.stringify({ recovered: true, reportingPeriod: '2026-11', sourceDate: data.date, snapshot: 'data/fortinet/semrush/2026-11.json', apiUnits: 20, distributionTotal, organicKeywords: keywords }, null, 2));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Recovery failed'); process.exitCode = 1; });
