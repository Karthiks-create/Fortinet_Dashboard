import fs from 'node:fs/promises';
import path from 'node:path';
import { BudgetBlockedError, guardPath, ledgerPath, readLedger } from './anthropic-budget';
import { authConfigured } from './auth';
import { dataDirectory } from './persistent-data';
import { redis, serverless, sharedStoreEnabled, sharedStoreMissing } from './shared-store';
import { serverStopping } from './shutdown';
import { ahrefsPaidRequestsEnabled, aiAccessAuthorized, ga4Configured } from './provider-access';

const set = (name: string) => Boolean(process.env[name]?.trim());
const placeholder = (name: string) => /^replace-with/i.test(process.env[name] ?? '');

async function storageAvailable() {
  if (sharedStoreMissing()) return false;
  if (sharedStoreEnabled()) return redis(['PING']).then(reply => reply === 'PONG', () => false);
  const directory = dataDirectory();
  try { await fs.access(directory, fs.constants.R_OK | fs.constants.W_OK); return (await fs.stat(directory)).isDirectory(); } catch { return false; }
}
const requiredConfiguration = () => ['GSC_SITE_URL', 'GOOGLE_SERVICE_ACCOUNT_EMAIL', 'GOOGLE_PRIVATE_KEY', 'ANTHROPIC_API_KEY'].filter(name => !set(name))
  .concat(authConfigured() && !placeholder('DEMO_SHARED_PASSWORD') && !placeholder('AUTH_SESSION_SECRET') ? [] : ['DEMO_SHARED_PASSWORD / AUTH_SESSION_SECRET']);

export type HealthCheck = 'ok' | 'unavailable';
export type Health = { status: 'ok' | 'unavailable'; checks: { application: HealthCheck; storage: HealthCheck; ledger: HealthCheck; configuration: HealthCheck } };

/** Public result: only whether each part works, never why, where or how much. */
export async function healthStatus(): Promise<Health> {
  const word = (ok: boolean): HealthCheck => ok ? 'ok' : 'unavailable';
  const ledger = await readLedger().then(() => true, () => false);
  const checks = { application: word(!serverStopping()), storage: word(await storageAvailable()), ledger: word(ledger), configuration: word(requiredConfiguration().length === 0) };
  return { status: word(Object.values(checks).every(value => value === 'ok')), checks };
}

/** Detailed result for the operator (npm run production:check and the server log); names settings, never their values. */
export async function productionProblems(): Promise<{ blocking: string[]; advisory: string[] }> {
  const blocking: string[] = []; const advisory: string[] = [];
  const shared = sharedStoreEnabled() || serverless();
  const directory = dataDirectory();
  const inApplication = (target: string) => { const relative = path.relative(process.cwd(), target); return !relative.startsWith('..') && !path.isAbsolute(relative); };
  if (!await storageAvailable()) blocking.push(shared ? (sharedStoreMissing() ? 'Shared storage is not connected (KV_REST_API_URL, KV_REST_API_TOKEN).' : 'Shared storage does not answer.') : `The data directory is missing or not writable: ${directory}`);
  if (!shared && inApplication(directory)) blocking.push('APP_DATA_DIR must point outside the application folder, so that a deployment cannot remove the data.');
  if (!shared && (inApplication(ledgerPath()) || inApplication(guardPath()))) blocking.push('The spend ledger and its guard must be outside the application folder: remove ANTHROPIC_BUDGET_LEDGER_PATH, or give an absolute path.');
  try { await readLedger(); } catch (error) { blocking.push(`Claude spend ledger: ${error instanceof BudgetBlockedError ? error.reason : 'unavailable'}`); }
  for (const name of requiredConfiguration()) blocking.push(`Not configured: ${name}`);
  if (!shared && process.env.TRUST_PROXY !== 'true') blocking.push('TRUST_PROXY=true is required behind Nginx; otherwise all users share one sign-in limit.');
  if (process.env.AI_FALLBACK_ENABLED === 'true') blocking.push('AI_FALLBACK_ENABLED must stay false.');
  if (process.env.AI_CLIENT_DATA_AUTHORIZED !== 'true') advisory.push('AI_CLIENT_DATA_AUTHORIZED is not true: Ask AI stays off until the client data approval is recorded.');
  if (!shared && !process.env.ANTHROPIC_LEDGER_GUARD_PATH) advisory.push(`ANTHROPIC_LEDGER_GUARD_PATH is not set; the guard file is ${guardPath()}. Keep it out of backups.`);
  if (process.env.ANTHROPIC_TESTING_CAP_USD) advisory.push('ANTHROPIC_TESTING_CAP_USD is set: Ask AI stops at the testing cap, below the full budget.');
  if (process.env.GA4_REPORTS_ENABLED === 'true' && !ga4Configured()) advisory.push('GA4_REPORTS_ENABLED is true but the GA4 connection is incomplete: GA4 reports stay hidden.');
  if (process.env.AHREFS_REPORTS_ENABLED === 'true' && process.env.AHREFS_DISPLAY_AUTHORIZED !== 'true') advisory.push('AHREFS_REPORTS_ENABLED is true without AHREFS_DISPLAY_AUTHORIZED: Ahrefs reports stay hidden until Ahrefs has permitted showing its data.');
  if (process.env.AHREFS_SYNTHETIC_DATA === 'true') (serverless() ? advisory : blocking).push(serverless() ? 'AHREFS_SYNTHETIC_DATA is set. It has no effect on this hosting; remove it.' : 'AHREFS_SYNTHETIC_DATA must not be set in production: the Ahrefs reports would show invented figures.');
  if (ahrefsPaidRequestsEnabled() && !shared) advisory.push('Paid Ahrefs requests are enabled without shared storage: every one of them will be refused.');
  if (aiAccessAuthorized('ga4') || aiAccessAuthorized('ahrefs')) advisory.push('Ask AI may send summaries of GA4 or Ahrefs data to Claude. Keep this on only while the client’s authorization and the published privacy policy cover it.');
  return { blocking, advisory };
}
