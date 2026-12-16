import dotenv from 'dotenv';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SemrushMcpClient, SemrushMcpError, type SemrushMcpTool } from '../lib/semrush-mcp';

dotenv.config({ path: '.env.local' });

type Json = Record<string, unknown>;

const apiBase = 'https://api.semrush.com/apis/v4';
const domain = (process.env.SEMRUSH_DOMAIN ?? 'fortinet.com').toLowerCase();
const today = new Date().toISOString().slice(0, 10);
const dateFrom = new Date(Date.now() - 3 * 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

type DirectResult = {
  label: string;
  path: string;
  query?: Record<string, string>;
  httpStatus: number | null;
  ok: boolean;
  body: unknown;
  error?: string;
};

function redacted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redacted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Json).map(([key, child]) =>
    /(key|token|secret|password|authorization)/i.test(key) ? [key, '[redacted]'] : [key, redacted(child)]));
}

function errorText(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const object = value as Json;
  const error = object.error && typeof object.error === 'object' ? object.error as Json : undefined;
  const message = error?.message ?? object.message;
  return message ? String(message).replace(/(apikey|bearer|token|secret|password|authorization)\s*[:=]\s*\S+/ig, '$1=[redacted]') : undefined;
}

async function directGet(label: string, endpoint: string, query?: Record<string, string>): Promise<DirectResult> {
  const key = process.env.SEMRUSH_API_KEY?.trim();
  if (!key) return { label, path: endpoint, query, httpStatus: null, ok: false, body: null, error: 'SEMRUSH_API_KEY is not configured.' };
  const url = new URL(`${apiBase}${endpoint}`);
  for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
  try {
    const response = await fetch(url, { headers: { Authorization: `Apikey ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    const text = await response.text();
    let body: unknown = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* retain only a short diagnostic for non-JSON responses */ }
    return { label, path: endpoint, query, httpStatus: response.status, ok: response.ok, body: redacted(body), error: errorText(body) ?? (!response.ok ? `HTTP ${response.status}` : undefined) };
  } catch (error) {
    return { label, path: endpoint, query, httpStatus: null, ok: false, body: null, error: error instanceof Error ? error.message : 'Request failed.' };
  }
}

function bodyData(result: DirectResult): Json | null {
  return result.body && typeof result.body === 'object' ? result.body as Json : null;
}

function arrayAt(result: DirectResult, ...keys: string[]): Json[] {
  let current: unknown = bodyData(result);
  for (const key of keys) current = current && typeof current === 'object' ? (current as Json)[key] : undefined;
  return Array.isArray(current) ? current.filter(item => item && typeof item === 'object') as Json[] : [];
}

function campaignId(campaign: Json): string | undefined {
  const value = campaign.campaign_id ?? campaign.id;
  return value === undefined || value === null ? undefined : String(value);
}

function campaignLooksFortinet(campaign: Json): boolean {
  return Object.values(campaign).some(value => typeof value === 'string' && value.toLowerCase().includes(domain));
}

function summarizeTool(tool: SemrushMcpTool) {
  const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema as Json : {};
  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties as Json : {};
  return { name: tool.name, description: tool.description, required: Array.isArray(schema.required) ? schema.required : [], parameterNames: Object.keys(properties) };
}

function summarizeSchema(value: unknown) {
  const object = value && typeof value === 'object' ? value as Json : {};
  const schema = object.structuredContent && typeof object.structuredContent === 'object' ? object.structuredContent as Json : object;
  const parameters = schema.parameters && typeof schema.parameters === 'object' ? schema.parameters as Json : {};
  const price = schema.price && typeof schema.price === 'object' ? schema.price as Json : undefined;
  return {
    report: schema.report,
    description: schema.description,
    requiredParameters: Object.entries(parameters).filter(([, item]) => item && typeof item === 'object' && (item as Json).required === true).map(([name]) => name),
    parameterNames: Object.keys(parameters),
    price: price ? { api_unit: price.api_unit, api_unit_type: price.api_unit_type, per_api_unit: price.per_api_unit } : undefined,
  };
}

function summarizeCatalog(value: unknown): unknown {
  const entries: Array<Record<string, unknown>> = [];
  const visit = (current: unknown, location: string, depth: number) => {
    if (depth > 5 || !current || typeof current !== 'object') return;
    if (Array.isArray(current)) { current.forEach((item, index) => visit(item, `${location}[${index}]`, depth + 1)); return; }
    const object = current as Json;
    const selected = ['name', 'report', 'report_name', 'operation', 'action', 'method', 'endpoint', 'price', 'api_unit'].filter(key => object[key] !== undefined);
    if (selected.length) entries.push({ path: location, ...Object.fromEntries(selected.map(key => [key, object[key]])) });
    for (const [key, child] of Object.entries(object)) visit(child, location ? `${location}.${key}` : key, depth + 1);
  };
  visit(value, '', 0);
  if (Array.isArray(value)) {
    return { type: 'array', count: value.length, itemKeys: value.slice(0, 10).filter(item => item && typeof item === 'object').map(item => Object.keys(item as Json)), entries: entries.slice(0, 200) };
  }
  if (!value || typeof value !== 'object') return { type: typeof value };
  const object = value as Json;
  const arrays = Object.entries(object).filter(([, child]) => Array.isArray(child)).map(([key, child]) => ({ key, count: (child as unknown[]).length }));
  return { type: 'object', keys: Object.keys(object), arrays, entries: entries.slice(0, 200) };
}

function directSummary(result: DirectResult) {
  const body = bodyData(result);
  const meta = body?.meta && typeof body.meta === 'object' ? body.meta as Json : undefined;
  const data = body?.data && typeof body.data === 'object' ? body.data as Json : undefined;
  return {
    label: result.label,
    path: result.path,
    query: result.query,
    httpStatus: result.httpStatus,
    ok: result.ok,
    error: result.error,
    meta: meta ? { success: meta.success, status_code: meta.status_code, total_count: meta.total_count, request_id: meta.request_id ? '[present]' : undefined } : undefined,
    dataKeys: data ? Object.keys(data) : [],
    recordCounts: data ? Object.fromEntries(Object.entries(data).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, (value as unknown[]).length])) : {},
  };
}

async function main() {
  const output: Json = {
    capturedAt: new Date().toISOString(),
    domain,
    apiBase,
    nonMeteredEndpoints: true,
    semrushApiKeyConfigured: Boolean(process.env.SEMRUSH_API_KEY?.trim()),
    mcp: {},
    direct: [],
    note: 'Discovery only. No execute_report or billable report endpoint was called.',
  };

  const client = new SemrushMcpClient();
  try {
    const tools = await client.listTools();
    const toolSummaries = tools.map(summarizeTool);
    const schemaTools = new Set(tools.map(tool => tool.name));
    const reports = ['domain_rank', 'resource_rank_history', 'resource_organic', 'domain_organic_organic', 'domain_organic_subdomains', 'resource_organic_unique'];
    const schemas: Record<string, unknown> = {};
    const schemaErrors: Record<string, string> = {};
    if (schemaTools.has('get_report_schema')) {
      for (const report of reports) {
        try { schemas[report] = summarizeSchema(await client.callReadOnlyCatalog('get_report_schema', { report })); }
        catch (error) { schemaErrors[report] = error instanceof Error ? error.message : 'Schema discovery failed.'; }
      }
    }
    const catalogs: Record<string, unknown> = {};
    for (const catalog of ['projects', 'position_tracking']) {
      if (!schemaTools.has(catalog)) continue;
      try { catalogs[catalog] = summarizeCatalog(await client.callReadOnlyCatalog(catalog)); }
      catch (error) { catalogs[catalog] = { error: error instanceof Error ? error.message : 'Catalog discovery failed.' }; }
    }
    output.mcp = { tools: toolSummaries, catalogs, schemas, schemaErrors };
  } catch (error) {
    output.mcp = { error: error instanceof SemrushMcpError || error instanceof Error ? error.message : 'MCP discovery failed.' };
  }

  const directResults: DirectResult[] = [];
  const projects = await directGet('projects', '/projects/v1/projects', { scope: 'ALL', limit: '1000', offset: '0' });
  directResults.push(projects);
  const campaigns = await directGet('positionTrackingCampaigns', '/position-tracking/v1/seo/campaigns');
  directResults.push(campaigns);

  const campaignRows = arrayAt(campaigns, 'data', 'campaigns');
  const fortinetCampaigns = campaignRows.filter(campaignLooksFortinet);
  const campaignDetails: Record<string, unknown>[] = [];
  for (const campaign of fortinetCampaigns) {
    const id = campaignId(campaign);
    if (!id) continue;
    const encoded = encodeURIComponent(id);
    const detail = await directGet(`campaign:${id}`, `/position-tracking/v1/seo/campaigns/${encoded}`);
    const trackingPoints = await directGet(`trackingPoints:${id}`, `/position-tracking/v1/seo/campaigns/${encoded}/tracking-points`, { date_from: dateFrom, date_to: today });
    const keywords = await directGet(`keywords:${id}`, `/position-tracking/v1/seo/campaigns/${encoded}/keywords`);
    const tags = await directGet(`tags:${id}`, `/position-tracking/v1/seo/campaigns/${encoded}/keywords/tags`);
    const competitors = await directGet(`competitors:${id}`, `/position-tracking/v1/seo/campaigns/${encoded}/competitors`);
    directResults.push(detail, trackingPoints, keywords, tags, competitors);
    const detailData = bodyData(detail)?.data;
    const campaignConfig = detailData && typeof detailData === 'object' && (detailData as Json).campaign && typeof (detailData as Json).campaign === 'object' ? (detailData as Json).campaign as Json : campaign;
    const tracking = arrayAt(trackingPoints, 'data', 'tracking_points');
    const keywordRows = arrayAt(keywords, 'data', 'keywords');
    const tagRows = arrayAt(tags, 'data', 'tags');
    campaignDetails.push({
      campaignId: id,
      title: campaignConfig.title,
      trackingUrl: campaignConfig.tracking_url,
      engine: campaignConfig.engine,
      device: campaignConfig.device,
      language: campaignConfig.language,
      location: campaignConfig.location,
      keywordsCount: campaignConfig.keywords_count,
      createdAt: campaignConfig.created_at,
      updatedAt: campaignConfig.updated_at,
      trackingPoints: { dateFrom, dateTo: today, count: tracking.length, dates: tracking.map(point => point.date).filter(Boolean) },
      keywordSet: { count: keywordRows.length, limited: false, tagsAvailable: tagRows.length, tags: tagRows.map(tag => tag.tag).filter(Boolean) },
      competitorCount: arrayAt(competitors, 'data', 'competitors').length,
    });
  }
  output.direct = directResults.map(directSummary);
  output.directAccount = {
    projects: {
      count: arrayAt(projects, 'data').length,
      projects: arrayAt(projects, 'data').map(project => ({
        projectId: project.project_id,
        projectName: project.project_name,
        domain: project.domain,
        tools: Array.isArray(project.tools) ? project.tools.map(tool => tool && typeof tool === 'object' ? (tool as Json).name : undefined).filter(Boolean) : [],
        readPermission: (project.permissions as Json | undefined)?.read,
      })),
    },
    campaigns: { count: campaignRows.length, fortinetMatches: fortinetCampaigns.length, details: campaignDetails },
  };

  const directory = path.join(process.cwd(), 'data', 'fortinet', 'semrush', 'diagnostics');
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const diagnosticPath = path.join(directory, `${stamp}-account-discovery.json`);
  await writeFile(diagnosticPath, JSON.stringify(redacted(output), null, 2), 'utf8');

  console.log(JSON.stringify({
    capturedAt: output.capturedAt,
    semrushApiKeyConfigured: output.semrushApiKeyConfigured,
    mcp: { toolCount: Array.isArray((output.mcp as Json).tools) ? ((output.mcp as Json).tools as unknown[]).length : 0, toolNames: Array.isArray((output.mcp as Json).tools) ? ((output.mcp as Json).tools as Json[]).map(tool => tool.name) : [], catalogs: (output.mcp as Json).catalogs, schemaReports: Object.keys(((output.mcp as Json).schemas as Json | undefined) ?? {}), error: (output.mcp as Json).error },
    direct: (output.direct as DirectResult[]).map(directSummary),
    account: output.directAccount,
    diagnosticPath,
    apiUnitsConsumed: 0,
  }, null, 2));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Semrush account discovery failed.'); process.exitCode = 1; });
