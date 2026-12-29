import { ahrefsPaidRequestsEnabled } from '../provider-access';
import { formatRange } from '../reporting-periods';
import { sharedStoreEnabled } from '../shared-store';
import { AhrefsBudgetError, monthlyCeiling, readAhrefsLedger, requestCeiling, unitsUsed } from './budget';
import { maximumUnits, REFRESHABLE_ENDPOINTS, type Params } from './catalog';
import { ahrefsPaid, AhrefsError } from './client';
import { ahrefsData, storeRefreshed, type Purchased } from './datasets';

/** Paid data that can be renewed by hand, one kind at a time. Nothing here runs on its own. */
const TITLES: Record<string, string> = {
  'metrics-history': 'Estimated organic visits by month', 'keywords-history': 'Discovered keywords by position and month', 'refdomains-history': 'Referring domains by month', 'domain-rating-history': 'Domain rating by month', 'backlinks-stats': 'Number of backlinks',
  'organic-keywords': 'Top discovered keywords (100)', 'top-pages': 'Pages with the most estimated visits (100)', 'organic-competitors': 'Organic competitors (20)', 'metrics-by-country': 'Estimated visits by country (30)', refdomains: 'Referring domains (100)', 'all-backlinks': 'New and lost backlinks (50)', 'broken-backlinks': 'Broken backlinks (50)', anchors: 'Anchor texts (25)', 'crawled-pages': 'Newly detected pages (100)', 'ai-responses-count': 'AI answers containing Fortinet pages',
};
const iso = (date: Date) => date.toISOString().slice(0, 10); const monthEnd = (now: Date, back: number) => iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back + 1, 0))); const monthStart = (now: Date, back: number) => iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)));
/** AI answers are counted for one day, so each month end is a request of its own: "ai-responses-count@2026-11". */
const MONTHS_OF_ANSWERS = 3; const parse = (id: string) => { const [name, month] = id.split('@'); return { endpoint: `/site-explorer/${name}`, name, month }; };
export const refreshIds = (now = new Date()) => REFRESHABLE_ENDPOINTS.flatMap(endpoint => { const name = endpoint.split('/').pop()!; return name === 'ai-responses-count' ? Array.from({ length: MONTHS_OF_ANSWERS }, (_, index) => `${name}@${monthEnd(now, index + 1).slice(0, 7)}`) : [name]; });

/**
 * The planned requests. Figures of a day are for the end of the last complete month, compared with the month
 * before, so they match the monthly reports. Histories ask for the last three complete months and are added
 * to the months retrieved before.
 */
