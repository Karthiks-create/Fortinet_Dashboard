type Json = Record<string, unknown>;
export type SemrushMcpErrorDetails = {
  report?: string;
  parameters?: Json;
  httpStatus?: number;
  mcpCode?: string;
  providerMessage?: string;
  apiUnits?: number;
  apiUnitsLeft?: number;
  billingStatus?: 'reported' | 'unknown';
};
function findUsage(value: unknown): { api_units?: number; api_units_left?: number } {
  if (!value || typeof value !== 'object') return {};
  if (Array.isArray(value)) return value.reduce<{ api_units?: number; api_units_left?: number }>((found, item) => ({ ...found, ...findUsage(item) }), {});
  const object = value as Json;
  if (object.usage && typeof object.usage === 'object') return findUsage(object.usage);
  if (object.metadata && typeof object.metadata === 'object') return findUsage(object.metadata);
  if (typeof object.api_units === 'number' || typeof object.api_units_left === 'number') return { ...(Number.isInteger(object.api_units) ? { api_units: object.api_units as number } : {}), ...(Number.isInteger(object.api_units_left) ? { api_units_left: object.api_units_left as number } : {}) };
  return Object.values(object).reduce<{ api_units?: number; api_units_left?: number }>((found, item) => ({ ...found, ...findUsage(item) }), {});
}

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataPath } from './persistent-data';
import { assertSemrushRequestAllowed, semrushBalance, semrushBalanceIsSeparate, SemrushBudgetError, semrushFingerprint, semrushLedger, semrushLimits } from './semrush-budget';
import { serverless } from './shared-store';
import type { Outcome } from './unit-ledger';

export class SemrushMcpError extends Error {
  constructor(message: string, readonly details: SemrushMcpErrorDetails = {}) {
    super(message);
    this.name = 'SemrushMcpError';
  }
}

export type SemrushMcpTool = { name: string; description?: string; inputSchema?: Json };

export class SemrushMcpClient {
  private id = 1;
  private initialized = false;
  private tools: SemrushMcpTool[] | null = null;
  private lastPayload: Json | null = null;
  private lastUsage: { api_units?: number; api_units_left?: number } = {};
  private readonly endpoint = process.env.SEMRUSH_MCP_URL ?? 'https://mcp.semrush.com/v2/mcp';

