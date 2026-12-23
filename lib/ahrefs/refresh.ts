import { ahrefsPaidRequestsEnabled } from '../provider-access';
import { sharedStoreEnabled } from '../shared-store';
import { AhrefsBudgetError, monthlyCeiling, readAhrefsLedger, unitsUsed } from './budget';
import { maximumUnits, REFRESHABLE_ENDPOINTS, type Params } from './catalog';
import { ahrefsPaid, AhrefsError } from './client';
import { ahrefsData, storeRefreshed, type Purchased } from './datasets';

/** Paid data that can be renewed by hand, one kind at a time. Nothing here runs on its own. */
const TITLES: Record<string, string> = {
  'metrics-history': 'Estimated organic visits by month', 'keywords-history': 'Discovered keywords by position and month', 'refdomains-history': 'Referring domains by month', 'domain-rating-history': 'Domain rating by month', 'backlinks-stats': 'Number of backlinks',
  'organic-keywords': 'Top discovered keywords', 'top-pages': 'Pages with the most estimated visits', 'organic-competitors': 'Organic competitors', 'metrics-by-country': 'Estimated visits by country', refdomains: 'Referring domains', 'all-backlinks': 'New and lost backlinks', 'broken-backlinks': 'Broken backlinks', anchors: 'Anchor texts', 'ai-responses-count': 'AI answers containing Fortinet pages',
};
const iso = (date: Date) => date.toISOString().slice(0, 10);
/** The verified requests with current dates. */
export function refreshParams(endpoint: string, now = new Date()): Params {
  const [year, month] = [now.getUTCFullYear(), now.getUTCMonth()]; const yesterday = iso(new Date(now.getTime() - 86_400_000));
  const target = { target: 'fortinet.com', mode: 'subdomains' }; const us = { country: 'us' }; const day = { date: yesterday }; const versus = { ...day, date_compared: iso(new Date(Date.UTC(year, month, 0))) };
  const history = { date_from: iso(new Date(Date.UTC(year, month - 23, 1))), date_to: iso(new Date(Date.UTC(year, month, 1))), history_grouping: 'monthly' }; const top = (select: string, order_by?: string) => ({ limit: 10, select, ...(order_by ? { order_by: `${order_by}:desc` } : {}) });
  const plans: Record<string, Params> = {
    'metrics-history': { ...target, ...us, ...history, select: 'date,org_traffic' }, 'keywords-history': { ...target, ...us, ...history, select: 'date,top3,top4_10,top11_20,top21_50,top51_plus' }, 'refdomains-history': { ...target, ...history }, 'domain-rating-history': { target: 'fortinet.com', ...history }, 'backlinks-stats': { ...target, ...day },
    'organic-keywords': { ...target, ...us, ...versus, ...top('keyword,best_position,best_position_prev,best_position_url,volume,sum_traffic', 'sum_traffic') }, 'top-pages': { ...target, ...us, ...versus, ...top('url,sum_traffic,sum_traffic_prev,keywords,top_keyword,top_keyword_best_position', 'sum_traffic') },
    'organic-competitors': { ...target, ...us, ...day, ...top('competitor_domain,keywords_common,keywords_competitor,share,domain_rating', 'keywords_common') }, 'metrics-by-country': { ...target, ...day, ...top('country,org_traffic,org_keywords,org_keywords_1_3') },
    refdomains: { ...target, history: 'live', ...top('domain,domain_rating,links_to_target,dofollow_links,first_seen', 'domain_rating') }, 'all-backlinks': { ...target, history: `since:${iso(new Date(Date.UTC(year, month - 1, 1)))}`, aggregation: '1_per_domain', ...top('url_from,url_to,anchor,domain_rating_source,is_dofollow,is_new,is_lost,first_seen_link', 'domain_rating_source') },
    'broken-backlinks': { ...target, aggregation: '1_per_domain', ...top('url_from,url_to,domain_rating_source,http_code_target', 'domain_rating_source') }, anchors: { ...target, history: 'live', ...top('anchor,links_to_target,refdomains', 'refdomains') }, 'ai-responses-count': { ...target, ...day, select: 'google_ai_overviews,google_ai_mode,chatgpt,gemini,perplexity,copilot,grok' },
  };
  const plan = plans[endpoint.split('/').pop()!]; if (!plan || !REFRESHABLE_ENDPOINTS.includes(endpoint)) throw new AhrefsError('disabled', 'This data cannot be refreshed.'); return plan;
}
const newest = (items: Purchased[], endpoint: string) => items.filter(item => item.endpoint === endpoint).map(item => item.retrievedAt).sort().at(-1) ?? null;
const DAY = 24 * 60 * 60_000;

export type RefreshOption = { id: string; title: string; maximumUnits: number; retrievedAt: string | null };
export type RefreshStatus = { enabled: boolean; monthlyLimit: number; used: number | null; options: RefreshOption[] };
export async function refreshStatus(): Promise<RefreshStatus> {
  const data = await ahrefsData(); const used = sharedStoreEnabled() ? await readAhrefsLedger().then(ledger => (ledger.halted ? null : unitsUsed(ledger)), () => null) : null;
  return { enabled: ahrefsPaidRequestsEnabled() && used !== null, monthlyLimit: monthlyCeiling(), used, options: REFRESHABLE_ENDPOINTS.map(endpoint => { const id = endpoint.split('/').pop()!; return { id, title: TITLES[id], maximumUnits: maximumUnits(endpoint, refreshParams(endpoint)), retrievedAt: newest(data.purchased, endpoint) }; }) };
}
/** One confirmed paid request. Data less than a day old is reused instead of being bought again. */
export async function refreshDataset(id: string, confirmedUnits: number, interactionId?: string): Promise<{ reused: boolean; units: number | null }> {
  if (!ahrefsPaidRequestsEnabled()) throw new AhrefsError('disabled', 'Paid Ahrefs requests are switched off.');
  if (!sharedStoreEnabled()) throw new AhrefsBudgetError('shared budget storage is not available');
  const endpoint = `/site-explorer/${id}`; const params = refreshParams(endpoint); const last = newest((await ahrefsData()).purchased, endpoint);
  if (last && Date.now() - Date.parse(last) < DAY) return { reused: true, units: 0 };
  const result = await ahrefsPaid(endpoint, params, { confirmedUnits, refresh: true, interactionId });
  await storeRefreshed({ endpoint, params, country: params.country === 'us' ? 'United States' : 'Worldwide', date: params.date ? String(params.date) : null, dateCompared: params.date_compared ? String(params.date_compared) : null, retrievedAt: new Date().toISOString(), data: result.data as Record<string, unknown> });
  return { reused: false, units: result.units };
}
