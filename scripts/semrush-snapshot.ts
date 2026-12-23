import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import { readSnapshot, availableSnapshotPeriods } from '../lib/semrush-snapshots';
import { SemrushMcpClient } from '../lib/semrush-mcp';
import { writeSnapshot } from '../lib/semrush-snapshots';

const months = (process.env.SEMRUSH_SNAPSHOT_MONTHS ?? '2026-10,2026-11').split(',').map(v => v.trim()).filter(Boolean);
const maxUnits = Number(process.env.SEMRUSH_MAX_API_UNITS ?? 2000);
const domain = process.env.SEMRUSH_DOMAIN ?? 'fortinet.com';
const database = process.env.SEMRUSH_DATABASE ?? 'us';

function plan() {
  const existing = new Set<string>();
  return Promise.all(months.map(async period => { const snapshot = await readSnapshot(period); if (snapshot) existing.add(period); return { period, cached: Boolean(snapshot) }; })).then(rows => {
    const missing = rows.filter(row => !row.cached).length;
    // The existing domain rank history connector prices monthly rows at 10 units;
    // this is an estimate and the script refuses to exceed the configured budget.
    const estimatedUnits = missing * 10;
    console.log(JSON.stringify({ mode: process.env.SEMRUSH_MODE ?? 'snapshot', domain, database, periods: rows, reports: ['resource_rank_history'], estimatedApiUnits: estimatedUnits, maxApiUnits: maxUnits, balance: 'not queried', note: 'No metered request was made. The discovered MCP toolset exposes no documented non-metered balance operation.' }, null, 2));
  });
}

