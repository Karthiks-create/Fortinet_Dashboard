import { createHash } from 'node:crypto';
import { sharedKey, sharedStoreEnabled } from './shared-store';
import { balanceGuard, balanceStatus, confirmBalance, expectedBalance, semrushKeyProblem, type BalanceInput, type BalanceStatus } from './semrush-balance';
import { createUnitLedger, unitLimit, unitMonth, UnitBudgetError } from './unit-ledger';

/**
 * Unit budget for paid Semrush requests, in the shared store (rules: lib/unit-ledger.ts).
 *
 * The limits are 5,000 units a month (10,000 in December 2026, as approved), 2,500 a day and 1,200 for one request; the environment can only
 * set lower ones, and 0 blocks. Without the shared store nothing paid is sent, on a hosted server and on a computer alike.
 * Semrush does not report units used per month but the units left in the account, and version 4 of its API has
 * no request for them. An administrator confirms them; lib/semrush-balance.ts has the rules.
 */
export { unitMonth, unitsUsed, unitsUsedOn, type LedgerEntry } from './unit-ledger';
export class SemrushBudgetError extends UnitBudgetError {
  constructor(reason: string, message = 'No further paid Semrush requests can be made at the moment.') { super(reason, message); this.name = 'SemrushBudgetError'; }
}
const atMost = (name: string, maximum: number) => Math.min(unitLimit(name, maximum), maximum);
/** Months with another approved limit. Every other month keeps the usual one. */
const MONTHLY: Record<string, number> = { '2026-12': 10_000 };
export const semrushLimits = (month = unitMonth()) => { const perRequest = atMost('SEMRUSH_MAX_UNITS_PER_REQUEST', 1_200); return { monthly: atMost('SEMRUSH_MONTHLY_UNIT_LIMIT', MONTHLY[month] ?? 5_000), daily: atMost('SEMRUSH_DAILY_UNIT_LIMIT', 2_500), perRequest, perInteraction: perRequest }; };
const fail = (reason: string, message?: string) => new SemrushBudgetError(reason, message);
export const semrushLedgerKey = () => sharedKey('semrush', 'ledger');
export const semrushLedger = createUnitLedger({ provider: 'Semrush', key: semrushLedgerKey, initCommand: 'npm run semrush:budget -- init', limits: semrushLimits, error: SemrushBudgetError, guard: balanceGuard(fail) });

/** Units per returned row, current and past data. The past prices equal what was charged on 2026-12-12 (4,000 and 1,000 units for 20 rows). */
const PRICE = { domain_rank: [10, 50], resource_organic: [10, 50], resource_organic_unique: [10, 50], domain_organic_subdomains: [10, 50], domain_organic_organic: [40, 200], domain_ranks: [10, 50], domain_domains: [80, 400], resource_rank_history: [10, null] } as const;
export type SemrushReport = keyof typeof PRICE;
export const SEMRUSH_REPORTS = Object.keys(PRICE) as SemrushReport[];
/** The highest possible cost. Unknown reports and unlimited requests have none, so they are refused. */
export function semrushMaximum(report: string, params: Record<string, unknown>): number {
  const price = PRICE[report as SemrushReport]; const rows = report === 'domain_rank' ? 1 : Number(params.display_limit);
  if (!price) throw new SemrushBudgetError(`no verified price for ${report}`, 'The cost of this Semrush request is not known, so it was not sent.');
  const each = price[params.display_date === undefined ? 0 : 1]; if (each === null) throw new SemrushBudgetError(`no past price for ${report}`, 'This Semrush report is only available with the latest data.');
  if (!Number.isInteger(rows) || rows < 1 || rows > 100) throw new SemrushBudgetError(`no row limit for ${report}`, 'The cost of this Semrush request is not limited, so it was not sent.');
  return each * rows;
}
export const semrushFingerprint = (report: string, params: Record<string, unknown>) => createHash('sha256').update(JSON.stringify([report, Object.entries(params).map(([name, value]) => [name, JSON.stringify(value)]).sort(([a], [b]) => a.localeCompare(b))])).digest('hex').slice(0, 32);

const FLAGS = ['SEMRUSH_LIVE_RETRIEVAL_ENABLED', 'SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED', 'SEMRUSH_METERED_REQUESTS_ENABLED', 'SEMRUSH_METERED_REQUESTS_AUTHORIZED'];
/** Every switch is on, there is a key, a budget and a place to keep it. */
export const semrushPaidRequestsEnabled = () => FLAGS.every(name => process.env[name]?.trim() === 'true') && Boolean(process.env.SEMRUSH_API_KEY?.trim());
export function assertSemrushRequestAllowed(report: string, params: Record<string, unknown>): number {
  if (!semrushPaidRequestsEnabled()) throw new SemrushBudgetError('switched off', 'Paid Semrush requests are switched off.');
  const key = semrushKeyProblem(); if (key) throw new SemrushBudgetError('not the approved key', key);
  const maximum = semrushMaximum(report, params); const limits = semrushLimits();
  if (!limits.monthly || !limits.daily) throw new SemrushBudgetError('no unit limit configured', 'No Semrush unit budget is authorized for this dashboard.');
  if (maximum > limits.perRequest) throw new SemrushBudgetError(`limit per request: ${maximum} > ${limits.perRequest}`, `This request could cost ${maximum} Semrush units, more than the ${limits.perRequest} allowed for one request.`);
  if (!sharedStoreEnabled()) throw new SemrushBudgetError('shared budget storage is not available');
  return maximum;
}

/** The units left, as an administrator confirmed them and as the answers since then changed them. */
export const semrushExpectedBalance = async (): Promise<number> => expectedBalance(await semrushLedger.read(), fail);
export const semrushBalanceStatus = async (): Promise<BalanceStatus> => balanceStatus(await semrushLedger.read());
export async function confirmSemrushBalance(input: BalanceInput): Promise<BalanceStatus> {
  return balanceStatus((await semrushLedger.change(ledger => { const value = confirmBalance(ledger, input, fail); return { value, result: value }; }))!);
}
