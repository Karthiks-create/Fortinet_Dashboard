import fs from 'node:fs/promises';
import path from 'node:path';
import { dataPath } from './persistent-data';

export const SEMRUSH_ADDITIONAL_BUDGET = 2000;
export const semrushLedgerPath = dataPath('fortinet', 'semrush', 'usage-ledger.json');

export type UsageRecord = { capturedAt: string; report: string; requestedMaxUnits: number; actualUnits: number | null; remainingBalance: number | null; status: 'success' | 'error' };
export type BudgetAuthorization = { authorizedAt: string; units: number; observedBalance: number | null; scope: string };
export type BudgetLedger = { status: 'stopped' | 'enabled'; startingBalance: number | null; authorizedAdditionalUnits: number; confirmedConsumedUnits: number; records: UsageRecord[]; authorizationHistory?: BudgetAuthorization[] };

// This protects concurrent requests within one Node.js process. A persistent
// ledger/database is intentionally not introduced; Vercel instances must keep
// live retrieval disabled unless the caller explicitly authorizes each request.
let reservedUnits = 0;

export async function readSemrushLedger(): Promise<BudgetLedger> {
  try {
    return JSON.parse(await fs.readFile(semrushLedgerPath, 'utf8')) as BudgetLedger;
  } catch (error: any) {
    if (error?.code !== 'ENOENT') throw error;
    return { status: 'stopped', startingBalance: null, authorizedAdditionalUnits: SEMRUSH_ADDITIONAL_BUDGET, confirmedConsumedUnits: 0, records: [] };
  }
}

export function meteredRequestsEnabled(env: Partial<NodeJS.ProcessEnv> = process.env) {
  return env.SEMRUSH_METERED_REQUESTS_ENABLED === 'true' && env.SEMRUSH_METERED_REQUESTS_AUTHORIZED === 'true';
}

export function assertMeteredRequestAllowed(input: { report: string; expectedMaxUnits?: number; bounded?: boolean }, env: Partial<NodeJS.ProcessEnv> = process.env) {
  // The unit ledger is a local file: serverless instances could not see each other's consumption.
  if (env.VERCEL) throw new Error('Metered Semrush requests are not available on serverless hosting.');
  if (!meteredRequestsEnabled(env)) throw new Error(`Metered Semrush requests are disabled for ${input.report}. Set both explicit authorization flags only after reviewing the provider cost.`);
  if (!input.bounded || !Number.isFinite(input.expectedMaxUnits)) throw new Error(`Semrush request ${input.report} has no conservative bounded cost; authorization is required before execution.`);
  if (input.expectedMaxUnits! > SEMRUSH_ADDITIONAL_BUDGET) throw new Error(`Semrush request ${input.report} exceeds the configured additional budget.`);
}

export function assertCumulativeBudgetAllowed(input: { report: string; expectedMaxUnits: number }, ledger: BudgetLedger) {
  if (ledger.status !== 'enabled') throw new Error(`Semrush budget ledger is stopped for ${input.report}.`);
  const remaining = Math.max(0, ledger.authorizedAdditionalUnits - ledger.confirmedConsumedUnits);
  if (input.expectedMaxUnits > remaining) throw new Error(`Semrush request ${input.report} requires ${input.expectedMaxUnits} units but only ${remaining} authorized units remain.`);
}

export function reserveSemrushBudget(input: { report: string; expectedMaxUnits: number }, ledger: BudgetLedger) {
  assertCumulativeBudgetAllowed(input, ledger);
  const remaining = Math.max(0, ledger.authorizedAdditionalUnits - ledger.confirmedConsumedUnits - reservedUnits);
  if (input.expectedMaxUnits > remaining) throw new Error(`Semrush request ${input.report} requires ${input.expectedMaxUnits} units but only ${remaining} authorized units remain after active requests.`);
  reservedUnits += input.expectedMaxUnits;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    reservedUnits = Math.max(0, reservedUnits - input.expectedMaxUnits);
  };
}

export async function authorizeSemrushBudget(input: { units: number; observedBalance?: number | null; scope: string }) {
  if (!Number.isInteger(input.units) || input.units < 1 || input.units > SEMRUSH_ADDITIONAL_BUDGET) throw new Error(`Semrush authorization must be between 1 and ${SEMRUSH_ADDITIONAL_BUDGET} units.`);
  const ledger = await readSemrushLedger();
  const authorizationHistory = [...(ledger.authorizationHistory ?? []), { authorizedAt: new Date().toISOString(), units: input.units, observedBalance: input.observedBalance ?? null, scope: input.scope }];
  const cap = Math.max(ledger.authorizedAdditionalUnits, ledger.confirmedConsumedUnits) + input.units;
  const updated: BudgetLedger = { ...ledger, status: 'enabled', authorizedAdditionalUnits: cap, authorizationHistory };
  await fs.mkdir(path.dirname(semrushLedgerPath), { recursive: true });
  await fs.writeFile(semrushLedgerPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  return updated;
}

export async function recordSemrushUsage(record: UsageRecord) {
  const ledger = await readSemrushLedger();
  ledger.records.push(record);
  if (record.actualUnits !== null) ledger.confirmedConsumedUnits += record.actualUnits;
  await fs.mkdir(path.dirname(semrushLedgerPath), { recursive: true });
  await fs.writeFile(semrushLedgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
}
