import fs from 'node:fs/promises';
import path from 'node:path';

export const SEMRUSH_ADDITIONAL_BUDGET = 2000;
export const semrushLedgerPath = path.join(process.cwd(), 'data', 'fortinet', 'semrush', 'usage-ledger.json');

export type UsageRecord = { capturedAt: string; report: string; requestedMaxUnits: number; actualUnits: number | null; remainingBalance: number | null; status: 'success' | 'error' };
export type BudgetLedger = { status: 'stopped' | 'enabled'; startingBalance: number | null; authorizedAdditionalUnits: number; confirmedConsumedUnits: number; records: UsageRecord[] };

export function meteredRequestsEnabled(env: Partial<NodeJS.ProcessEnv> = process.env) {
  return env.SEMRUSH_METERED_REQUESTS_ENABLED === 'true' && env.SEMRUSH_METERED_REQUESTS_AUTHORIZED === 'true';
}

export function assertMeteredRequestAllowed(input: { report: string; expectedMaxUnits?: number; bounded?: boolean }, env: Partial<NodeJS.ProcessEnv> = process.env) {
  if (!meteredRequestsEnabled(env)) throw new Error(`Metered Semrush requests are disabled for ${input.report}. Set both explicit authorization flags only after reviewing the provider cost.`);
  if (!input.bounded || !Number.isFinite(input.expectedMaxUnits)) throw new Error(`Semrush request ${input.report} has no conservative bounded cost; authorization is required before execution.`);
  if (input.expectedMaxUnits! > SEMRUSH_ADDITIONAL_BUDGET) throw new Error(`Semrush request ${input.report} exceeds the configured additional budget.`);
}

export async function recordSemrushUsage(record: UsageRecord) {
  let ledger: BudgetLedger = { status: 'stopped', startingBalance: null, authorizedAdditionalUnits: SEMRUSH_ADDITIONAL_BUDGET, confirmedConsumedUnits: 0, records: [] };
  try { ledger = JSON.parse(await fs.readFile(semrushLedgerPath, 'utf8')) as BudgetLedger; } catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
  ledger.records.push(record);
  if (record.actualUnits !== null) ledger.confirmedConsumedUnits += record.actualUnits;
  await fs.mkdir(path.dirname(semrushLedgerPath), { recursive: true });
  await fs.writeFile(semrushLedgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
}
