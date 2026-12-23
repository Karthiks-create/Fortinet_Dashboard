import { assertCumulativeBudgetAllowed, assertMeteredRequestAllowed, readSemrushLedger, reserveSemrushBudget, type BudgetLedger } from './semrush-budget';
import { SemrushMcpClient, SemrushMcpError, type SemrushMcpErrorDetails } from './semrush-mcp';
import { readCurrentSnapshot, writeSnapshot, type SemrushSnapshot } from './semrush-snapshots';

export type LiveSemrushReport = 'domain_rank' | 'resource_organic';
export type LiveSemrushMode = 'current' | 'historical';

export type LiveSemrushRequest = {
  report: LiveSemrushReport;
  mode: LiveSemrushMode;
  target?: string;
  database?: string;
  reportingPeriod?: string;
  limit?: number;
  confirm?: boolean;
};

export type LiveSemrushPlan = {
  requests: Array<{ report: LiveSemrushReport; mode: LiveSemrushMode; target: string; database: string; reportingPeriod?: string; limit: number; parameters: Record<string, unknown>; estimatedMaxUnits: number }>;
  estimatedMaxUnits: number;
  desktopScope: 'not-supported-by-selected-mcp-reports';
  note: string;
};

export type LiveSemrushReportResult = {
  report: LiveSemrushReport;
  request: Record<string, unknown>;
  rows: Record<string, unknown>[];
  retrievedAt: string;
  estimatedMaxUnits: number;
  providerUsage?: { api_units?: number; api_units_left?: number };
  coverage: 'limited';
};

export type LiveSemrushBundle = {
  results: LiveSemrushReportResult[];
  estimatedMaxUnits: number;
  retrievedAt: string;
  cached: boolean;
  providerUsage?: { api_units?: number; api_units_left?: number };
  snapshot?: SemrushSnapshot;
};

export type LiveSemrushErrorDetails = SemrushMcpErrorDetails & { billingStatus: 'reported' | 'unknown' };

export class SemrushLiveError extends Error {
  constructor(message: string, readonly kind: 'disabled' | 'authorization' | 'budget' | 'permission' | 'provider' | 'validation', readonly details: LiveSemrushErrorDetails = { billingStatus: 'unknown' }) {
    super(message);
    this.name = 'SemrushLiveError';
  }
}

const REPORT_COST_PER_LINE: Record<LiveSemrushReport, number> = { domain_rank: 10, resource_organic: 10 };
const cache = new Map<string, { expiresAt: number; bundle: LiveSemrushBundle }>();
const inflight = new Map<string, Promise<LiveSemrushBundle>>();
const cacheTtlMs = 15 * 60 * 1000;

type ExecuteReport = (report: string, params: Record<string, unknown>, options: { saveDiagnostic: boolean; expectedMaxUnits: number; bounded: boolean }) => Promise<unknown>;

export function normalizeLiveRequest(input: LiveSemrushRequest): Required<Pick<LiveSemrushRequest, 'report' | 'mode' | 'target' | 'database'>> & Pick<LiveSemrushRequest, 'reportingPeriod' | 'confirm'> & { limit: number } {
  const target = (input.target ?? process.env.SEMRUSH_DOMAIN ?? 'fortinet.com').trim();
  const database = (input.database ?? process.env.SEMRUSH_DATABASE ?? 'us').trim().toLowerCase();
  if (input.report !== 'domain_rank' && input.report !== 'resource_organic') throw new SemrushLiveError('This live service supports only domain_rank and resource_organic.', 'validation');
  const requestedLimit = input.limit ?? 5;
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) throw new SemrushLiveError('Semrush result limit must be a positive number.', 'validation');
  const limit = input.report === 'domain_rank' ? 1 : Math.min(5, Math.trunc(requestedLimit));
  if (!target || !database) throw new SemrushLiveError('Semrush target and database are required.', 'validation');
  if (input.mode !== 'current' && input.mode !== 'historical') throw new SemrushLiveError('Semrush live mode must be current or historical.', 'validation');
  if (input.mode === 'current' && input.reportingPeriod) throw new SemrushLiveError('Current Semrush requests must not include a reporting period.', 'validation');
  if (input.mode === 'historical' && !/^\d{4}-\d{2}$/.test(input.reportingPeriod ?? '')) throw new SemrushLiveError('Historical Semrush requests require reportingPeriod in YYYY-MM format.', 'validation');
  return { report: input.report, mode: input.mode, target, database, reportingPeriod: input.reportingPeriod, limit, confirm: input.confirm };
}