async function main() {
  const command = process.argv[2] ?? 'plan';
  const live = process.argv.includes('--live');
  const schemaOnly = process.argv.includes('--schema-only');
  if (command === 'status') { console.log(JSON.stringify({ directory: 'data/fortinet/semrush', periods: await availableSnapshotPeriods() }, null, 2)); return; }
  if (command === 'plan') {
    await plan();
    if (live) {
      const client = new SemrushMcpClient();
      const tools = await client.listTools();
      if (schemaOnly) {
        console.log(JSON.stringify({ resourceRankHistory: await client.callReadOnlyCatalog('get_report_schema', { report: 'resource_rank_history' }) }, null, 2));
        return;
      }
      const catalogs: Record<string, unknown> = {};
      for (const name of ['organic_research', 'domain_overview', 'traffic_overview']) {
        if (tools.some(tool => tool.name === name)) catalogs[name] = await client.callReadOnlyCatalog(name);
      }
      const schemas: Record<string, unknown> = {};
      for (const report of ['resource_rank_history', 'resource_organic', 'domain_rank']) {
        if (tools.some(tool => tool.name === 'get_report_schema')) schemas[report] = await client.callReadOnlyCatalog('get_report_schema', { report });
      }
      console.log(JSON.stringify({ liveDiscovery: true, tools: tools.map(tool => tool.name), catalogs, schemas }, null, 2));
    }
    return;
  }
  if (command === 'fetch-current') {
    if (!process.argv.includes('--confirm')) throw new Error('Refusing metered retrieval. Review the current-data plan, then pass --confirm explicitly.');
    if (!process.env.SEMRUSH_API_KEY) throw new Error('SEMRUSH_API_KEY is not configured.');
    const client = new SemrushMcpClient();
    const result = await client.executeReport('domain_rank', {
      target: domain,
      database,
      export_columns: ['domain', 'rank', 'organic_keywords', 'positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100', 'organic_traffic', 'organic_traffic_cost'],
    }, { confirmedUnits: 0, saveDiagnostic: true });
    const rawRows = extractRows(result);
    const rows = rawRows.map(row => normalizeRow({
      ...row,
      positions_1_3: row.positions_1_3 ?? row.X0,
      positions_4_10: row.positions_4_10 ?? row.X1,
      positions_11_20: row.positions_11_20 ?? row.X2,
      positions_21_30: row.positions_21_30 ?? row.X3,
      positions_31_40: row.positions_31_40 ?? row.X4,
      positions_41_50: row.positions_41_50 ?? row.X5,
      positions_51_60: row.positions_51_60 ?? row.X6,
      positions_61_70: row.positions_61_70 ?? row.X7,
      positions_71_80: row.positions_71_80 ?? row.X8,
      positions_81_90: row.positions_81_90 ?? row.X9,
      positions_91_100: row.positions_91_100 ?? row.XA,
    })).filter(row => row.period);
    if (rawRows.length && !rows.length) throw new Error(`Semrush domain_rank returned valid row data but no reporting date field; columns: ${Object.keys(rawRows[0]).join(', ')}. No snapshot was written.`);
    if (rows.length !== 1) throw new Error(`Semrush domain_rank returned ${rows.length} dated rows; no snapshot was written.`);
    const row = rows[0];
    await writeSnapshot({ client: 'fortinet', domain, database, snapshotType: 'historical', reportingPeriod: row.period, period: row.period, sourcePeriod: row.sourcePeriod, retrievedAt: new Date().toISOString(), reportType: 'domain_rank', coverage: 'limited', rowCount: 1, apiUnits: 10, data: [row.data] });
    console.log(JSON.stringify({ report: 'domain_rank', period: row.period, data: row.data, snapshot: `data/fortinet/semrush/${row.period}.json`, apiUnitsConsumed: 10, coverage: 'limited' }, null, 2));
    return;
  }
  if (command === 'fetch-november') {
    if (!process.argv.includes('--confirm')) throw new Error('Refusing metered retrieval. Pass --confirm explicitly.');
    if (!process.env.SEMRUSH_API_KEY) throw new Error('SEMRUSH_API_KEY is not configured.');
    const client = new SemrushMcpClient();
    const result = await client.executeReport('resource_rank_history', {
      target: domain,
      database,
      display_limit: 2,
      display_sort: 'date_desc',
      export_columns: ['rank', 'organic_keywords', 'positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100', 'organic_traffic', 'organic_traffic_cost', 'serp_ai_overview_keywords', 'serp_ai_overview_positions', 'date'],
    }, { confirmedUnits: 0, saveDiagnostic: true });
    const rawRows = extractRows(result);
    const rows = rawRows.map(normalizeRow).filter(row => row.period === '2026-11');
    if (rows.length !== 1) throw new Error(`Semrush resource_rank_history returned ${rows.length} November rows; received periods: ${rawRows.map(row => normalizeRow(row).period || 'unknown').join(', ') || 'none'}. No snapshot was written.`);
    const row = rows[0];
    const usage = findUsage(result);
    const units = usage.api_units ?? 10;
    const distributionKeys = ['positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100'];
    const distributionTotal = distributionKeys.reduce((sum, key) => sum + numeric(row.data[key]), 0);
    const keywordTotal = numeric(row.data.organic_keywords);
    const notes = distributionTotal !== keywordTotal ? [`Returned ranking distribution totals ${distributionTotal} while organic_keywords is ${keywordTotal}; values are preserved without normalization.`] : [];
    await writeSnapshot({ client: 'fortinet', domain, database, snapshotType: 'historical', reportingPeriod: row.period, period: row.period, sourcePeriod: row.sourcePeriod, retrievedAt: new Date().toISOString(), reportType: 'resource_rank_history', sourceReport: 'resource_rank_history', coverage: 'limited', rowCount: 1, apiUnits: units, notes, data: [{ ...row.data, distribution_total: distributionTotal, distribution_gap: keywordTotal - distributionTotal }] });
    console.log(JSON.stringify({ report: 'resource_rank_history', reportingPeriod: row.period, recordsRetrieved: 1, apiUnitsConsumed: units, apiUnitsLeft: usage.api_units_left ?? null, snapshot: `data/fortinet/semrush/${row.period}.json`, notes }, null, 2));
    return;
  }
  if (command === 'fetch-november-keywords') {
    if (!process.argv.includes('--confirm')) throw new Error('Refusing metered retrieval. Pass --confirm explicitly.');
    if (!process.env.SEMRUSH_API_KEY) throw new Error('SEMRUSH_API_KEY is not configured.');
    const client = new SemrushMcpClient();
    const result = await client.executeReport('resource_organic', {
      target: domain,
      database,
      display_date: '2026-11-15',
      display_limit: 20,
      display_offset: 0,
      display_sort: 'position_asc',
      export_columns: ['keyword', 'position', 'volume', 'traffic', 'url', 'timestamp'],
    }, { confirmedUnits: 0, saveDiagnostic: true });
    const rows = extractRows(result).map(row => canonicalizeRow(row));
    const usage = findUsage(result);
    const units = usage.api_units ?? rows.length * 50;
    if (!rows.length) throw new Error('Semrush resource_organic returned no parseable November keyword rows; no snapshot was written.');
    const period = '2026-11';
    const current = await readSnapshot(period);
    if (!current) throw new Error('November aggregate snapshot is required before attaching keyword rows.');
    await writeSnapshot({ ...current, retrievedAt: new Date().toISOString(), reportType: 'resource_rank_history+resource_organic', sourceReport: 'resource_organic', coverage: 'limited', rowCount: current.data.length + rows.length, apiUnits: (current.apiUnits ?? 0) + units, notes: [...(current.notes ?? []), `Limited keyword-position sample: ${rows.length} rows; not a complete keyword export.`], data: [...current.data, ...rows] });
    console.log(JSON.stringify({ report: 'resource_organic', reportingPeriod: period, recordsRetrieved: rows.length, apiUnitsConsumed: units, apiUnitsLeft: usage.api_units_left ?? null, snapshot: `data/fortinet/semrush/${period}.json`, coverage: 'limited' }, null, 2));
    return;
  }
  if (command !== 'fetch') throw new Error('Use plan, fetch, fetch-current, fetch-november, fetch-november-keywords, or status.');
  if (process.argv.includes('--confirm') !== true) throw new Error('Refusing metered retrieval. Review npm run semrush:plan output, then pass --confirm explicitly.');
  const missing = (await Promise.all(months.map(async period => ({ period, snapshot: await readSnapshot(period) })))).filter(row => !row.snapshot);
  const estimate = missing.length * 10;
  if (estimate > maxUnits) throw new Error(`Estimated request budget ${estimate} exceeds SEMRUSH_MAX_API_UNITS=${maxUnits}.`);
  if (!process.env.SEMRUSH_API_KEY) throw new Error('SEMRUSH_API_KEY is not configured.');
  const client = new SemrushMcpClient();
  const result = await client.executeReport('resource_rank_history', {
    target: domain,
    database,
    // The report has no date parameter. Request the smallest useful page and
    // let the response date determine which historical month was returned.
    display_limit: 1,
    display_offset: 1,
    display_sort: 'date_desc',
    export_columns: ['rank', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost', 'date'],
  }, { confirmedUnits: 0, saveDiagnostic: true });
  const rows = extractRows(result);
  const normalized = rows.map(normalizeRow);
  const requested = new Set(months);
  const selected = normalized.filter(row => requested.has(row.period));
  if (selected.length !== months.length || selected.some(row => !row.period || row.period !== row.sourcePeriod)) {
    throw new Error(`Semrush returned unexpected historical periods. Received: ${normalized.map(row => row.period || 'unknown').join(', ') || 'none'}. No snapshots were written.`);
  }
  for (const row of selected) await writeSnapshot({ client: 'fortinet', domain, database, snapshotType: 'historical', reportingPeriod: row.period, period: row.period, sourcePeriod: row.sourcePeriod, retrievedAt: new Date().toISOString(), reportType: 'resource_rank_history', coverage: 'complete', rowCount: 1, apiUnits: 10, data: [row.data] });
  console.log(JSON.stringify({ retrieved: selected.map(row => ({ period: row.period, data: row.data })), snapshots: selected.map(row => `data/fortinet/semrush/${row.period}.json`), apiUnitsConsumed: selected.length * 10 }, null, 2));
}

function extractRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(row => row && typeof row === 'object').map(row => canonicalizeRow(row as Record<string, unknown>));
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return [];
    try { return extractRows(JSON.parse(text)); } catch {}
    return parseDelimited(text);
  }
  if (!value || typeof value !== 'object') return [];
  const object = value as Record<string, unknown>;
  for (const key of ['structuredContent', 'rows', 'data', 'results', 'items', 'body', 'result']) { const found = extractRows(object[key]); if (found.length) return found; }
  for (const item of Array.isArray(object.content) ? object.content : []) if (item && typeof item === 'object' && (item as Record<string, unknown>).type === 'text') {
    const found = extractRows(String((item as Record<string, unknown>).text ?? ''));
    if (found.length) return found;
  }
  return [];
}

