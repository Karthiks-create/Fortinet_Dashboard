/** Claude spend ledger administration. Contacts no service, except the shared storage when --shared is given. See DEPLOYMENT_VERCEL.md and DEPLOYMENT_VPS.md. */
import dotenv from 'dotenv';
import { BudgetBlockedError, ledgerPath, readLedger } from '../lib/anthropic-budget';
import { sharedStoreEnabled, SharedStoreError } from '../lib/shared-store';
import { backupLedger, describeLedger, initializeLedger, migrateLedger, moveLedgerToShared, restoreLedger, sealLedger } from '../lib/ledger-admin';

const HELP = `npm run ledger -- <command>
  status                                                  show the recorded spend and whether paid requests are possible
  seal                                                    prepare the existing ledger for production (keeps every record)
  migrate --from <file>                                   copy a ledger to a new server or data folder (keeps every record)
  init --already-spent-usd <amount>                       create the first ledger; type 0 only if nothing was ever spent
  backup --to <folder>                                    write a verified copy
  restore --from <file> --confirmed-spend-usd <amount>    put a backup in place; spend shown in the Anthropic Console

With --shared, status, init, backup and restore use the shared storage (Vercel), and:
  --shared move --confirmed-spend-usd <amount>            move this computer's ledger there (keeps every record, closes the local one)`;

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`); const value = index > 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith('--')) throw new Error(`--${name} is required.\n\n${HELP}`);
  return value;
}

async function main() {
  // Rules and paths as in production.
  const shared = process.argv.includes('--shared');
  if (shared) process.argv.splice(process.argv.indexOf('--shared'), 1);
  dotenv.config({ path: process.env.APP_ENV_FILE || [...(shared ? ['.env.shared.local'] : []), '.env.production.local', '.env.local'], quiet: true } as dotenv.DotenvConfigOptions);
  delete process.env.VERCEL; delete process.env.SHARED_STORAGE;
  Object.assign(process.env, { NODE_ENV: 'production', ...(shared ? { SHARED_STORAGE: 'redis' } : {}) });
  if (shared && !sharedStoreEnabled()) throw new Error('Shared storage is not connected: put KV_REST_API_URL and KV_REST_API_TOKEN in .env.shared.local.');
  switch (process.argv[2]) {
    case 'status': console.log(`${describeLedger(await readLedger())}\nState: ready`); break;
    case 'seal': console.log(`Prepared for production; all records kept.\n${describeLedger(await sealLedger())}`); break;
    case 'migrate': console.log(`Copied; all records kept. Stop using the old copy.\n${describeLedger(await migrateLedger(option('from')))}`); break;
    case 'move': {
      const result = await moveLedgerToShared(ledgerPath(), Number(option('confirmed-spend-usd')));
      console.log(`Moved; all records kept.${result.addedUsd > 0 ? ` $${result.addedUsd.toFixed(6)} shown in the Anthropic Console was added.` : ''}\nThe local ledger is closed. Copy kept: ${result.copy}\n${describeLedger(result.ledger)}`); break;
    }
    case 'init': console.log(`Created.\n${describeLedger(await initializeLedger(Number(option('already-spent-usd'))))}`); break;
    case 'backup': { const { file } = await backupLedger(option('to')); console.log(`Backup verified: ${file}`); break; }
    case 'restore': {
      const result = await restoreLedger(option('from'), Number(option('confirmed-spend-usd')));
      console.log(`Restored.${result.addedUsd > 0 ? ` $${result.addedUsd.toFixed(6)} spent after this backup was added back.` : ''}${result.replaced ? `\nPrevious file kept: ${result.replaced}` : ''}\n${describeLedger(result.ledger)}`); break;
    }
    default: console.log(HELP); process.exitCode = process.argv[2] ? 1 : 0;
  }
}
main().catch(error => { console.error(error instanceof BudgetBlockedError ? `Paid requests are blocked: ${error.reason}` : error instanceof SharedStoreError ? `Shared storage: ${error.reason}` : error instanceof Error ? error.message : error); process.exit(1); });
