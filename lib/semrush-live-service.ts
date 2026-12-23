import { assertSemrushRequestAllowed, SemrushBudgetError, semrushLedger, semrushLimits, semrushMaximum, semrushPaidRequestsEnabled, SEMRUSH_REPORTS, unitsUsed, unitsUsedOn, type SemrushReport } from './semrush-budget';
import { SemrushMcpClient, SemrushMcpError, type SemrushMcpErrorDetails } from './semrush-mcp';
import { availableSnapshotPeriods, readCurrentSnapshot, readSnapshot, writeSnapshot, type SemrushSnapshot } from './semrush-snapshots';
import { sharedStoreEnabled } from './shared-store';

/**
 * Confirmed live retrieval from Semrush, one report at a time: the latest data, or one past month.
 * The answer is stored as a dated snapshot and reused; opening a report never requests anything.
 */
const TARGET = () => (process.env.SEMRUSH_DOMAIN ?? 'fortinet.com').trim();
const DATABASE = () => (process.env.SEMRUSH_DATABASE ?? 'us').trim().toLowerCase();
const DAY = 24 * 60 * 60_000;
const ROWS = 5;

export const SEMRUSH_REPORT_TITLES: Record<SemrushReport, string> = { domain_rank: 'Domain overview and ranking distribution', resource_organic: 'Organic keywords (5 rows)', resource_organic_unique: 'Top organic pages (5 rows)', domain_organic_subdomains: 'Subdomains (5 rows)', domain_organic_organic: 'Organic competitors (5 rows)' };
const COLUMNS: Record<SemrushReport, { sort?: string; columns: string[] }> = {
  domain_rank: { columns: ['domain', 'rank', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost', 'positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100'] },
  resource_organic: { sort: 'position_asc', columns: ['keyword', 'position', 'previous_position', 'position_difference', 'volume', 'cpc', 'url', 'traffic_share', 'traffic_cost_share', 'competitive_density', 'results', 'trend'] },
  resource_organic_unique: { sort: 'traffic_desc', columns: ['url', 'keywords_count', 'traffic', 'traffic_share'] },
  domain_organic_subdomains: { sort: 'traffic_desc', columns: ['url', 'keywords_count', 'traffic', 'traffic_share'] },
  domain_organic_organic: { sort: 'common_keywords_desc', columns: ['domain', 'competition_level', 'common_keywords', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost', 'paid_keywords'] },
};

export type SemrushLiveErrorKind = 'disabled' | 'budget' | 'confirmation' | 'permission' | 'provider' | 'validation';
export class SemrushLiveError extends Error {
  constructor(message: string, readonly kind: SemrushLiveErrorKind, readonly details: SemrushMcpErrorDetails = {}) { super(message); this.name = 'SemrushLiveError'; }
}

const month = (at: Date, back: number) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
/** The last twelve complete months. */
export const semrushPeriods = (now = new Date()) => Array.from({ length: 12 }, (_, index) => month(now, index + 1));

/** `period`: a month (YYYY-MM), or null for the latest data. Semrush dates its monthly figures on the 15th. */
export function semrushParams(report: SemrushReport, period: string | null): Record<string, unknown> {
  const plan = COLUMNS[report];
  return { target: TARGET(), database: DATABASE(), ...(period ? { display_date: `${period}-15` } : {}), ...(report === 'domain_rank' ? {} : { display_limit: ROWS, display_sort: plan.sort }), export_columns: plan.columns };
}
function check(report: string, period: string | null): asserts report is SemrushReport {
  if (!SEMRUSH_REPORTS.includes(report as SemrushReport)) throw new SemrushLiveError('This Semrush report is not supported.', 'validation');
  if (period !== null && !semrushPeriods().includes(period)) throw new SemrushLiveError('Choose the latest data or one of the last twelve complete months.', 'validation');
}
export const semrushCost = (report: SemrushReport, period: string | null) => semrushMaximum(report, semrushParams(report, period));

/** Whether a snapshot already contains a report, and since when. */
function storedAt(snapshot: SemrushSnapshot | null, report: SemrushReport): string | null {
  if (!snapshot) return null;
  if (report === 'domain_rank') return snapshot.data[0]?.organic_keywords === undefined ? null : String(snapshot.data[0]._retrieved_at ?? snapshot.retrievedAt);
  if (report === 'resource_organic') { const row = snapshot.data.slice(1).find(item => typeof item.keyword === 'string'); return row ? String(row._retrieved_at ?? snapshot.retrievedAt) : null; }
  return snapshot.datasets?.find(item => item.report === report && item.rows.length)?.retrievedAt ?? null;
}

export type SemrushRefreshStatus = {
  enabled: boolean; /** Why nothing can be requested, in words for the person. */ reason: string | null;
  monthlyLimit: number; dailyLimit: number; perRequest: number; used: number | null; usedToday: number | null; lastRetrievedAt: string | null;
  options: { report: SemrushReport; title: string; latest: { maximumUnits: number; retrievedAt: string | null }; past: { maximumUnits: number; stored: string[] } }[]; periods: string[];
};
export async function semrushRefreshStatus(): Promise<SemrushRefreshStatus> {
  const limits = semrushLimits(); const [current, months, ledger] = await Promise.all([readCurrentSnapshot(), availableSnapshotPeriods(), sharedStoreEnabled() ? semrushLedger.read().catch((error: unknown) => error as Error) : null]);
  const snapshots = await Promise.all(months.map(readSnapshot)); const readable = ledger && !(ledger instanceof Error) ? ledger : null;
  const reason = !semrushPaidRequestsEnabled() ? 'Paid Semrush requests are switched off.' : !limits.monthly || !limits.daily ? 'No Semrush unit budget is authorized.' : !readable ? 'The unit budget cannot be read, so nothing can be requested.' : readable.halted ? 'Paid Semrush requests are stopped until an administrator has checked an unexpected cost.' : null;
  return {
    enabled: reason === null, reason, monthlyLimit: limits.monthly, dailyLimit: limits.daily, perRequest: limits.perRequest, used: readable ? unitsUsed(readable) : null, usedToday: readable ? unitsUsedOn(readable) : null, lastRetrievedAt: current?.retrievedAt ?? null, periods: semrushPeriods(),
    options: SEMRUSH_REPORTS.map(report => ({ report, title: SEMRUSH_REPORT_TITLES[report], latest: { maximumUnits: semrushCost(report, null), retrievedAt: storedAt(current, report) }, past: { maximumUnits: semrushCost(report, semrushPeriods()[0]), stored: snapshots.filter(item => storedAt(item, report)).map(item => item!.reportingPeriod!) } })),
  };
}

function extractRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    // Parts of an MCP answer are not rows: the table is inside their text.
    if (value.length && value.every(item => item && typeof item === 'object' && typeof (item as Record<string, unknown>).type === 'string' && 'text' in item)) return value.map(item => extractRows((item as Record<string, unknown>).text)).find(rows => rows.length) ?? [];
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

/** "Traffic (%)" is a share, not visits; both columns can be in one answer. */
function cleanKey(key: string) { return key.replace(/\(%\)/, ' share').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }
function canonicalizeRow(row: Record<string, unknown>) { return Object.fromEntries(Object.entries(row).map(([key, value]) => [cleanKey(key), value])); }

function classify(error: unknown): SemrushLiveError {
  if (error instanceof SemrushLiveError) return error;
  if (error instanceof SemrushBudgetError) return new SemrushLiveError(error.message, /not confirmed/.test(error.reason) ? 'confirmation' : /switched off/.test(error.reason) ? 'disabled' : 'budget');
  const details = error instanceof SemrushMcpError ? error.details : {}; const text = `${details.providerMessage ?? ''} ${error instanceof Error ? error.message : ''}`;
  return details.httpStatus === 401 || details.httpStatus === 403 || /forbidden|permission|unauthor/i.test(text)
    ? new SemrushLiveError('Semrush does not allow this report with the current subscription.', 'permission', details)
    : new SemrushLiveError('Semrush could not deliver this report. The request is not repeated automatically.', 'provider', details);
}

/** Adds one report to the snapshot of its month, or of the latest data. Other parts keep their own retrieval dates. */
function merge(existing: SemrushSnapshot | null, report: SemrushReport, period: string | null, rows: Record<string, unknown>[], retrievedAt: string, units: number | null): SemrushSnapshot {
  const stamp = (list: Record<string, unknown>[], at: string) => list.map(row => ({ ...row, _retrieved_at: row._retrieved_at ?? at })); const kept = existing ? stamp(existing.data, existing.retrievedAt) : [];
  const tagged = rows.map(row => ({ ...row, _semrush_report: report, _retrieved_at: retrievedAt }));
  const aggregate = report === 'domain_rank' ? tagged[0] : kept[0] ?? { _semrush_report: 'domain_rank' };
  const data = [aggregate, ...(report === 'resource_organic' ? tagged : kept.slice(1))];
  const datasets = [...(existing?.datasets ?? []).filter(item => item.report !== report), ...(report === 'domain_rank' || report === 'resource_organic' ? [] : [{ report, reportingPeriod: period, retrievedAt, coverage: 'limited' as const, apiUnits: units, rows }])];
  const reportType = [...new Set([...(existing?.reportType.split('+') ?? []), report])].filter(Boolean).join('+');
  const dates = [...data.map(row => row._retrieved_at), ...datasets.map(item => item.retrievedAt)].filter((value): value is string => typeof value === 'string').sort();
  return {
    client: 'fortinet', domain: TARGET(), database: DATABASE(), snapshotType: period ? 'historical' : 'current', reportingPeriod: period, period, sourcePeriod: period, retrievedAt, ...(dates[0] && dates[0] < retrievedAt ? { oldestRetrievedAt: dates[0] } : {}),
    reportType, sourceReport: reportType, coverage: 'limited', rowCount: data.length, apiUnits: (existing?.apiUnits ?? 0) + (units ?? 0) || null, notes: existing?.notes ?? ['Tables are limited samples, not complete exports.'], data, ...(datasets.length ? { datasets } : {}),
  };
}

export type SemrushRetrieval = { reused: boolean; units: number | null; retrievedAt: string; snapshot: SemrushSnapshot };
/**
 * One paid request, with exactly the maximum the person confirmed. The latest data is reused for a day;
 * a past month does not change any more, so a stored one is never bought again.
 */
export async function retrieveSemrush(input: { report: string; period?: string | null; confirmedUnits: number; interactionId?: string }): Promise<SemrushRetrieval> {
  const period = input.period ?? null; const report = input.report; check(report, period);
  try {
    const params = semrushParams(report, period); const maximum = assertSemrushRequestAllowed(report, params);
    if (input.confirmedUnits !== maximum) throw new SemrushLiveError(`This request uses up to ${maximum} Semrush units and needs a confirmation of that amount.`, 'confirmation');
    const existing = period ? await readSnapshot(period) : await readCurrentSnapshot(); const stored = storedAt(existing, report);
    if (existing && stored && (period || Date.now() - Date.parse(stored) < DAY)) return { reused: true, units: 0, retrievedAt: stored, snapshot: existing };
    const client = new SemrushMcpClient(); const response = await client.executeReport(report, params, { confirmedUnits: maximum, saveDiagnostic: true, interactionId: input.interactionId });
    const rows = extractRows(response).slice(0, report === 'domain_rank' ? 1 : ROWS);
    if (!rows.length) throw new SemrushLiveError('Semrush returned no data for this request.', 'provider');
    const retrievedAt = new Date().toISOString(); const units = client.getLastUsage().api_units ?? null;
    const snapshot = merge(existing, report, period, rows, retrievedAt, units); await writeSnapshot(snapshot);
    return { reused: false, units, retrievedAt, snapshot };
  } catch (error) { throw classify(error); }
}
