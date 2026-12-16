import assert from 'node:assert/strict';
import { planLiveSemrushTest, retrieveLiveSemrushBundle, SemrushLiveError } from '../lib/semrush-live-service';
import { SemrushMcpError } from '../lib/semrush-mcp';
import type { BudgetLedger } from '../lib/semrush-budget';

const enabledEnv = {
  SEMRUSH_LIVE_RETRIEVAL_ENABLED: 'true',
  SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED: 'true',
  SEMRUSH_METERED_REQUESTS_ENABLED: 'true',
  SEMRUSH_METERED_REQUESTS_AUTHORIZED: 'true',
};

const enabledLedger: BudgetLedger = {
  status: 'enabled', startingBalance: 1000, authorizedAdditionalUnits: 2000, confirmedConsumedUnits: 0, records: [],
};

async function main() {
  const plan = planLiveSemrushTest();
  assert.equal(plan.estimatedMaxUnits, 60);
  assert.equal(plan.requests[0].estimatedMaxUnits, 10);
  assert.equal(plan.requests[1].estimatedMaxUnits, 50);
  assert.equal('display_date' in plan.requests[0].parameters, false);
  assert.equal('display_date' in plan.requests[1].parameters, false);
  assert.equal((plan.requests[0].parameters.export_columns as string[]).includes('date'), false);
  assert.equal(plan.desktopScope, 'not-supported-by-selected-mcp-reports');

  await assert.rejects(
    () => retrieveLiveSemrushBundle([{ report: 'domain_rank', mode: 'current', reportingPeriod: '2026-11' }]),
    (error: unknown) => error instanceof SemrushLiveError && error.kind === 'validation',
  );
  await assert.rejects(
    () => retrieveLiveSemrushBundle([{ report: 'domain_rank', mode: 'historical' }]),
    (error: unknown) => error instanceof SemrushLiveError && error.kind === 'validation',
  );

  let calls = 0;
  const requests: Array<{ report: string; params: Record<string, unknown>; options: Record<string, unknown> }> = [];
  const executeReport = async (report: string, params: Record<string, unknown>, options: Record<string, unknown>) => {
    calls += 1;
    requests.push({ report, params, options });
    if (report === 'domain_rank') return { content: [{ type: 'text', text: 'domain,rank,organic_keywords,organic_traffic\nfortinet.com,12,202985,941650' }] };
    return Array.from({ length: 5 }, (_, index) => ({ keyword: `keyword-${index + 1}`, position: index + 1, url: `https://www.fortinet.com/page-${index + 1}` }));
  };

  const input = [
    { report: 'domain_rank' as const, mode: 'current' as const, confirm: true },
    { report: 'resource_organic' as const, mode: 'current' as const, limit: 5, confirm: true },
  ];
  const first = await retrieveLiveSemrushBundle(input, { env: enabledEnv, ledger: enabledLedger, executeReport, now: () => new Date('2026-12-16T05:40:00.000Z') });
  assert.equal(first.estimatedMaxUnits, 60);
  assert.equal(first.results[0].rows.length, 1);
  assert.equal(first.results[1].rows.length, 5);
  assert.equal(requests[0].params.display_date, undefined);
  assert.equal(requests[1].params.display_limit, 5);
  assert.equal(calls, 2);

  const cached = await retrieveLiveSemrushBundle(input, { env: enabledEnv, ledger: enabledLedger, executeReport });
  assert.equal(cached.cached, true);
  assert.equal(calls, 2);

  await assert.rejects(
    () => retrieveLiveSemrushBundle([{ report: 'domain_rank', mode: 'current', target: 'disabled.example', confirm: true }], { executeReport }),
    (error: unknown) => error instanceof SemrushLiveError && error.kind === 'disabled',
  );
  await assert.rejects(
    () => retrieveLiveSemrushBundle([{ report: 'resource_organic', mode: 'current', limit: 1, confirm: true }], { env: enabledEnv, ledger: { ...enabledLedger, status: 'stopped' }, executeReport }),
    (error: unknown) => error instanceof Error && /stopped/i.test(error.message),
  );
  await assert.rejects(
    () => retrieveLiveSemrushBundle([{ report: 'domain_rank', mode: 'current', target: 'forbidden.example', confirm: true }], { env: enabledEnv, ledger: enabledLedger, executeReport: async () => { throw new Error('HTTP 403 Forbidden'); } }),
    (error: unknown) => error instanceof SemrushLiveError && error.kind === 'permission',
  );
  await assert.rejects(
    () => retrieveLiveSemrushBundle([{ report: 'domain_rank', mode: 'current', target: 'validation.example', confirm: true }], { env: enabledEnv, ledger: enabledLedger, executeReport: async () => { throw new SemrushMcpError('provider validation failed', { mcpCode: 'validation_failed', providerMessage: "parameter 'export_columns[16]' is invalid", billingStatus: 'unknown' }); } }),
    (error: unknown) => error instanceof SemrushLiveError && error.kind === 'provider' && error.details.mcpCode === 'validation_failed' && error.details.providerMessage?.includes('export_columns[16]') && error.details.billingStatus === 'unknown',
  );

  let releaseConcurrent: (() => void) | undefined;
  const slowExecuteReport = async () => {
    await new Promise<void>(resolve => { releaseConcurrent = resolve; });
    return [{ domain: 'fortinet.com', rank: 12, organic_keywords: 202985, organic_traffic: 941650 }];
  };
  const concurrentLedger: BudgetLedger = { ...enabledLedger, authorizedAdditionalUnits: 10 };
  const firstConcurrent = retrieveLiveSemrushBundle([{ report: 'domain_rank', mode: 'current', target: 'concurrent-a.example', confirm: true }], { env: enabledEnv, ledger: concurrentLedger, executeReport: slowExecuteReport });
  await new Promise(resolve => setTimeout(resolve, 10));
  await assert.rejects(
    () => retrieveLiveSemrushBundle([{ report: 'domain_rank', mode: 'current', target: 'concurrent-b.example', confirm: true }], { env: enabledEnv, ledger: concurrentLedger, executeReport: slowExecuteReport }),
    (error: unknown) => error instanceof SemrushLiveError && error.kind === 'budget' && /active requests/i.test(error.message),
  );
  releaseConcurrent?.();
  await firstConcurrent;

  console.log(JSON.stringify({ passed: true, proposedCost: plan.estimatedMaxUnits, providerCallsBeforeAndAfterCache: calls, currentDateParametersValidated: true, schemaParametersValidated: true, providerDiagnosticsCovered: true, budgetAndPermissionErrorsCovered: true, concurrentBudgetReservationCovered: true }));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Semrush live service test failed.'); process.exitCode = 1; });