export function refreshParams(id: string, now = new Date()): Params {
  const { endpoint, name, month } = parse(id.replace(/^\/site-explorer\//, '')); const target = { target: 'fortinet.com', mode: 'subdomains' }; const us = { country: 'us' }; const day = { date: monthEnd(now, 1) }; const versus = { ...day, date_compared: monthEnd(now, 2) };
  const history = { date_from: monthStart(now, 3), date_to: monthStart(now, 1), history_grouping: 'monthly' }; const top = (limit: number, select: string, order_by?: string) => ({ limit, select, ...(order_by ? { order_by: `${order_by}:desc` } : {}) });
  const plans: Record<string, Params> = {
    'metrics-history': { ...target, ...us, ...history, select: 'date,org_traffic' }, 'keywords-history': { ...target, ...us, ...history, select: 'date,top3,top4_10,top11_20,top21_50,top51_plus' }, 'refdomains-history': { ...target, ...history }, 'domain-rating-history': { target: 'fortinet.com', ...history }, 'backlinks-stats': { ...target, ...day },
    'organic-keywords': { ...target, ...us, ...versus, ...top(100, 'keyword,best_position,best_position_prev,best_position_url,volume,sum_traffic', 'sum_traffic') }, 'top-pages': { ...target, ...us, ...versus, ...top(100, 'url,sum_traffic,sum_traffic_prev,keywords,top_keyword,top_keyword_best_position', 'sum_traffic') },
    'organic-competitors': { ...target, ...us, ...day, ...top(20, 'competitor_domain,keywords_common,keywords_competitor,share,domain_rating,traffic', 'keywords_common') }, 'metrics-by-country': { ...target, ...day, ...top(30, 'country,org_traffic,org_keywords,org_keywords_1_3') },
    refdomains: { ...target, history: 'live', ...top(100, 'domain,domain_rating,links_to_target,dofollow_links,first_seen', 'domain_rating') }, 'all-backlinks': { ...target, history: `since:${monthStart(now, 1)}`, aggregation: '1_per_domain', ...top(50, 'url_from,url_to,anchor,domain_rating_source,is_dofollow,is_new,is_lost,first_seen_link', 'domain_rating_source') },
    'broken-backlinks': { ...target, aggregation: '1_per_domain', ...top(50, 'url_from,url_to,domain_rating_source,http_code_target', 'domain_rating_source') }, anchors: { ...target, history: 'live', ...top(25, 'anchor,links_to_target,refdomains', 'refdomains') },
    'crawled-pages': { ...target, where: JSON.stringify({ and: [{ field: 'http_code', is: ['eq', 200] }, { field: 'first_seen', is: ['gte', monthStart(now, 1)] }] }), ...top(100, 'url,title,first_seen,publish_date,page_type', 'first_seen') },
    'ai-responses-count': { ...target, ...day, ...(month ? { date: iso(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))) } : {}), select: 'google_ai_overviews,google_ai_mode,chatgpt,gemini,perplexity,copilot,grok' },
  };
  if (!Object.hasOwn(plans, name) || !REFRESHABLE_ENDPOINTS.includes(endpoint) || (month !== undefined && !refreshIds(now).includes(`${name}@${month}`))) throw new AhrefsError('disabled', 'This data cannot be refreshed.');
  return plans[name];
}
/** What a request is about, in words. */
function covers(params: Params): string {
  if (params.date_from) return `${formatRange({ start: String(params.date_from), end: iso(new Date(Date.UTC(Number(String(params.date_to).slice(0, 4)), Number(String(params.date_to).slice(5, 7)), 0))) })}, by month`;
  if (params.date) return `${formatRange({ start: String(params.date), end: String(params.date) })}${params.date_compared ? `, compared with ${formatRange({ start: String(params.date_compared), end: String(params.date_compared) })}` : ''}`;
  const since = String(params.where ?? params.history ?? '').match(/\d{4}-\d{2}-\d{2}/)?.[0]; return since ? `Since ${formatRange({ start: since, end: since })}` : 'At the time of the request';
}
const DAY = 24 * 60 * 60_000;
/** The stored copy that belongs to a request: of figures for a day, the one of that day or the newest one. */
function storedFor(items: Purchased[], endpoint: string, params: Params, month?: string): Purchased | null {
  const own = items.filter(item => item.endpoint === endpoint).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.retrievedAt.localeCompare(b.retrievedAt)); return (month ? own.filter(item => item.date === params.date) : own).at(-1) ?? null;
}
/** The same rows for a day in the past do not change; everything else is renewed at most once a day. */
const isCurrent = (stored: Purchased | null, params: Params) => Boolean(stored && ((params.date && stored.date === params.date && Number(stored.params?.limit ?? 0) >= Number(params.limit ?? 0)) || Date.now() - Date.parse(stored.retrievedAt) < DAY && stored.date === (params.date ?? null)));

export type RefreshOption = { id: string; title: string; maximumUnits: number; /** When the stored copy was retrieved, and the day its figures are for. */ retrievedAt: string | null; dataDate: string | null; /** The period a new request would cover. */ period: string; /** The stored copy already is what a request would bring. */ current: boolean };
export type RefreshStatus = { enabled: boolean; monthlyLimit: number; perRequest: number; used: number | null; options: RefreshOption[] };
export async function refreshStatus(): Promise<RefreshStatus> {
  const data = await ahrefsData(); const used = sharedStoreEnabled() ? await readAhrefsLedger().then(ledger => (ledger.halted ? null : unitsUsed(ledger)), () => null) : null;
  return { enabled: ahrefsPaidRequestsEnabled() && used !== null, monthlyLimit: monthlyCeiling(), perRequest: requestCeiling(), used, options: refreshIds().map(id => { const { endpoint, name, month } = parse(id); const params = refreshParams(id); const stored = storedFor(data.purchased, endpoint, params, month); return { id, title: month ? `${TITLES[name]}, ${formatRange({ start: String(params.date), end: String(params.date) })}` : TITLES[name], maximumUnits: maximumUnits(endpoint, params), retrievedAt: stored?.retrievedAt ?? null, dataDate: stored?.date ?? null, period: covers(params), current: isCurrent(stored, params) }; }) };
}
/**
 * One confirmed paid request. What is stored already is not bought again. When the request fails, nothing that
 * is stored changes, so the reports keep showing the earlier data.
 */
export async function refreshDataset(id: string, confirmedUnits: number): Promise<{ reused: boolean; units: number | null }> {
  if (!ahrefsPaidRequestsEnabled()) throw new AhrefsError('disabled', 'Paid Ahrefs requests are switched off.');
  if (!sharedStoreEnabled()) throw new AhrefsBudgetError('shared budget storage is not available');
  const { endpoint, month } = parse(id); const params = refreshParams(id);
  if (isCurrent(storedFor((await ahrefsData()).purchased, endpoint, params, month), params)) return { reused: true, units: 0 };
  const result = await ahrefsPaid(endpoint, params, { confirmedUnits, refresh: true });
  await storeRefreshed({ endpoint, params, country: params.country === 'us' ? 'United States' : 'Worldwide', date: params.date ? String(params.date) : null, dateCompared: params.date_compared ? String(params.date_compared) : null, retrievedAt: new Date().toISOString(), data: result.data as Record<string, unknown> });
  return { reused: false, units: result.units };
}
