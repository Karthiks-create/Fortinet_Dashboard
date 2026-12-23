/** Checks the production configuration before starting the server. Contacts no service and prints no secrets. */
import dotenv from 'dotenv';
import { productionProblems } from '../lib/production-checks';

async function main() {
  dotenv.config({ path: process.env.APP_ENV_FILE || ['.env.production.local', '.env.local'] });
  Object.assign(process.env, { NODE_ENV: 'production' });
  const { blocking, advisory } = await productionProblems();
  for (const item of blocking) console.log(`BLOCKING  ${item}`);
  for (const item of advisory) console.log(`NOTE      ${item}`);
  console.log(blocking.length ? `\nNot ready: ${blocking.length} blocking item(s).` : '\nReady to start.');
  process.exitCode = blocking.length ? 1 : 0;
}
main().catch(() => { console.error('The check could not be completed.'); process.exit(1); });
