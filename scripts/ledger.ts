/** Claude spend ledger administration. Never contacts any service. See DEPLOYMENT_VPS.md. */
import dotenv from 'dotenv';
import { BudgetBlockedError, readLedger } from '../lib/anthropic-budget';
import { backupLedger, describeLedger, initializeLedger, migrateLedger, restoreLedger, sealLedger } from '../lib/ledger-admin';

const HELP = `npm run ledger -- <command>
  status                                                  show the recorded spend and whether paid requests are possible
  seal                                                    prepare the existing ledger for production (keeps every record)
  migrate --from <file>                                   copy a ledger to a new server or data folder (keeps every record)
  init --already-spent-usd <amount>                       create the first ledger; type 0 only if nothing was ever spent
  backup --to <folder>                                    write a verified copy
  restore --from <file> --confirmed-spend-usd <amount>    put a backup in place; spend shown in the Anthropic Console`;

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`); const value = index > 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith('--')) throw new Error(`--${name} is required.\n\n${HELP}`);
  return value;
}

async function main() {
  // Rules and paths as in production.
  dotenv.config({ path: process.env.APP_ENV_FILE || ['.env.production.local', '.env.local'] });
  Object.assign(process.env, { NODE_ENV: 'production' });
  switch (process.argv[2]) {
    case 'status': console.log(`${describeLedger(await readLedger())}\nState: ready`); break;
    case 'seal': console.log(`Prepared for production; all records kept.\n${describeLedger(await sealLedger())}`); break;
    case 'migrate': console.log(`Copied; all records kept. Stop using the old copy.\n${describeLedger(await migrateLedger(option('from')))}`); break;
    case 'init': console.log(`Created.\n${describeLedger(await initializeLedger(Number(option('already-spent-usd'))))}`); break;
    case 'backup': { const { file } = await backupLedger(option('to')); console.log(`Backup verified: ${file}`); break; }
    case 'restore': {
      const result = await restoreLedger(option('from'), Number(option('confirmed-spend-usd')));
      console.log(`Restored.${result.addedUsd > 0 ? ` $${result.addedUsd.toFixed(6)} spent after this backup was added back.` : ''}${result.replaced ? `\nPrevious file kept: ${result.replaced}` : ''}\n${describeLedger(result.ledger)}`); break;
    }
    default: console.log(HELP); process.exitCode = process.argv[2] ? 1 : 0;
  }
}
main().catch(error => { console.error(error instanceof BudgetBlockedError ? `Paid requests are blocked: ${error.reason}` : error instanceof Error ? error.message : error); process.exit(1); });
