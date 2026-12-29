import { createHash } from 'node:crypto';

/**
 * The only Ahrefs requests this application can make, with their prices from the official
 * specification (docs.ahrefs.com/openapi.json, December 2026).
 *
 * A paid request costs the larger of 50 units or (price of its fields × rows). Fields are those in
 * `select`, `where` and `order_by`, each counted once. A field that is not listed here has no known
 * price, so a request that uses it is refused.
 */
export const FREE_ENDPOINTS = ['/subscription-info/limits-and-usage', '/management/projects', '/management/project-keywords', '/management/project-competitors', '/rank-tracker/overview', '/rank-tracker/competitors-stats', '/rank-tracker/competitors-domains', '/rank-tracker/competitors-overview', '/site-audit/projects'] as const;
export type FreeEndpoint = typeof FREE_ENDPOINTS[number];
export type Params = Record<string, string | number>;

const MINIMUM = 50;
type Price = { fields: Record<string, number> } | { perRow: number; rows: 'one' | 'months' };
const one = (names: string) => Object.fromEntries(names.split(' ').map(name => [name, 1]));
const PRICES: Record<string, Price> = {
  '/site-explorer/domain-rating': { perRow: 2, rows: 'one' },
  '/site-explorer/metrics': { perRow: 44, rows: 'one' },
  '/site-explorer/backlinks-stats': { perRow: 12, rows: 'one' },
  '/site-explorer/refdomains-history': { perRow: 6, rows: 'months' },
  '/site-explorer/domain-rating-history': { perRow: 2, rows: 'months' },
  '/site-explorer/metrics-history': { fields: { date: 1, org_traffic: 10, org_cost: 10 } },
  '/site-explorer/keywords-history': { fields: one('date top3 top4_10 top11_20 top21_50 top51_plus') },
  '/site-explorer/organic-keywords': { fields: { ...one('keyword best_position best_position_prev best_position_url best_position_kind status'), volume: 10, sum_traffic: 10, keyword_difficulty: 10 } },
  '/site-explorer/top-pages': { fields: { ...one('url keywords keywords_prev top_keyword top_keyword_best_position status'), sum_traffic: 10, sum_traffic_prev: 10, referring_domains: 5 } },
  '/site-explorer/organic-competitors': { fields: { ...one('competitor_domain keywords_common keywords_competitor share domain_rating'), traffic: 10 } },
  '/site-explorer/metrics-by-country': { fields: { ...one('country org_keywords org_keywords_1_3'), org_traffic: 10 } },
  '/site-explorer/refdomains': { fields: one('domain domain_rating links_to_target dofollow_links first_seen last_seen') },
  '/site-explorer/all-backlinks': { fields: one('url_from url_to anchor domain_rating_source is_dofollow is_new is_lost first_seen_link lost_reason') },
  '/site-explorer/broken-backlinks': { fields: one('url_from url_to domain_rating_source http_code_target') },
  '/site-explorer/crawled-pages': { fields: one('url title first_seen publish_date page_type http_code') },
  '/site-explorer/anchors': { fields: { ...one('anchor links_to_target'), refdomains: 5 } },
  '/site-explorer/ai-responses-count': { fields: Object.fromEntries('chatgpt copilot gemini google_ai_mode google_ai_overviews grok perplexity'.split(' ').map(name => [name, 15])) },
  '/keywords-explorer/overview': { fields: { ...one('keyword cpc parent_topic'), volume: 10, difficulty: 10, traffic_potential: 10, intents: 10 } },
};
/** Data the reports use and that can be renewed after a confirmation. */
export const REFRESHABLE_ENDPOINTS = Object.keys(PRICES).filter(endpoint => endpoint.startsWith('/site-explorer/') && !['/site-explorer/metrics', '/site-explorer/domain-rating'].includes(endpoint));

export class AhrefsCostError extends Error { constructor(detail: string) { super(`The cost of this Ahrefs request cannot be determined, so it was not sent (${detail}).`); this.name = 'AhrefsCostError'; } }

/** The fields a filter names; they are charged like selected ones. A filter in any other form has no known price. */
function filterFields(where: string | number): string[] {
  try {
    const rules = (JSON.parse(String(where)) as { and?: { field?: unknown; is?: unknown }[] }).and;
    if (Array.isArray(rules) && rules.length && rules.every(rule => typeof rule.field === 'string' && Array.isArray(rule.is) && Object.keys(rule).length === 2)) return rules.map(rule => rule.field as string);
  } catch { /* refused below */ }
  throw new AhrefsCostError('filters are not priced');
}
/** The most units a request can cost. Throws when that is not certain. */
export function maximumUnits(endpoint: string, params: Params): number {
  const price = PRICES[endpoint]; if (!price) throw new AhrefsCostError('unknown endpoint');
  const filtered = params.where === undefined ? [] : filterFields(params.where);
  const months = () => {
    const [from, to] = [String(params.date_from ?? ''), String(params.date_to ?? '')];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || params.history_grouping !== 'monthly') throw new AhrefsCostError('history needs monthly grouping with a start and an end');
    const count = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    if (count < 1 || count > 60) throw new AhrefsCostError('history of 1 to 60 months only');
    return count + 1; // one spare month, because the limits may both fall inside an interval
  };
  let perRow: number; let rows: number;
  if ('perRow' in price) { if (filtered.length) throw new AhrefsCostError('filters are not priced'); perRow = price.perRow; rows = price.rows === 'one' ? 1 : months(); }
  else {
    const select = String(params.select ?? '').split(',').filter(Boolean); if (!select.length) throw new AhrefsCostError('no fields selected');
    const used = new Set([...select, ...filtered, ...String(params.order_by ?? '').split(',').filter(Boolean).map(item => item.split(':')[0])]);
    perRow = [...used].reduce((sum, name) => { if (!Object.hasOwn(price.fields, name)) throw new AhrefsCostError(`no price for ${name}`); return sum + price.fields[name]; }, 0);
    if (/history$/.test(endpoint)) rows = months();
    else if (endpoint.endsWith('/ai-responses-count')) rows = 1;
    else if (endpoint.startsWith('/keywords-explorer/')) { rows = String(params.keywords ?? '').split(',').filter(item => item.trim()).length; if (!rows || rows > 100) throw new AhrefsCostError('1 to 100 keywords'); }
    else { rows = Number(params.limit); if (!Number.isInteger(rows) || rows < 1 || rows > 500) throw new AhrefsCostError('a limit of 1 to 500 rows is required'); }
  }
  return Math.max(MINIMUM, perRow * rows);
}

/** The same request always has the same fingerprint, whatever the order of its parameters. */
export const requestFingerprint = (endpoint: string, params: Params) => createHash('sha256').update(JSON.stringify([endpoint, Object.entries(params).map(([name, value]) => [name, String(value)]).sort(([a], [b]) => a.localeCompare(b))])).digest('hex').slice(0, 32);
