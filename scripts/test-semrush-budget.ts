import { assertMeteredRequestAllowed, meteredRequestsEnabled, SEMRUSH_ADDITIONAL_BUDGET } from '../lib/semrush-budget';

function main() {
  const disabled = !meteredRequestsEnabled({ SEMRUSH_METERED_REQUESTS_ENABLED: 'false', SEMRUSH_METERED_REQUESTS_AUTHORIZED: 'false' });
  let blocked = false;
  try { assertMeteredRequestAllowed({ report: 'synthetic', expectedMaxUnits: 10, bounded: true }, { SEMRUSH_METERED_REQUESTS_ENABLED: 'false', SEMRUSH_METERED_REQUESTS_AUTHORIZED: 'false' }); } catch { blocked = true; }
  let unbounded = false;
  try { assertMeteredRequestAllowed({ report: 'synthetic', expectedMaxUnits: 10, bounded: false }, { SEMRUSH_METERED_REQUESTS_ENABLED: 'true', SEMRUSH_METERED_REQUESTS_AUTHORIZED: 'true' }); } catch { unbounded = true; }
  console.log(JSON.stringify({ passed: disabled && blocked && unbounded, defaultStopped: disabled, unboundedBlocked: unbounded, configuredBudget: SEMRUSH_ADDITIONAL_BUDGET }));
  if (!(disabled && blocked && unbounded)) process.exitCode = 1;
}
main();
