import dotenv from 'dotenv';
import { authorizeSemrushBudget, readSemrushLedger } from '../lib/semrush-budget';
import { planLiveSemrushTest, retrieveLiveSemrushBundle, SemrushLiveError } from '../lib/semrush-live-service';

dotenv.config({ path: '.env.local' });

const domain = process.env.SEMRUSH_DOMAIN ?? 'fortinet.com';
const database = process.env.SEMRUSH_DATABASE ?? 'us';
const command = process.argv[2] ?? 'plan';
const confirmed = process.argv.includes('--confirm');

async function outputPlan() {
  const ledger = await readSemrushLedger();
  return {
    current: planLiveSemrushTest(),
    ledger,
    commands: {
      authorizeDomainRank: 'npm run semrush:live -- authorize domain-rank --observed-balance 1170',
      runDomainRank: '$env:SEMRUSH_LIVE_RETRIEVAL_ENABLED="true"; $env:SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED="true"; $env:SEMRUSH_METERED_REQUESTS_ENABLED="true"; $env:SEMRUSH_METERED_REQUESTS_AUTHORIZED="true"; npm run semrush:live -- domain-rank --confirm',
      authorizeOrganic: 'npm run semrush:live -- authorize resource-organic --observed-balance <verified-balance>',
      runOrganic: '$env:SEMRUSH_LIVE_RETRIEVAL_ENABLED="true"; $env:SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED="true"; $env:SEMRUSH_METERED_REQUESTS_ENABLED="true"; $env:SEMRUSH_METERED_REQUESTS_AUTHORIZED="true"; npm run semrush:live -- resource-organic --confirm',
    },
  };
}

async function main() {
  if (command === 'plan') {
    console.log(JSON.stringify(await outputPlan(), null, 2));
    return;
  }
  if (command === 'authorize') {
    const scope = process.argv[3];
    const units = scope === 'domain-rank' ? 10 : scope === 'resource-organic' ? 50 : 0;
    if (!units) throw new Error('Use authorize domain-rank or authorize resource-organic.');
    const balanceIndex = process.argv.indexOf('--observed-balance');
    const balanceValue = balanceIndex >= 0 ? Number(process.argv[balanceIndex + 1]) : null;
    if (balanceValue !== null && (!Number.isFinite(balanceValue) || balanceValue < 0)) throw new Error('Observed balance must be a non-negative number.');
    const ledger = await authorizeSemrushBudget({ units, observedBalance: balanceValue, scope });
    console.log(JSON.stringify({ authorized: true, scope, units, observedBalanceRecorded: balanceValue, ledgerStatus: ledger.status, confirmedConsumedUnits: ledger.confirmedConsumedUnits, authorizedAdditionalUnits: ledger.authorizedAdditionalUnits, previousRecordsPreserved: true }, null, 2));
    return;
  }
  if (!['domain-rank', 'resource-organic'].includes(command)) throw new Error('Use plan, authorize, domain-rank, or resource-organic.');
  if (!confirmed) throw new Error(`Refusing ${command} request. Review the estimate, then rerun with --confirm.`);
  const report = command === 'domain-rank' ? 'domain_rank' as const : 'resource_organic' as const;
  const limit = report === 'domain_rank' ? 1 : 5;
  const result = await retrieveLiveSemrushBundle([{ report, mode: 'current', target: domain, database, limit, confirm: true }], { persist: true });
  console.log(JSON.stringify({
    report,
    target: domain,
    database,
    mode: 'current',
    parameters: result.results[0]?.request,
    rows: result.results[0]?.rows,
    retrievedAt: result.retrievedAt,
    estimatedMaxUnits: result.estimatedMaxUnits,
    providerUsage: result.providerUsage ?? null,
    snapshot: result.snapshot ? { snapshotType: result.snapshot.snapshotType, reportingPeriod: result.snapshot.reportingPeriod, retrievedAt: result.snapshot.retrievedAt, rowCount: result.snapshot.rowCount, coverage: result.snapshot.coverage } : null,
    cached: result.cached,
    note: 'No retry was performed. Verify the provider consumption in the Semrush account UI before authorizing the next request.',
  }, null, 2));
}

void main().catch(error => {
  if (error instanceof SemrushLiveError) {
    const details = error.details;
    console.error(JSON.stringify({
      error: error.message,
      kind: error.kind,
      report: details.report ?? null,
      httpStatus: details.httpStatus ?? null,
      mcpErrorCode: details.mcpCode ?? null,
      providerMessage: details.providerMessage ?? null,
      failedParameters: details.parameters ?? null,
      billing: {
        status: details.billingStatus,
        apiUnits: details.apiUnits ?? null,
        apiUnitsLeft: details.apiUnitsLeft ?? null,
        informationReturned: details.billingStatus === 'reported',
      },
    }, null, 2));
  } else {
    console.error(error instanceof Error ? error.message : 'Semrush live test failed.');
  }
  process.exitCode = 1;
});