function parametersFor(request: ReturnType<typeof normalizeLiveRequest>): Record<string, unknown> {
  const parameters: Record<string, unknown> = { target: request.target, database: request.database };
  if (request.mode === 'historical') parameters.display_date = `${request.reportingPeriod}-01`;
  if (request.report === 'resource_organic') {
    parameters.display_limit = request.limit;
    parameters.display_sort = 'position_asc';
    parameters.export_columns = ['keyword', 'position', 'previous_position', 'position_difference', 'volume', 'cpc', 'url', 'traffic_share', 'traffic_cost_share', 'competitive_density', 'results', 'trend'];
  } else {
    // `date` is not a valid domain_rank export column. The report's current
    // response is already the latest available period when display_date is
    // omitted; historical requests use display_date separately.
    parameters.export_columns = ['domain', 'rank', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost', 'positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100'];
  }
  return parameters;
}

function requestKey(requests: ReturnType<typeof normalizeLiveRequest>[], persist: boolean) {
  return JSON.stringify({ requests: requests.map(request => ({ ...request, confirm: undefined })), persist });
}

export function estimateLiveSemrushRequest(input: LiveSemrushRequest) {
  const request = normalizeLiveRequest(input);
  return { ...request, parameters: parametersFor(request), estimatedMaxUnits: REPORT_COST_PER_LINE[request.report] * request.limit };
}

export function planLiveSemrushTest(): LiveSemrushPlan {
  const requests = [
    estimateLiveSemrushRequest({ report: 'domain_rank', mode: 'current', limit: 1 }),
    estimateLiveSemrushRequest({ report: 'resource_organic', mode: 'current', limit: 5 }),
  ];
  return {
    requests,
    estimatedMaxUnits: requests.reduce((total, request) => total + request.estimatedMaxUnits, 0),
    desktopScope: 'not-supported-by-selected-mcp-reports',
    note: 'Current MCP schemas do not expose a device parameter. No display_date is sent for this current-data test.',
  };
}

function extractRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    const rows = value.filter(row => row && typeof row === 'object').map(row => canonicalizeRow(row as Record<string, unknown>));
    return rows.length ? rows : value.flatMap(extractRows);
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return [];
    try { return extractRows(JSON.parse(text)); } catch { return parseDelimited(text); }
  }
  if (!value || typeof value !== 'object') return [];
  const object = value as Record<string, unknown>;
  for (const key of ['structuredContent', 'rows', 'data', 'results', 'items', 'body', 'result']) {
    const rows = extractRows(object[key]);
    if (rows.length) return rows;
  }
  if (Array.isArray(object.content)) {
    for (const item of object.content) {
      if (item && typeof item === 'object' && (item as Record<string, unknown>).type === 'text') {
        const rows = extractRows((item as Record<string, unknown>).text);
        if (rows.length) return rows;
      }
    }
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
  return lines.slice(1).map(line => Object.fromEntries(headers.map((header, index) => [header, split(line)[index] ?? ''])));
}

function cleanKey(key: string) { return key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }
function canonicalizeRow(row: Record<string, unknown>) { return Object.fromEntries(Object.entries(row).map(([key, value]) => [cleanKey(key), value])); }

function classifyProviderError(error: unknown): SemrushLiveError {
  if (error instanceof SemrushMcpError) {
    const details: LiveSemrushErrorDetails = { ...error.details, billingStatus: error.details.billingStatus ?? 'unknown' };
    const message = details.providerMessage ?? error.message;
    const kind = details.httpStatus === 403 || /forbidden|permission|unauthor/i.test(message) ? 'permission' : /unit|quota|balance|limit|429/i.test(message) ? 'provider' : 'provider';
    return new SemrushLiveError(`Semrush ${details.report ?? 'live'} request failed: ${message}`, kind, details);
  }
  const message = error instanceof Error ? error.message : 'Semrush live retrieval failed.';
  if (/403|forbidden|permission|unauthor/i.test(message)) return new SemrushLiveError('Semrush denied the live report request.', 'permission');
  if (/unit|quota|balance|limit|429/i.test(message)) return new SemrushLiveError('Semrush rejected the live report because of account units or provider limits.', 'provider');
  return new SemrushLiveError('Semrush live report retrieval failed.', 'provider');
}

