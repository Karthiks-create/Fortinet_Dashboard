import fs from 'node:fs/promises';
import path from 'node:path';
import { semrushLedgerPath, type BudgetLedger, type UsageRecord } from '../lib/semrush-budget';

async function main() {
  const directory = path.join(process.cwd(), 'data', 'fortinet', 'semrush', 'diagnostics');
  const files = (await fs.readdir(directory)).filter(name => /^2026-12-12T09-14-.*\.json$/.test(name)).sort();
  const records: UsageRecord[] = [];
  for (const file of files) {
    const diagnostic = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8')) as Record<string, any>;
    const usage = diagnostic.payload?.structuredContent?.metadata?.usage ?? {};
    const error = diagnostic.payload?.error;
    records.push({ capturedAt: diagnostic.capturedAt, report: diagnostic.report, requestedMaxUnits: diagnostic.request?.display_limit ? Number(diagnostic.request.display_limit) : 0, actualUnits: typeof usage.api_units === 'number' ? usage.api_units : null, remainingBalance: typeof usage.api_units_left === 'number' ? usage.api_units_left : null, status: error ? 'error' : 'success' });
  }
  const ledger: BudgetLedger = { status: 'stopped', startingBalance: 14910, authorizedAdditionalUnits: 2000, confirmedConsumedUnits: records.reduce((sum, record) => sum + (record.actualUnits ?? 0), 0), records };
  await fs.mkdir(path.dirname(semrushLedgerPath), { recursive: true });
  await fs.writeFile(semrushLedgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ status: ledger.status, records: records.length, confirmedConsumedUnits: ledger.confirmedConsumedUnits, finalConfirmedBalance: ledger.startingBalance! - ledger.confirmedConsumedUnits, path: semrushLedgerPath }));
}
void main().catch(error => { console.error(error instanceof Error ? error.message : 'Ledger rebuild failed'); process.exitCode = 1; });
