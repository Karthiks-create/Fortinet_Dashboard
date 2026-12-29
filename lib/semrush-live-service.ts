import { assertSemrushRequestAllowed, SemrushBudgetError, semrushLedger, semrushLimits, semrushMaximum, semrushPaidRequestsEnabled, unitsUsed, unitsUsedOn, type SemrushReport } from './semrush-budget';
import { semrushKeyProblem } from './semrush-balance';
import { SemrushMcpClient, SemrushMcpError, type SemrushMcpErrorDetails } from './semrush-mcp';
import { readCurrentSnapshot, readSnapshot, semrushKeepUntil, semrushRetentionDays, semrushStock, writeSnapshot, type SemrushSnapshot } from './semrush-snapshots';
import { loadClientConfig } from './client-config';
import { sharedStoreEnabled } from './shared-store';

/**
 * Confirmed live retrieval from Semrush, one report at a time: the latest data, or one past month.
 * The answer is stored as a dated snapshot and reused; opening a report never requests anything.
 */
const TARGET = () => (process.env.SEMRUSH_DOMAIN ?? 'fortinet.com').trim();
const DATABASE = () => (process.env.SEMRUSH_DATABASE ?? 'us').trim().toLowerCase();
const DAY = 24 * 60 * 60_000;

/**
 * What can be requested. A dataset is one paid request; four of them are the same Semrush report with another
 * selection. Past months cost five times as much, so they keep short lists, and some reports have no past price.
 */