function parseDelimited(text: string): Record<string, unknown>[] {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const delimiters = ['\t', ',', ';', '|'];
  const delimiter = delimiters.sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  const split = (line: string) => {
    const values: string[] = []; let current = ''; let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char === '"' && line[index + 1] === '"' && quoted) { current += '"'; index += 1; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (char === delimiter && !quoted) { values.push(current.trim()); current = ''; } else current += char;
    }
    values.push(current.trim());
    return values;
  };
  const headers = split(lines[0]).map(cleanKey);
  if (!headers.some(header => /date|rank|keyword|traffic/i.test(header))) return [];
  return lines.slice(1).map(line => Object.fromEntries(headers.map((header, index) => [header, split(line)[index] ?? ''])));
}

function cleanKey(key: string) { return key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }
function canonicalizeRow(row: Record<string, unknown>) { return Object.fromEntries(Object.entries(row).map(([key, value]) => [cleanKey(key), value])); }
function numeric(value: unknown) { const number = Number(String(value ?? '').replace(/[,\s$]/g, '')); return Number.isFinite(number) ? number : 0; }
function findUsage(value: unknown): { api_units?: number; api_units_left?: number } {
  if (!value || typeof value !== 'object') return {};
  if (Array.isArray(value)) for (const item of value) { const found = findUsage(item); if (found.api_units !== undefined || found.api_units_left !== undefined) return found; }
  const object = value as Record<string, unknown>;
  if (object.usage && typeof object.usage === 'object') return findUsage(object.usage);
  if (object.metadata && typeof object.metadata === 'object') return findUsage(object.metadata);
  if (typeof object.api_units === 'number' || typeof object.api_units_left === 'number') return { api_units: Number(object.api_units), api_units_left: Number(object.api_units_left) };
  for (const child of Object.values(object)) { const found = findUsage(child); if (found.api_units !== undefined || found.api_units_left !== undefined) return found; }
  return {};
}

function normalizeRow(row: Record<string, unknown>) {
  const normalized = canonicalizeRow(row);
  const date = String(normalized.date ?? normalized.period ?? normalized.display_date ?? normalized.report_date ?? '');
  const period = /^\d{4}-\d{2}$/.test(date) ? date : /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) : /^\d{8}$/.test(date) ? `${date.slice(0, 4)}-${date.slice(4, 6)}` : '';
  return { period, sourcePeriod: period, data: normalized };
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Semrush command failed'); process.exitCode = 1; });
