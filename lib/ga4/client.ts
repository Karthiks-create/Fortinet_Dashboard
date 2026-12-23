import { createHash } from 'node:crypto';
import { ga4Configured } from '../provider-access';

/**
 * Google Analytics Data API v1, read-only.
 *
 * - The access token is created from the stored refresh token when needed, kept in memory only, and
 *   renewed once if Google refuses it.
 * - Reports are sent in batches of five, a few batches at a time (the property allows ten at once).
 * - Quota use is reported by Google with every answer. New requests stop before it runs out, so that
 *   other tools using the same property keep working.
 * - Errors carry a message for users; Google's own text goes to the server log only.
 */
export type Ga4ErrorKind = 'configuration' | 'authorization' | 'quota' | 'invalid' | 'unavailable';
const MESSAGE: Record<Ga4ErrorKind, string> = {
  configuration: 'Google Analytics is not connected.',
  authorization: 'The Google Analytics connection has expired or was withdrawn. An administrator needs to connect it again.',
  quota: 'The Google Analytics request limit for this property is nearly used up. Please try again later.',
  invalid: 'Google Analytics cannot combine this selection. Please change the filters or the period.',
  unavailable: 'Google Analytics did not answer. Please try again in a moment.',
};
export class Ga4Error extends Error { constructor(readonly kind: Ga4ErrorKind, readonly detail = '', message = MESSAGE[kind]) { super(message); this.name = 'Ga4Error'; } }

export type Ga4Filter = { filter?: { fieldName: string; stringFilter?: { matchType?: 'EXACT' | 'CONTAINS' | 'FULL_REGEXP' | 'PARTIAL_REGEXP'; value: string; caseSensitive?: boolean }; inListFilter?: { values: string[]; caseSensitive?: boolean } }; andGroup?: { expressions: Ga4Filter[] }; notExpression?: Ga4Filter };
export type Ga4Request = { dateRanges: { startDate: string; endDate: string; name?: string }[]; metrics: string[]; dimensions?: string[]; filter?: Ga4Filter; orderBy?: { metric?: string; dimension?: string; desc?: boolean }; /** Rows to return at most; more than one page is fetched as needed. */ maxRows?: number };
export type Ga4Row = { dimensions: string[]; metrics: number[] };
export type Ga4Result = { rows: Ga4Row[]; rowCount: number; truncated: boolean; thresholded: boolean; otherRow: boolean; sampled: boolean; timeZone: string | null };

const PAGE = 10_000;
/** Overridable only with a local address, so the credentials can never be sent anywhere else. */
const local = (name: string) => { const value = process.env[name]?.trim(); return value && /^http:\/\/127\.0\.0\.1:\d+$/.test(value) && !process.env.VERCEL ? value : null; };
const tokenUrl = () => local('GA4_TEST_BASE_URL') ? `${local('GA4_TEST_BASE_URL')}/token` : 'https://oauth2.googleapis.com/token';
const apiUrl = () => local('GA4_TEST_BASE_URL') ?? 'https://analyticsdata.googleapis.com';

type Quota = Partial<Record<'tokensPerDay' | 'tokensPerHour' | 'tokensPerProjectPerHour' | 'concurrentRequests', { consumed?: number; remaining?: number }>>;
type State = { token?: { value: string; expires: number }; refreshing?: Promise<string>; quota?: { at: number; value: Quota }; active: number; waiting: (() => void)[] };
const shared = globalThis as typeof globalThis & { __ga4?: State };
const state = (shared.__ga4 ??= { active: 0, waiting: [] });
export const ga4Quota = () => state.quota ?? null;
/** For tests. */
export function resetGa4Client() { delete state.token; delete state.quota; delete state.refreshing; }
export const ga4ConnectionId = () => createHash('sha256').update(`${process.env.GA4_PROPERTY_ID}|${process.env.GA4_CLIENT_ID}`).digest('hex').slice(0, 16);

async function newToken(): Promise<string> {
  if (!ga4Configured()) throw new Ga4Error('configuration');
  let response: Response; let body: { access_token?: string; expires_in?: number; error?: string };
  try {
    response = await fetch(tokenUrl(), { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: process.env.GA4_CLIENT_ID!.trim(), client_secret: process.env.GA4_CLIENT_SECRET!.trim(), refresh_token: process.env.GA4_REFRESH_TOKEN!.trim() }), cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    body = await response.json();
  } catch { throw new Ga4Error('unavailable', 'token request failed'); }
  // invalid_grant: expired, revoked, or the account lost its access. Trying again cannot help.
  if (response.status === 400 || response.status === 401) throw new Ga4Error('authorization', `token refused (${String(body.error ?? response.status).slice(0, 60)})`);
  if (!response.ok || !body.access_token) throw new Ga4Error('unavailable', `token request answered ${response.status}`);
  state.token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return body.access_token;
}
/** Requests that need a token at the same moment share one renewal. */
async function accessToken(renew = false) {
  if (!renew && state.token && state.token.expires > Date.now() + 60_000) return state.token.value;
  state.refreshing ??= newToken().finally(() => { delete state.refreshing; });
  return state.refreshing;
}

