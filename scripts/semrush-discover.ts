import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import { SemrushMcpClient } from '../lib/semrush-mcp';

const catalogNames = ['organic_research', 'domain_overview', 'traffic_overview', 'aio_prompt_tracking', 'position_tracking', 'keyword_research', 'competitors_research', 'backlinks_research', 'site_audit', 'projects', 'audience_research'];

function reportsFrom(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== 'object') return [];
  const object = value as Record<string, unknown>;
  const source = object.reports ?? object.data ?? object.items ?? [];
  const values = Array.isArray(source) ? source : [source];
  return values.filter(item => item && typeof item === 'object').map(item => item as Record<string, unknown>);
}

function schemaSummary(value: unknown) {
  if (!value || typeof value !== 'object') return value;
  const schema = value as Record<string, unknown>;
  const parameters = (schema.parameters ?? schema.properties ?? {}) as Record<string, unknown>;
  return {
    report: schema.report,
    description: schema.description,
    price: schema.price,
    required: Object.entries(parameters).filter(([, item]) => item && typeof item === 'object' && (item as Record<string, unknown>).required === true).map(([key]) => key),
    parameters: Object.fromEntries(Object.entries(parameters).map(([key, item]) => {
      const field = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return [key, { type: field.type, format: field.format, enum: Array.isArray(field.enum) ? field.enum.slice(0, 30) : undefined, default: field.default }];
    })),
  };
}

async function main() {
  const client = new SemrushMcpClient();
  const tools = await client.listTools();
  const catalogs: Record<string, unknown> = {};
  const reports: Record<string, Record<string, unknown>> = {};
  for (const name of catalogNames) {
    if (!tools.some(tool => tool.name === name)) continue;
    try {
      const value = await client.callReadOnlyCatalog(name);
      catalogs[name] = reportsFrom(value).map(item => ({ name: item.name ?? item.report ?? item.report_name, available: item.available, description: item.description, price: item.price, hint: item.hint, usage: item.usage }));
      for (const item of reportsFrom(value)) {
        const report = String(item.name ?? item.report ?? item.report_name ?? '');
        if (report) reports[report] = { catalog: name, ...item };
      }
    } catch (error) { catalogs[name] = { error: error instanceof Error ? error.message : 'catalog unavailable' }; }
  }
  const schemas: Record<string, unknown> = {};
  if (tools.some(tool => tool.name === 'get_report_schema')) {
    for (const report of Object.keys(reports)) {
      try { schemas[report] = schemaSummary(await client.callReadOnlyCatalog('get_report_schema', { report })); }
      catch (error) { schemas[report] = { error: error instanceof Error ? error.message : 'schema unavailable' }; }
    }
  }
  console.log(JSON.stringify({ tools: tools.map(tool => tool.name), catalogs, schemas }, null, 2));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Semrush discovery failed'); process.exitCode = 1; });
