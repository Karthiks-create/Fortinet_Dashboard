import fs from 'node:fs/promises';
import path from 'node:path';
import { readSnapshot, writeSnapshot, type SemrushSnapshot } from '../lib/semrush-snapshots';

type Row = Record<string, unknown>;
type Dataset = { report: string; reportingPeriod: string | null; retrievedAt: string; coverage: 'complete' | 'limited'; apiUnits: number | null; rows: Row[] };
const directory = path.join(process.cwd(), 'data', 'fortinet', 'semrush', 'diagnostics');
const reports = ['domain_organic_organic', 'domain_organic_subdomains', 'resource_organic_unique'];
function key(value: string) { return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }
function parseCsv(text: string): Row[] {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(';').map(key);
  return lines.slice(1).map(line => Object.fromEntries(headers.map((header, index) => [header, line.split(';')[index] ?? ''])));
}
async function main() {
  const files = await fs.readdir(directory);
  const datasets: Dataset[] = [];
  for (const report of reports) {
    const matches = files.filter(name => name.endsWith(`-${report}.json`)).sort();
    const file = matches.at(-1);
    if (!file) continue;
    const diagnostic = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8')) as Record<string, any>;
    const structured = diagnostic.payload?.structuredContent ?? {};
    const rows = parseCsv(String(structured.data ?? ''));
    const usage = structured.metadata?.usage ?? {};
    datasets.push({ report, reportingPeriod: '2026-11', retrievedAt: diagnostic.capturedAt, coverage: 'limited', apiUnits: Number(usage.api_units), rows });
  }
  const snapshot = await readSnapshot('2026-11');
  if (!snapshot) throw new Error('November snapshot is missing.');
  const enriched: SemrushSnapshot = {
    ...snapshot,
    reportType: `${snapshot.reportType}+coverage`,
    sourceReport: 'semrush-coverage',
    datasets,
    apiUnits: (snapshot.apiUnits ?? 0) + datasets.reduce((sum, dataset) => sum + (dataset.apiUnits ?? 0), 0),
    notes: [...(snapshot.notes ?? []), 'Recovered aggregate coverage datasets from retained diagnostics; samples are limited and not complete exports.', 'Actual additional coverage usage: 6000 API units. The failed domain_domains request returned no usage field and no data.'],
  };
  await writeSnapshot(enriched);
  console.log(JSON.stringify({ recovered: datasets.map(dataset => ({ report: dataset.report, rows: dataset.rows.length, apiUnits: dataset.apiUnits })), snapshot: 'data/fortinet/semrush/2026-11.json' }));
}
void main().catch(error => { console.error(error instanceof Error ? error.message : 'Coverage recovery failed'); process.exitCode = 1; });