const RESERVE = { tokensPerDay: 10_000, tokensPerHour: 2_000, tokensPerProjectPerHour: 700 } as const;
function assertQuota() {
  const known = state.quota; if (!known) return;
  const age = Date.now() - known.at;
  for (const [name, reserve] of Object.entries(RESERVE) as [keyof typeof RESERVE, number][]) {
    const remaining = known.value[name]?.remaining;
    // An hourly limit is looked at again after ten minutes, the daily one after an hour.
    if (remaining !== undefined && remaining < reserve && age < (name === 'tokensPerDay' ? 60 : 10) * 60_000) throw new Ga4Error('quota', `${name}: ${remaining} remaining`);
  }
}

async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (state.active >= 4) await new Promise<void>(resolve => state.waiting.push(resolve)); else state.active += 1;
  try { return await work(); } finally { const next = state.waiting.shift(); if (next) next(); else state.active -= 1; }
}

type RawReport = { rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[]; rowCount?: number; metadata?: { timeZone?: string; dataLossFromOtherRow?: boolean; subjectToThresholding?: boolean; samplingMetadatas?: unknown[] }; propertyQuota?: Quota };

async function send(requests: unknown[]): Promise<RawReport[]> {
  return slot(async () => {
    let renewed = false;
    for (let attempt = 0; ; attempt += 1) {
      assertQuota();
      const token = await accessToken(); let response: Response; let body: { reports?: RawReport[]; error?: { status?: string; message?: string } };
      try {
        response = await fetch(`${apiUrl()}/v1beta/properties/${encodeURIComponent(process.env.GA4_PROPERTY_ID!.trim())}:batchRunReports`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ requests }), cache: 'no-store', signal: AbortSignal.timeout(30_000) });
        body = await response.json();
      } catch { if (attempt < 2) { await pause(attempt); continue; } throw new Ga4Error('unavailable', 'request failed'); }
      if (response.ok && body.reports?.length === requests.length) {
        const quota = body.reports.map(report => report.propertyQuota).filter(Boolean).at(-1);
        if (quota) state.quota = { at: Date.now(), value: quota };
        return body.reports;
      }
      const detail = `${response.status} ${body.error?.status ?? ''} ${(body.error?.message ?? '').slice(0, 200)}`;
      if (response.status === 401 && !renewed) { renewed = true; await accessToken(true); continue; }
      if (response.status === 401 || response.status === 403) throw new Ga4Error('authorization', detail);
      if (response.status === 400) throw new Ga4Error('invalid', detail);
      // Too many requests at the same moment, for example from several servers: a slot is free again in a few seconds.
      if (response.status === 429 && /concurrent/i.test(detail) && attempt < 4) { await pause(attempt + 1); continue; }
      // The hourly and daily limits do not free up; repeating the request would use more of them.
      if (response.status === 429) throw new Ga4Error('quota', detail);
      if (attempt >= 2) throw new Ga4Error('unavailable', detail);
      await pause(attempt);
    }
  });
}
const pause = (attempt: number) => new Promise(resolve => setTimeout(resolve, 300 * 2 ** attempt + Math.random() * 200));

const named = (names: string[]) => names.map(name => ({ name }));
const apiRequest = (request: Ga4Request, offset: number) => ({
  dateRanges: request.dateRanges, metrics: named(request.metrics), dimensions: named(request.dimensions ?? []), limit: String(Math.min(request.maxRows ?? PAGE, PAGE)), offset: String(offset), returnPropertyQuota: true, keepEmptyRows: false,
  ...(request.filter ? { dimensionFilter: request.filter } : {}),
  ...(request.orderBy ? { orderBys: [{ desc: request.orderBy.desc ?? false, ...(request.orderBy.metric ? { metric: { metricName: request.orderBy.metric } } : { dimension: { dimensionName: request.orderBy.dimension } }) }] } : {}),
});

/** Runs reports in the order given. Every further page is fetched until `maxRows` or the end. */
export async function runGa4Reports(requests: Ga4Request[]): Promise<Ga4Result[]> {
  const batches: Ga4Request[][] = []; for (let i = 0; i < requests.length; i += 5) batches.push(requests.slice(i, i + 5));
  const first = (await Promise.all(batches.map(batch => send(batch.map(request => apiRequest(request, 0)))))).flat();
  return Promise.all(first.map(async (report, index) => {
    const request = requests[index]; const max = request.maxRows ?? PAGE; const raw = [...(report.rows ?? [])]; const rowCount = report.rowCount ?? raw.length; let pages = [report];
    while (raw.length < Math.min(rowCount, max)) {
      const [more] = await send([apiRequest(request, raw.length)]);
      if (!more.rows?.length) break;
      raw.push(...more.rows); pages = [...pages, more];
    }
    const meta = pages.map(page => page.metadata ?? {});
    return {
      rows: raw.slice(0, max).map(row => ({ dimensions: (row.dimensionValues ?? []).map(item => item.value ?? ''), metrics: (row.metricValues ?? []).map(item => Number(item.value)) })),
      rowCount, truncated: rowCount > Math.min(raw.length, max), thresholded: meta.some(item => item.subjectToThresholding), otherRow: meta.some(item => item.dataLossFromOtherRow), sampled: meta.some(item => Boolean(item.samplingMetadatas?.length)), timeZone: meta[0].timeZone ?? null,
    };
  }));
}