function assertExecutionAuthorized(requests: ReturnType<typeof normalizeLiveRequest>[], env: Partial<NodeJS.ProcessEnv>, ledger: BudgetLedger) {
  if (env.SEMRUSH_LIVE_RETRIEVAL_ENABLED !== 'true') throw new SemrushLiveError('Live Semrush retrieval is disabled.', 'disabled');
  if (env.SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED !== 'true') throw new SemrushLiveError('Live Semrush retrieval is not explicitly authorized.', 'authorization');
  if (requests.some(request => request.confirm !== true)) throw new SemrushLiveError('Each live Semrush request requires explicit confirmation.', 'authorization');
  for (const request of requests) {
    const estimatedMaxUnits = REPORT_COST_PER_LINE[request.report] * request.limit;
    try {
      assertMeteredRequestAllowed({ report: request.report, expectedMaxUnits: estimatedMaxUnits, bounded: true }, env);
    } catch (error) {
      throw new SemrushLiveError(error instanceof Error ? error.message : 'Semrush metered request authorization failed.', 'budget');
    }
  }
  const total = requests.reduce((sum, request) => sum + REPORT_COST_PER_LINE[request.report] * request.limit, 0);
  try {
    assertCumulativeBudgetAllowed({ report: 'live-bundle', expectedMaxUnits: total }, ledger);
  } catch (error) {
    throw new SemrushLiveError(error instanceof Error ? error.message : 'Semrush cumulative budget validation failed.', 'budget');
  }
}

async function persistBundle(requests: ReturnType<typeof normalizeLiveRequest>[], results: LiveSemrushReportResult[], retrievedAt: string): Promise<SemrushSnapshot> {
  const first = requests[0];
  const samePeriod = requests.every(request => request.mode === first.mode && request.reportingPeriod === first.reportingPeriod);
  if (!samePeriod) throw new SemrushLiveError('A persisted live bundle must use one reporting mode and period.', 'validation');
  const existing = first.mode === 'current' ? await readCurrentSnapshot() : null;
  const aggregateResult = results.find(result => result.report === 'domain_rank');
  const keywordResult = results.find(result => result.report === 'resource_organic');
  const aggregate = aggregateResult?.rows[0] ? { ...aggregateResult.rows[0], _retrieved_at: aggregateResult.retrievedAt } : undefined;
  const keywordRows = keywordResult?.rows.map(row => ({ ...row, _retrieved_at: keywordResult.retrievedAt })) ?? [];
  const aggregateRow = aggregate ?? existing?.data[0];
  const data = first.mode === 'current'
    ? [aggregateRow, ...(keywordRows.length ? keywordRows : (existing?.data.slice(1) ?? []))].filter((row): row is Record<string, unknown> => Boolean(row)).map((row, index) => ({ ...row, _semrush_report: index === 0 && aggregateRow ? 'domain_rank' : 'resource_organic' }))
    : results.flatMap(result => result.rows.map(row => ({ ...row, _semrush_report: result.report })));
  const reportTypes = [...(existing?.reportType.split('+') ?? []), ...requests.map(request => request.report)];
  const reportType = [...new Set(reportTypes)].filter(Boolean).join('+');
  const actualUnits = (existing?.apiUnits ?? 0) + results.reduce((sum, result) => sum + (result.providerUsage?.api_units ?? 0), 0);
  const snapshot: SemrushSnapshot = {
    client: 'fortinet', domain: first.target, database: first.database,
    snapshotType: first.mode, reportingPeriod: first.mode === 'historical' ? first.reportingPeriod! : null,
    period: first.mode === 'historical' ? first.reportingPeriod! : null, sourcePeriod: first.mode === 'historical' ? first.reportingPeriod! : null,
    retrievedAt, reportType, sourceReport: reportType, coverage: 'limited', rowCount: data.length, apiUnits: actualUnits || null,
    notes: [...(existing?.notes ?? []), `Explicit live retrieval; ${data.length} returned rows across ${requests.length} report(s).`, 'Current keyword results are a limited sample and are not a complete organic keyword export.'], data,
  };
  await writeSnapshot(snapshot);
  return snapshot;
}

