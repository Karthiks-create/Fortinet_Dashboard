import { sharedKey } from '../shared-store';
import { createUnitLedger, unitLimit, UnitBudgetError, type ReserveInput, type UnitLedger } from '../unit-ledger';
import { AhrefsCostError } from './catalog';

/**
 * Unit budget for paid Ahrefs requests, in the shared store (rules: lib/unit-ledger.ts).
 * Ahrefs counts use per key and resets it on the first day of the month, UTC. If its counter is higher
 * than the ledger, the higher figure applies.
 */
export { unitMonth, unitsUsed, type EntryStatus, type LedgerEntry, type Outcome, type ReserveInput } from '../unit-ledger';
export type AhrefsLedger = UnitLedger;
export class AhrefsBudgetError extends UnitBudgetError {
  constructor(reason: string, message = 'No further paid Ahrefs requests can be made at the moment.') { super(reason, message); this.name = 'AhrefsBudgetError'; }
}
export const monthlyCeiling = () => unitLimit('AHREFS_MONTHLY_UNIT_LIMIT', 10_000);
/** The largest planned request: 100 keywords or pages at 24 units each. */
export const requestCeiling = () => unitLimit('AHREFS_MAX_UNITS_PER_REQUEST', 2_400);
export const interactionCeiling = () => unitLimit('AHREFS_MAX_UNITS_PER_INTERACTION', 300);
export const ledgerKey = () => sharedKey('ahrefs', 'ledger');
const ledger = createUnitLedger({ provider: 'Ahrefs', key: ledgerKey, initCommand: 'npm run ahrefs -- ledger init', limits: () => ({ monthly: monthlyCeiling(), perRequest: requestCeiling(), perInteraction: interactionCeiling() }), error: AhrefsBudgetError });

export const { parse: parseLedger, read: readAhrefsLedger, settle: settleUnits, init: initLedger, resume: resumeAhrefsLedger } = ledger;
export async function reserveUnits(input: ReserveInput) {
  if (!Number.isInteger(input.maximum) || input.maximum < 1) throw new AhrefsCostError('invalid maximum');
  return ledger.reserve(input);
}