  private headers() {
    const key = process.env.SEMRUSH_API_KEY?.trim();
    if (!key) throw new SemrushMcpError('SEMRUSH_API_KEY is not configured.');
    return { Authorization: `Apikey ${key}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  }

  private async post(message: Json): Promise<Json> {
    const response = await fetch(this.endpoint, { method: 'POST', headers: this.headers(), body: JSON.stringify(message), signal: AbortSignal.timeout(Number(process.env.SEMRUSH_MCP_TIMEOUT_MS ?? 30000)) });
    const contentType = response.headers.get('content-type') ?? '';
    const text = await response.text();
    if (!response.ok) {
      const provider = parseProviderError(text);
      throw new SemrushMcpError(`Semrush MCP HTTP ${response.status}${provider.message ? `: ${provider.message}` : '.'}`, { httpStatus: response.status, mcpCode: provider.code, providerMessage: provider.message, billingStatus: 'unknown' });
    }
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
      const providerMessage = redactText(String(error.message ?? 'unknown error'));
      throw new SemrushMcpError(`Semrush MCP error ${code}: ${providerMessage}`, { mcpCode: code, providerMessage, billingStatus: 'unknown' });
    }
    return payload;
  }

  private async request(method: string, params: Json = {}) {
    return this.post({ jsonrpc: '2.0', id: this.id++, method, params });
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

  /**
   * The only way to a paid Semrush request. The highest possible cost is reserved in the shared ledger
   * before it is sent, and corrected to the reported cost afterwards. It is never sent a second time.
   */
  async executeReport(report: string, arguments_: Json, options: { confirmedUnits: number; saveDiagnostic?: boolean; interactionId?: string }) {
    const maximum = assertSemrushRequestAllowed(report, arguments_);
    if (options.confirmedUnits !== maximum) throw new SemrushBudgetError('cost not confirmed', `This request uses up to ${maximum} Semrush units and needs a confirmation of that amount.`);
    const tools = await this.listTools(); // free, and shows that the connection works before anything is reserved
    if (!tools.some(tool => tool.name === 'execute_report')) throw new SemrushMcpError('Semrush execute_report was not discovered.');
    const providerReadAt = new Date().toISOString(); const providerRemaining = await semrushBalance();
    const entry = await semrushLedger.reserve({ fingerprint: semrushFingerprint(report, arguments_), endpoint: report, maximum, providerRemaining, providerReadAt, refresh: true, ...(options.interactionId ? { interactionId: options.interactionId } : {}) });
    const settle = (outcome: Outcome) => semrushLedger.settle(entry.id, outcome);
    let response: Json; this.lastPayload = null; this.lastUsage = {};
    try {
      response = await this.request('tools/call', { name: 'execute_report', arguments: { report, params: arguments_ } });
    } catch (error) {
      const usage = findUsage(this.lastPayload ?? {}); this.lastUsage = usage;
      const status = error instanceof SemrushMcpError ? error.details.httpStatus : undefined;
      await settle(usage.api_units !== undefined ? { kind: 'settled', units: usage.api_units, balance: usage.api_units_left } : status === 401 || status === 403 || status === 404 ? { kind: 'released', note: `refused (${status})` } : { kind: 'uncertain', note: status ? `status ${status}` : 'no usable answer' });
      const enriched = error instanceof SemrushMcpError
        ? new SemrushMcpError(error.message, { ...error.details, report, parameters: redactValue(arguments_), apiUnits: usage.api_units, apiUnitsLeft: usage.api_units_left, billingStatus: usage.api_units !== undefined ? 'reported' : error.details.billingStatus ?? 'unknown' })
        : error;
      if (options.saveDiagnostic) await this.saveDiagnostic(report, arguments_, this.lastPayload ?? {}, { error: enriched instanceof Error ? enriched.message : 'unknown error', details: enriched instanceof SemrushMcpError ? enriched.details : undefined });
      throw enriched;
    }
    const body = (response.result ?? {}) as Json;
    const usage = findUsage(response); this.lastUsage = usage;
    // Without a reported cost the full reservation stays booked.
    await settle(usage.api_units !== undefined ? { kind: 'settled', units: usage.api_units, balance: usage.api_units_left } : { kind: 'uncertain', note: 'cost not reported' });
    // The balance was read with another key: it has to be the balance these requests are charged to.
    if (semrushBalanceIsSeparate() && usage.api_units_left !== undefined && Math.abs(providerRemaining - (usage.api_units ?? maximum) - usage.api_units_left) > semrushLimits().perRequest) await semrushLedger.halt('the balance key and the request key do not belong to the same units');
    if (options.saveDiagnostic) await this.saveDiagnostic(report, arguments_, response, body);
    if (body.isError) {
      const provider = parseProviderError(body);
      const details: SemrushMcpErrorDetails = { report, parameters: redactValue(arguments_), mcpCode: provider.code, providerMessage: provider.message ?? 'Semrush report returned an error.', apiUnits: usage.api_units, apiUnitsLeft: usage.api_units_left, billingStatus: usage.api_units !== undefined ? 'reported' : 'unknown' };
      throw new SemrushMcpError(`Semrush report ${report} failed${provider.code ? ` (${provider.code})` : ''}: ${provider.message ?? 'provider returned an error.'}`, details);
    }
    return body.structuredContent ?? body.content ?? body;
  }

  getLastUsage() { return this.lastUsage; }


  /** Keeps the answer for later checks. A paid answer is never lost because this file cannot be written. */
  private async saveDiagnostic(report: string, arguments_: Json, response: Json, body: Json) {
    if (serverless()) return;
    await this.writeDiagnostic(report, arguments_, response, body).catch(() => console.error('[semrush] the diagnostic copy could not be written'));
  }
  private async writeDiagnostic(report: string, arguments_: Json, response: Json, body: Json) {
    const directory = dataPath('fortinet', 'semrush', 'diagnostics');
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

function redactText(value: string) {
  return value.replace(/(apikey|bearer|token|secret|password|authorization)\s*[:=]\s*\S+/ig, '$1=[redacted]');
}

function redactValue(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Json).map(([key, child]) => [
    key,
    /(key|token|secret|password|authorization)/i.test(key) ? '[redacted]' : typeof child === 'string' ? redactText(child) : child,
  ]));
}

function parseProviderError(value: unknown): { code?: string; message?: string } {
  const candidates: unknown[] = [];
  if (typeof value === 'string') candidates.push(value);
  if (value && typeof value === 'object') {
    const object = value as Json;
    candidates.push(object);
    if (typeof object.text === 'string') candidates.push(object.text);
    if (object.result && typeof object.result === 'object') candidates.push(object.result);
    if (Array.isArray(object.content)) candidates.push(...object.content);
  }
  for (const candidate of candidates) {
    let object: Json | null = null;
    if (typeof candidate === 'string') {
      try { object = JSON.parse(candidate) as Json; } catch { continue; }
    } else if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) object = candidate as Json;
    if (!object) continue;
    if (typeof object.text === 'string') {
      const nested = parseProviderError(object.text);
      if (nested.code || nested.message) return nested;
    }
    const code = object.code ?? object.error_code;
    const message = object.message ?? object.error_message;
    if (code !== undefined || message !== undefined) return { code: code === undefined ? undefined : String(code), message: message === undefined ? undefined : redactText(String(message)) };
    if (object.error) {
      const nested = parseProviderError(object.error);
      if (nested.code || nested.message) return nested;
    }
  }
  return {};
}
