type Json = Record<string, unknown>;
function findUsage(value: unknown): { api_units?: number; api_units_left?: number } {
  if (!value || typeof value !== 'object') return {};
  if (Array.isArray(value)) return value.reduce<{ api_units?: number; api_units_left?: number }>((found, item) => ({ ...found, ...findUsage(item) }), {});
  const object = value as Json;
  if (object.usage && typeof object.usage === 'object') return findUsage(object.usage);
  if (object.metadata && typeof object.metadata === 'object') return findUsage(object.metadata);
  if (typeof object.api_units === 'number' || typeof object.api_units_left === 'number') return { api_units: Number(object.api_units), api_units_left: Number(object.api_units_left) };
  return Object.values(object).reduce<{ api_units?: number; api_units_left?: number }>((found, item) => ({ ...found, ...findUsage(item) }), {});
}

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assertMeteredRequestAllowed, recordSemrushUsage } from './semrush-budget';

export class SemrushMcpError extends Error {}

export type SemrushMcpTool = { name: string; description?: string; inputSchema?: Json };

export class SemrushMcpClient {
  private id = 1;
  private initialized = false;
  private tools: SemrushMcpTool[] | null = null;
  private lastPayload: Json | null = null;
  private readonly endpoint = process.env.SEMRUSH_MCP_URL ?? 'https://mcp.semrush.com/v2/mcp';

  private headers() {
    const key = process.env.SEMRUSH_API_KEY?.trim();
    if (!key) throw new SemrushMcpError('SEMRUSH_API_KEY is not configured.');
    return { Authorization: `Apikey ${key}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  }

  private async post(message: Json, chargeable = false): Promise<Json> {
    const response = await fetch(this.endpoint, { method: 'POST', headers: this.headers(), body: JSON.stringify(message), signal: AbortSignal.timeout(Number(process.env.SEMRUSH_MCP_TIMEOUT_MS ?? 30000)) });
    if (!response.ok) throw new SemrushMcpError(`Semrush MCP HTTP ${response.status}.`);
    const contentType = response.headers.get('content-type') ?? '';
    const text = await response.text();
    if (!text) return {};
    let payload: Json | null = null;
    if (contentType.includes('text/event-stream')) {
      for (const line of text.split(/\r?\n/)) if (line.startsWith('data:')) { try { payload = JSON.parse(line.slice(5).trim()) as Json; } catch {} }
    } else { try { payload = JSON.parse(text) as Json; } catch { throw new SemrushMcpError('Semrush MCP returned invalid JSON.'); } }
    if (!payload) throw new SemrushMcpError('Semrush MCP returned no JSON response.');
    this.lastPayload = payload;
    if (payload.error) {
      const error = payload.error as Json;
      const code = String(error.code ?? 'unknown');
      const message = String(error.message ?? 'unknown error').replace(/(apikey|bearer|token|secret|password)\s*[:=]\s*\S+/ig, '$1=[redacted]');
      throw new SemrushMcpError(`Semrush MCP error ${code}: ${message}`);
    }
    return payload;
  }

  private async request(method: string, params: Json = {}, chargeable = false) {
    return this.post({ jsonrpc: '2.0', id: this.id++, method, params }, chargeable);
  }

  async initialize() {
    if (this.initialized) return;
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fortinet-reporting-dashboard', version: '1' } });
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
    this.initialized = true;
  }

  async listTools(): Promise<SemrushMcpTool[]> {
    await this.initialize();
    if (this.tools) return this.tools;
    const result: SemrushMcpTool[] = [];
    let cursor: string | undefined;
    do {
      const response = await this.request('tools/list', cursor ? { cursor } : {});
      const body = (response.result ?? {}) as Json;
      const tools = Array.isArray(body.tools) ? body.tools : [];
      for (const tool of tools) if (tool && typeof tool === 'object' && typeof (tool as Json).name === 'string') result.push(tool as SemrushMcpTool);
      cursor = typeof body.nextCursor === 'string' ? body.nextCursor : undefined;
    } while (cursor);
    if (!result.length) throw new SemrushMcpError('Semrush MCP tools/list returned no tools.');
    this.tools = result;
    return result;
  }

  async callReadOnlyCatalog(name: string, arguments_: Json = {}) {
    const tools = await this.listTools();
    if (!tools.some(tool => tool.name === name)) throw new SemrushMcpError(`Catalog tool ${name} was not discovered.`);
    const response = await this.request('tools/call', { name, arguments: arguments_ });
    const body = (response.result ?? {}) as Json;
    if (body.isError) throw new SemrushMcpError(`Semrush catalog tool ${name} returned an error.`);
    return body.structuredContent ?? body.content ?? body;
  }

  async executeReport(report: string, arguments_: Json, options: { saveDiagnostic?: boolean; expectedMaxUnits?: number; bounded?: boolean } = {}) {
    assertMeteredRequestAllowed({ report, expectedMaxUnits: options.expectedMaxUnits, bounded: options.bounded });
    const tools = await this.listTools();
    if (!tools.some(tool => tool.name === 'execute_report')) throw new SemrushMcpError('Semrush execute_report was not discovered.');
    let response: Json;
    try {
      response = await this.request('tools/call', { name: 'execute_report', arguments: { report, params: arguments_ } }, true);
    } catch (error) {
      const failedUsage = findUsage(this.lastPayload ?? {});
      await recordSemrushUsage({ capturedAt: new Date().toISOString(), report, requestedMaxUnits: options.expectedMaxUnits ?? 0, actualUnits: failedUsage.api_units ?? null, remainingBalance: failedUsage.api_units_left ?? null, status: 'error' });
      if (options.saveDiagnostic) await this.saveDiagnostic(report, arguments_, this.lastPayload ?? {}, { error: error instanceof Error ? error.message : 'unknown error' });
      throw error;
    }
    const body = (response.result ?? {}) as Json;
    if (options.saveDiagnostic) await this.saveDiagnostic(report, arguments_, response, body);
    const usage = findUsage(response);
    await recordSemrushUsage({ capturedAt: new Date().toISOString(), report, requestedMaxUnits: options.expectedMaxUnits!, actualUnits: usage.api_units ?? null, remainingBalance: usage.api_units_left ?? null, status: 'success' });
    if (body.isError) throw new SemrushMcpError('Semrush report returned an error.');
    return body.structuredContent ?? body.content ?? body;
  }


  private async saveDiagnostic(report: string, arguments_: Json, response: Json, body: Json) {
    const directory = path.join(process.cwd(), 'data', 'fortinet', 'semrush', 'diagnostics');
    await mkdir(directory, { recursive: true });
    const safeReport = report.replace(/[^a-z0-9_-]/gi, '_');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const redact = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(redact);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value as Json).map(([key, child]) =>
        /(key|token|secret|password|authorization)/i.test(key) ? [key, '[redacted]'] : [key, redact(child)]));
    };
    const result = body;
    const content = Array.isArray(result.content) ? result.content : [];
    const structured = result.structuredContent;
    await writeFile(path.join(directory, `${stamp}-${safeReport}.json`), JSON.stringify({
      capturedAt: new Date().toISOString(),
      report,
      request: redact(arguments_),
      responseKeys: Object.keys(response),
      resultKeys: Object.keys(result),
      structuredContentType: Array.isArray(structured) ? 'array' : typeof structured,
      content: content.map(item => item && typeof item === 'object'
        ? { type: (item as Json).type, textLength: typeof (item as Json).text === 'string' ? String((item as Json).text).length : undefined }
        : { type: typeof item }),
      payload: redact(result),
    }, null, 2), 'utf8');
  }
}