export async function retrieveLiveSemrushBundle(input: LiveSemrushRequest[], options: { env?: Partial<NodeJS.ProcessEnv>; ledger?: BudgetLedger; executeReport?: ExecuteReport; persist?: boolean; now?: () => Date } = {}): Promise<LiveSemrushBundle> {
  if (!input.length) throw new SemrushLiveError('At least one Semrush report is required.', 'validation');
  const requests = input.map(normalizeLiveRequest);
  const persist = options.persist === true;
  const key = requestKey(requests, persist);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return { ...cached.bundle, cached: true };
  const existing = inflight.get(key);
  if (existing) return { ...(await existing), cached: true };
  const task = (async () => {
    const env = options.env ?? process.env;
    const ledger = options.ledger ?? await readSemrushLedger();
    assertExecutionAuthorized(requests, env, ledger);
    if (!options.executeReport && !env.SEMRUSH_API_KEY?.trim()) throw new SemrushLiveError('SEMRUSH_API_KEY is not configured for live retrieval.', 'authorization');
    const expectedTotal = requests.reduce((sum, request) => sum + REPORT_COST_PER_LINE[request.report] * request.limit, 0);
    let release: (() => void) | undefined;
    try {
      try {
        release = reserveSemrushBudget({ report: 'live-bundle', expectedMaxUnits: expectedTotal }, ledger);
      } catch (error) {
        throw new SemrushLiveError(error instanceof Error ? error.message : 'Semrush cumulative budget reservation failed.', 'budget');
      }
      const defaultClient = options.executeReport ? null : new SemrushMcpClient();
      const executor = options.executeReport ?? defaultClient!.executeReport.bind(defaultClient);
      const retrievedAt = (options.now ?? (() => new Date()))().toISOString();
      const results: LiveSemrushReportResult[] = [];
      try {
      for (const request of requests) {
        const estimatedMaxUnits = REPORT_COST_PER_LINE[request.report] * request.limit;
        const parameters = parametersFor(request);
        const response = await executor(request.report, parameters, { saveDiagnostic: true, expectedMaxUnits: estimatedMaxUnits, bounded: true });
        const rows = extractRows(response);
        if (!rows.length) throw new SemrushLiveError(`Semrush returned no parseable rows for ${request.report}.`, 'provider');
        const providerUsage = defaultClient?.getLastUsage();
        results.push({ report: request.report, request: parameters, rows: rows.slice(0, request.limit), retrievedAt, estimatedMaxUnits, providerUsage, coverage: 'limited' });
      }
      } catch (error) {
        if (error instanceof SemrushLiveError) throw error;
        throw classifyProviderError(error);
      }
      const snapshot = persist ? await persistBundle(requests, results, retrievedAt) : undefined;
      const providerUnits = results.reduce((sum, result) => sum + (result.providerUsage?.api_units ?? 0), 0);
      const lastRemaining = results.at(-1)?.providerUsage?.api_units_left;
      const bundle = { results, estimatedMaxUnits: results.reduce((sum, result) => sum + result.estimatedMaxUnits, 0), providerUsage: providerUnits || lastRemaining !== undefined ? { api_units: providerUnits || undefined, api_units_left: lastRemaining } : undefined, retrievedAt, cached: false, snapshot };
      for (const [known, entry] of cache) if (entry.expiresAt <= Date.now()) cache.delete(known);
      cache.set(key, { expiresAt: Date.now() + cacheTtlMs, bundle });
      return bundle;
    } finally {
      release?.();
    }
  })();
  inflight.set(key, task);
  try { return await task; } finally { inflight.delete(key); }
}
