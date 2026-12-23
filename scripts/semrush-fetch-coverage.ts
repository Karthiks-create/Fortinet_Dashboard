import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import { SemrushMcpClient } from '../lib/semrush-mcp';
import { readSnapshot, writeSnapshot, type SemrushSnapshot } from '../lib/semrush-snapshots';

type Row = Record<string, unknown>;
type Dataset = { report: string; reportingPeriod: string | null; retrievedAt: string; coverage: 'complete' | 'limited'; apiUnits: number | null; rows: Row[] };

const target = 'fortinet.com';
const database = 'us';
const date = '2026-11-15';
const datasets: Dataset[] = [];

function key(value: string) { return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }
function parseCsv(text: string): Row[] {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(';').map(key);
  return lines.slice(1).map(line => {
    const cells = line.split(';');
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? '']));
  });
}
function collectText(value: unknown): string[] {
  if (typeof value === 'string') return value.includes('\n') && value.includes(';') ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(collectText);
  if (!value || typeof value !== 'object') return [];
  return Object.values(value as Record<string, unknown>).flatMap(collectText);
}
function rowsFrom(value: unknown): Row[] {
  const text = collectText(value).sort((a, b) => b.length - a.length)[0];
  return text ? parseCsv(text) : [];
}
function usage(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') return {};
  if (Array.isArray(value)) return value.reduce<Record<string, unknown>>((found, item) => ({ ...found, ...usage(item) }), {});
  const object = value as Record<string, unknown>;
  if (object.usage && typeof object.usage === 'object') return usage(object.usage);
  if (object.metadata && typeof object.metadata === 'object') return usage(object.metadata);
  if (typeof object.api_units === 'number' || typeof object.api_units_left === 'number') return object;
  return Object.values(object).reduce<Record<string, unknown>>((found, item) => ({ ...found, ...usage(item) }), {});
}
function units(value: unknown) { const found = usage(value); return typeof found.api_units === 'number' ? found.api_units : null; }

async function run(client: SemrushMcpClient, report: string, params: Record<string, unknown>, reportingPeriod: string | null, coverage: Dataset['coverage'] = 'limited') {
  const response = await client.executeReport(report, params, { confirmedUnits: 0, saveDiagnostic: true });
  const rows = rowsFrom(response);
  const now = new Date().toISOString();
  datasets.push({ report, reportingPeriod, retrievedAt: now, coverage, apiUnits: units(response), rows });
  console.log(JSON.stringify({ report, rows: rows.length, reportingPeriod, apiUnits: units(response) }));
  return rows;
}

async function main() {
  const client = new SemrushMcpClient();
  const competitors = await run(client, 'domain_organic_organic', {
    target, database, display_date: date, display_limit: 20, display_sort: 'common_keywords_desc',
    export_columns: ['domain', 'competition_level', 'common_keywords', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost', 'paid_keywords'],
  }, date);
  const domains = [target, ...competitors.map(row => String(row.domain ?? '').trim()).filter(domain => domain && domain !== target).slice(0, 4)];
  await run(client, 'domain_organic_subdomains', {
    target, database, display_date: date, display_limit: 20, display_sort: 'traffic_desc', export_columns: ['url', 'keywords_count', 'traffic', 'traffic_share'],
  }, date);
  await run(client, 'resource_organic_unique', {
    target, database, display_date: date, display_limit: 20, display_sort: 'traffic_desc', export_columns: ['url', 'keywords_count', 'traffic', 'traffic_share'],
  }, date);
  await run(client, 'domain_domains', {
    domains, database, display_date: date, display_limit: 20, display_sort: 'position_domain_1_asc',
    export_columns: ['keyword', 'position_domain_1', 'position_domain_2', 'position_domain_3', 'position_domain_4', 'position_domain_5', 'results', 'cpc', 'volume', 'keyword_difficulty', 'competitive_density', 'trend'],
  }, date);
  await run(client, 'backlinks_overview', { target, target_type: 'root_domain', export_columns: ['total', 'domains_num', 'ips_num', 'follows_num', 'nofollows_num', 'score', 'trust_score', 'urls_num'] }, null);
  await run(client, 'backlinks_historical', { target, target_type: 'root_domain', display_limit: 12, export_columns: ['date', 'backlinks_num', 'domains_num', 'score'] }, null);
  await run(client, 'backlinks_refdomains', { target, target_type: 'root_domain', display_limit: 20, display_sort: 'domain_authority_score_desc', export_columns: ['domain', 'backlinks_num', 'domain_score', 'domain_trust_score', 'first_seen', 'last_seen', 'ip', 'country'] }, null);
  await run(client, 'backlinks_pages', { target, target_type: 'root_domain', display_limit: 20, display_sort: 'domains_num_desc', export_columns: ['source_url', 'source_title', 'response_code', 'backlinks_num', 'domains_num', 'last_seen', 'external_num', 'internal_num'] }, null);
  await run(client, 'backlinks_anchors', { target, target_type: 'root_domain', display_limit: 20, display_sort: 'domains_num_desc', export_columns: ['anchor', 'domains_num', 'backlinks_num', 'first_seen', 'last_seen'] }, null);

  const snapshot = await readSnapshot('2026-11');
  if (!snapshot) throw new Error('November snapshot is missing.');
  const enriched: SemrushSnapshot & { datasets?: Dataset[] } = { ...snapshot, reportType: `${snapshot.reportType}+coverage`, sourceReport: 'semrush-coverage', datasets, apiUnits: (snapshot.apiUnits ?? 0) + datasets.reduce((sum, item) => sum + (item.apiUnits ?? 0), 0), notes: [...(snapshot.notes ?? []), 'Coverage datasets are aggregate samples from authenticated Semrush reports; they are not complete exports.'] };
  await writeSnapshot(enriched);
  console.log(JSON.stringify({ saved: 'data/fortinet/semrush/2026-11.json', datasets: datasets.map(item => ({ report: item.report, rows: item.rows.length, apiUnits: item.apiUnits })), domains }));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Semrush coverage retrieval failed'); process.exitCode = 1; });