type Plan = { report: SemrushReport; title: string; /** Rows of the latest data, and of a past month. */ rows: number; past?: number; sort?: string; columns: string[]; extra?: Record<string, unknown> };
const BANDS = ['positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100'];
const TOTALS = ['rank', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost'];
const change = (kind: 'new' | 'lost' | 'rise' | 'fall', title: string): Plan => ({ report: 'resource_organic', title: `${title} (20 rows)`, rows: 20, sort: 'traffic_desc', columns: ['keyword', 'position', 'previous_position', 'position_difference', 'volume', 'url', 'traffic_share', 'timestamp'], extra: { display_positions: kind } });
const PLANS = {
  domain_rank: { report: 'domain_rank', title: 'Domain overview and ranking distribution', rows: 1, past: 1, columns: ['domain', ...TOTALS, ...BANDS] },
  resource_rank_history: { report: 'resource_rank_history', title: 'Monthly history (13 months)', rows: 13, sort: 'date_desc', columns: ['date', ...TOTALS, ...BANDS] },
  resource_organic: { report: 'resource_organic', title: 'Organic keywords (100 rows)', rows: 100, past: 5, sort: 'traffic_desc', columns: ['keyword', 'position', 'previous_position', 'position_difference', 'volume', 'cpc', 'url', 'traffic', 'traffic_share', 'traffic_cost_share', 'competitive_density', 'results', 'timestamp'] },
  resource_organic_new: change('new', 'New keywords'), resource_organic_lost: change('lost', 'Lost keywords'), resource_organic_rise: change('rise', 'Improved keywords'), resource_organic_fall: change('fall', 'Declined keywords'),
  resource_organic_unique: { report: 'resource_organic_unique', title: 'Top organic pages (50 rows)', rows: 50, past: 5, sort: 'traffic_desc', columns: ['url', 'keywords_count', 'traffic', 'traffic_share'] },
  domain_organic_subdomains: { report: 'domain_organic_subdomains', title: 'Subdomains (10 rows)', rows: 10, past: 5, sort: 'traffic_desc', columns: ['url', 'keywords_count', 'traffic', 'traffic_share'] },
  domain_organic_organic: { report: 'domain_organic_organic', title: 'Organic competitors (10 rows)', rows: 10, past: 5, sort: 'common_keywords_desc', columns: ['domain', 'competition_level', 'common_keywords', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost', 'paid_keywords'] },
  domain_ranks: { report: 'domain_ranks', title: 'Countries (10 rows)', rows: 10, sort: 'organic_traffic_desc', columns: ['database', 'date', 'domain', ...TOTALS] },
  domain_domains: { report: 'domain_domains', title: 'Keywords of competitors only (15 rows)', rows: 15, sort: 'volume_desc', columns: ['keyword', 'position_domain_1', 'position_domain_2', 'position_domain_3', 'position_domain_4', 'position_domain_5', 'volume', 'cpc'] },
} satisfies Record<string, Plan>;
export type SemrushDataset = keyof typeof PLANS;
const planOf = (dataset: SemrushDataset): Plan => PLANS[dataset];
const competitors = () => loadClientConfig().competitors?.domains ?? [];
/** The keyword gap needs competitors that the client has approved; without them it is not offered. */
export const semrushDatasets = () => (Object.keys(PLANS) as SemrushDataset[]).filter(id => id !== 'domain_domains' || competitors().length > 0);

export type SemrushLiveErrorKind = 'disabled' | 'budget' | 'confirmation' | 'permission' | 'provider' | 'validation';
export class SemrushLiveError extends Error {
  constructor(message: string, readonly kind: SemrushLiveErrorKind, readonly details: SemrushMcpErrorDetails = {}) { super(message); this.name = 'SemrushLiveError'; }
}

const month = (at: Date, back: number) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
/** The last twelve complete months. */
export const semrushPeriods = (now = new Date()) => Array.from({ length: 12 }, (_, index) => month(now, index + 1));

/** `period`: a month (YYYY-MM), or null for the latest data. Semrush dates its monthly figures on the 15th. */
export function semrushParams(dataset: SemrushDataset, period: string | null): Record<string, unknown> {
  const plan = planOf(dataset); const rivals = dataset === 'domain_domains' ? competitors() : [];
  return {
    // Keywords any of the competitors ranks for, without those the client ranks for. All countries: no database.
    ...(dataset === 'domain_domains' ? { domains: [...rivals.map(domain => ({ sign: '+', type: 'organic', domain })), { sign: '-', type: 'organic', domain: TARGET() }] } : { target: TARGET() }), ...(dataset === 'domain_ranks' ? {} : { database: DATABASE() }),
    ...(period ? { display_date: `${period}-15` } : {}), ...(dataset === 'domain_rank' ? {} : { display_limit: period ? plan.past : plan.rows, display_sort: plan.sort }), ...plan.extra, export_columns: dataset === 'domain_domains' ? plan.columns.filter(name => !/_domain_\d$/.test(name) || Number(name.at(-1)) <= rivals.length) : plan.columns,
  };
}
function check(report: string, period: string | null): asserts report is SemrushDataset {
  if (!semrushDatasets().includes(report as SemrushDataset)) throw new SemrushLiveError('This Semrush report is not supported.', 'validation');
  if (period !== null && !planOf(report as SemrushDataset).past) throw new SemrushLiveError('This Semrush report is only available with the latest data.', 'validation');
  if (period !== null && !semrushPeriods().includes(period)) throw new SemrushLiveError('Choose the latest data or one of the last twelve complete months.', 'validation');
}
export const semrushCost = (dataset: SemrushDataset, period: string | null) => semrushMaximum(planOf(dataset).report, semrushParams(dataset, period));

/** Whether a snapshot already contains a report, and since when. */
function storedAt(snapshot: SemrushSnapshot | null, report: SemrushDataset): string | null {
  if (!snapshot) return null;
  if (report === 'domain_rank') return snapshot.data[0]?.organic_keywords === undefined ? null : String(snapshot.data[0]._retrieved_at ?? snapshot.retrievedAt);
  if (report === 'resource_organic') { const row = snapshot.data.slice(1).find(item => typeof item.keyword === 'string'); return row ? String(row._retrieved_at ?? snapshot.retrievedAt) : null; }
  return snapshot.datasets?.find(item => item.report === report && item.rows.length)?.retrievedAt ?? null;
}

export type SemrushRefreshStatus = {
  enabled: boolean; /** Why nothing can be requested, in words for the person. */ reason: string | null;
  monthlyLimit: number; dailyLimit: number; perRequest: number; used: number | null; usedToday: number | null; lastRetrievedAt: string | null;
  /** How long retrieved data may be kept. */ retentionDays: number;
  options: { report: SemrushDataset; title: string; latest: { maximumUnits: number; retrievedAt: string | null; keepUntil: string | null }; /** No units: only the latest data can be requested. */ past: { maximumUnits: number | null; stored: string[] } }[]; periods: string[];
};
export async function semrushRefreshStatus(): Promise<SemrushRefreshStatus> {
  const limits = semrushLimits(); const [{ current, months }, ledger] = await Promise.all([semrushStock(), sharedStoreEnabled() ? semrushLedger.read().catch((error: unknown) => error as Error) : null]);
  const readable = ledger && !(ledger instanceof Error) ? ledger : null;
  const reason = !semrushPaidRequestsEnabled() ? 'Paid Semrush requests are switched off.' : !limits.monthly || !limits.daily ? 'No Semrush unit budget is authorized.' : semrushKeyProblem() ? `${semrushKeyProblem()} Nothing can be requested.` : !readable ? 'The unit budget cannot be read, so nothing can be requested.' : readable.halted ? 'Paid Semrush requests are stopped until an administrator has checked an unexpected cost.' : null;
  return {
    enabled: reason === null, reason, monthlyLimit: limits.monthly, dailyLimit: limits.daily, perRequest: limits.perRequest, used: readable ? unitsUsed(readable) : null, usedToday: readable ? unitsUsedOn(readable) : null, lastRetrievedAt: current?.retrievedAt ?? null, periods: semrushPeriods(), retentionDays: semrushRetentionDays(),
    options: semrushDatasets().map(report => { const at = storedAt(current, report); return { report, title: planOf(report).title, latest: { maximumUnits: semrushCost(report, null), retrievedAt: at, keepUntil: at && new Date(semrushKeepUntil(at)).toISOString() }, past: { maximumUnits: planOf(report).past ? semrushCost(report, semrushPeriods()[0]) : null, stored: months.filter(item => storedAt(item, report)).map(item => item.reportingPeriod!) } }; }),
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
  if (error instanceof SemrushBudgetError) return new SemrushLiveError(error.message, /cost not confirmed/.test(error.reason) ? 'confirmation' : /switched off/.test(error.reason) ? 'disabled' : 'budget');
  const details = error instanceof SemrushMcpError ? error.details : {}; const text = `${details.providerMessage ?? ''} ${error instanceof Error ? error.message : ''}`;
  return details.httpStatus === 401 || details.httpStatus === 403 || /forbidden|permission|unauthor/i.test(text)
    ? new SemrushLiveError('Semrush does not allow this report with the current subscription.', 'permission', details)
    : new SemrushLiveError('Semrush could not deliver this report. The request is not repeated automatically.', 'provider', details);
}

/** The keyword gap names its position columns after the domains, in the order of the request. */
function tidy(dataset: SemrushDataset, rows: Record<string, unknown>[]) {
  if (dataset !== 'domain_domains') return rows;
  return rows.map(row => { const values = Object.values(row); return { keyword: row.keyword, search_volume: row.search_volume ?? row.volume, cpc: row.cpc, ...Object.fromEntries(competitors().map((domain, index) => [`position:${domain}`, values[index + 1]])) }; });
}

/** Adds one report to the snapshot of its month, or of the latest data. Other parts keep their own retrieval dates. */
function merge(existing: SemrushSnapshot | null, report: SemrushDataset, period: string | null, rows: Record<string, unknown>[], retrievedAt: string, units: number | null): SemrushSnapshot {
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
    const params = semrushParams(report, period); const plan = planOf(report); const maximum = assertSemrushRequestAllowed(plan.report, params);
    if (input.confirmedUnits !== maximum) throw new SemrushLiveError(`This request uses up to ${maximum} Semrush units and needs a confirmation of that amount.`, 'confirmation');
    const existing = period ? await readSnapshot(period) : await readCurrentSnapshot(); const stored = storedAt(existing, report);
    if (existing && stored && (period || Date.now() - Date.parse(stored) < DAY)) return { reused: true, units: 0, retrievedAt: stored, snapshot: existing };
    const client = new SemrushMcpClient(); const response = await client.executeReport(plan.report, params, { confirmedUnits: maximum, saveDiagnostic: true, interactionId: input.interactionId });
    const rows = tidy(report, extractRows(response).slice(0, period ? plan.past : plan.rows));
    if (!rows.length) throw new SemrushLiveError('Semrush returned no data for this request.', 'provider');
    const retrievedAt = new Date().toISOString(); const units = client.getLastUsage().api_units ?? null;
    const snapshot = merge(existing, report, period, rows, retrievedAt, units); await writeSnapshot(snapshot, report);
    return { reused: false, units, retrievedAt, snapshot };
  } catch (error) { throw classify(error); }
}
