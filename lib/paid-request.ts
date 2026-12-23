import { interactionCeiling } from './ahrefs/budget';
import { refreshStatus } from './ahrefs/refresh';
import type { QueryIntent } from './query-intent';
import type { PaidRequest } from './report-types';
import { businessPeriod, wholeMonths } from './reporting-periods';
import { semrushRefreshStatus } from './semrush-live-service';

/** "Refresh the Ahrefs backlinks", "get new Semrush data": asks for data that has to be bought. */
const REFRESH = /\b(?:refresh|update|renew|buy)\b[^.?!]*\b(semrush|ahrefs)\b|\b(?:new|fresh|live)\s+(semrush|ahrefs)\b|\b(semrush|ahrefs)\b[^.?!]*\b(?:refresh|renew|live retrieval)\b/;
export function asksForPaidData(prompt: string, intent: QueryIntent): PaidRequest['provider'] | null {
  const match = prompt.toLowerCase().match(REFRESH); const provider = (match?.[1] ?? match?.[2] ?? match?.[3]) as PaidRequest['provider'] | undefined; if (!provider) return null;
  // Positions of tracked keywords are free, so they are simply retrieved.
  if (provider === 'ahrefs' && intent.providers?.calls.length && intent.providers.calls.every(call => ['tracked_keywords', 'movements', 'ai_overviews'].includes(String(call.input.report)))) return null;
  return provider;
}

const SEMRUSH_REPORT: Record<string, string> = { overview: 'domain_rank', keywords: 'resource_organic', competitors: 'domain_organic_organic', pages: 'resource_organic_unique', subdomains: 'domain_organic_subdomains' };
const AHREFS_DATA: Record<string, string> = { referring_domains: 'refdomains', new_and_lost: 'all-backlinks', broken: 'broken-backlinks', anchors: 'anchors', pages: 'top-pages', discovered_keywords: 'organic-keywords', competitors: 'organic-competitors', countries: 'metrics-by-country', ai_platforms: 'ai-responses-count' };
/**
 * What a question would cost, for the person to confirm. Nothing is requested here: the button in the answer
 * uses the same routes as the refresh controls of the reports, which check the price and the budget again.
 */
export async function paidRequestFor(provider: PaidRequest['provider'], intent: QueryIntent): Promise<PaidRequest | null> {
  try {
    if (provider === 'semrush') {
      const status = await semrushRefreshStatus(); const report = SEMRUSH_REPORT[intent.providers?.semrush ?? (intent.entity === 'keywords' ? 'keywords' : 'overview')]; const option = status.options.find(item => item.report === report); if (!option) return null;
      const month = intent.period.basis === 'default' || intent.sources.semrushSnapshot === 'latest' ? null : wholeMonths(intent.period.range) === 1 ? intent.period.range.end.slice(0, 7) : undefined; if (month === undefined || (month && !status.periods.includes(month))) return null;
      const maximumUnits = month ? option.past.maximumUnits : option.latest.maximumUnits; if (month && option.past.stored.includes(month)) return null;
      const left = status.used === null || status.usedToday === null ? 0 : Math.max(Math.min(status.monthlyLimit - status.used, status.dailyLimit - status.usedToday), 0);
      const reason = status.reason ?? (maximumUnits > status.perRequest ? `This needs up to ${maximumUnits} units, more than the ${status.perRequest} allowed for one question.` : maximumUnits > left ? `Only ${left} units are left in the budget.` : null);
      return { provider, id: report, title: option.title, period: month, periodLabel: month ? businessPeriod(intent.period.range) : 'Latest data', maximumUnits, used: status.used, limit: status.monthlyLimit, enabled: reason === null, reason };
    }
    const status = await refreshStatus(); const call = intent.providers?.calls.find(item => item.name === 'ahrefs_report'); const id = AHREFS_DATA[String(call?.input.list)] ?? (call?.input.report === 'organic_estimates' ? 'metrics-history' : call?.input.report === 'ai_answers' ? 'ai-responses-count' : 'refdomains-history'); const option = status.options.find(item => item.id === id); if (!option) return null;
    const left = status.used === null ? 0 : Math.max(status.monthlyLimit - status.used, 0); const each = interactionCeiling();
    const reason = !status.enabled ? 'Paid Ahrefs requests are switched off.' : option.maximumUnits > each ? `This needs up to ${option.maximumUnits} units, more than the ${each} allowed for one question.` : option.maximumUnits > left ? `Only ${left} units are left in the budget.` : null;
    return { provider, id, title: option.title, period: null, periodLabel: 'Latest data', maximumUnits: option.maximumUnits, used: status.used, limit: status.monthlyLimit, enabled: reason === null, reason };
  } catch (error) { console.warn('[ask] price of new data:', error instanceof Error ? error.message : 'failed'); return null; }
}
