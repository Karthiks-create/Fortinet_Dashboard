/** Ahrefs administration. No command makes a paid request. */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import { initLedger, monthlyCeiling, readAhrefsLedger, unitsUsed, type LedgerEntry } from '../lib/ahrefs/budget';
import { requestFingerprint, type Params } from '../lib/ahrefs/catalog';
import { readDatasets, uploadDatasets } from '../lib/ahrefs/datasets';
import { retrieveCompetition } from '../lib/ahrefs/competition';
import { sharedStoreEnabled } from '../lib/shared-store';

const HELP = `npm run ahrefs -- <command>
  datasets verify      check the stored files against their checksums (reads local files only)
  datasets upload      copy the verified files to shared storage, for a hosted server
  competition store <dates>   retrieve the competitors of the tracked keywords for these days (free of charge) and add them to the files
  ledger status        show the units used this month
  ledger init          create the unit ledger in shared storage and book the requests already made; safe to repeat

"upload", "status" and "init" use the shared storage named in .env.shared.local or .env.local.`;

/** Rank Tracker is free of charge but limited to 30 requests a minute, so the days are retrieved one after the other. */
async function storeCompetition(dates: string[]) {
  if (!dates.length || dates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date))) throw new Error('Give the days: npm run ahrefs -- competition store 2026-11-30 2026-12-28');
  const directory = path.join('data', 'fortinet', 'ahrefs'); const inventoryFile = path.join(directory, 'inventory.json');
  for (const date of dates) for (const device of ['desktop', 'mobile'] as const) {
    const started = Date.now(); const { live: _live, retrievedAt, ...data } = await retrieveCompetition(device, date); const file = `rank-tracker/competition-${date}-${device}.json`;
    const body = Buffer.from(JSON.stringify({ meta: { source: 'Ahrefs Rank Tracker', report: 'Competitors for the tracked keywords', country: 'United States', device, date, retrievedAt, units: 0 }, data }, null, 1)); await fs.writeFile(path.join(directory, file), body);
    const inventory = JSON.parse(await fs.readFile(inventoryFile, 'utf8')) as { files: { file: string }[] };
    const entry = { file, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), source: 'Ahrefs Rank Tracker', report: 'Competitors for the tracked keywords', country: 'United States', device, date, period: 'single day', retrievedAt, units: 0 };
    inventory.files = [...inventory.files.filter(item => item.file !== file), entry].sort((a, b) => a.file.localeCompare(b.file)); await fs.writeFile(inventoryFile, `${JSON.stringify(inventory, null, 1)}\n`);
    console.log(`${date} ${device}: ${data.rows.length} websites, ${data.domains?.length ?? 0} leading websites, ${data.keywords?.length ?? 0} keywords with a competitor`);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 9_000 - (Date.now() - started))));
  }
}

/** The requests already made, from their own journal, as ledger entries with fixed ids. */
export function journalEntries(journal: { requests: { n: number; endpoint: string; params: Params; maximum: number; actual: number | null; state: string; sentAt: string }[] }): LedgerEntry[] {
  return journal.requests.filter(item => item.sentAt).map(item => ({ id: `verification-${item.sentAt.slice(0, 10)}-${item.n}`, fingerprint: requestFingerprint(item.endpoint, item.params), endpoint: item.endpoint, month: item.sentAt.slice(0, 7), reserved: item.maximum, ...(typeof item.actual === 'number' ? { actual: item.actual, status: 'settled' as const } : { actual: null, status: 'uncertain' as const }), createdAt: item.sentAt, settledAt: item.sentAt, note: 'API verification' }));
}

async function main() {
  dotenv.config({ path: ['.env.shared.local', '.env.local'], quiet: true } as dotenv.DotenvConfigOptions); delete process.env.VERCEL;
  const command = process.argv.slice(2, 4).join(' ');
  if (command === 'datasets verify') { delete process.env.SHARED_STORAGE; const { inventory, files } = await readDatasets(); console.log(`${files.size} files match their checksums. Units spent on them: ${inventory.spentUnits}.`); return; }
  if (command === 'competition store') { delete process.env.SHARED_STORAGE; await storeCompetition(process.argv.slice(4)); return; }
  if (!['datasets upload', 'ledger status', 'ledger init'].includes(command)) { console.log(HELP); return; }
  process.env.SHARED_STORAGE = 'redis'; if (!sharedStoreEnabled()) throw new Error('Shared storage is not connected.');
  if (command === 'datasets upload') { const result = await uploadDatasets(); console.log(`${result.files} files copied (${Math.round(result.bytes / 1024)} KB).`); }
  else if (command === 'ledger init') {
    const { files, inventory } = await readDatasets(); const entries = journalEntries(files.get('paid-requests.json') as Parameters<typeof journalEntries>[0]); const booked = entries.reduce((sum, item) => sum + (item.actual ?? item.reserved), 0);
    if (booked !== inventory.spentUnits) throw new Error(`The journal (${booked}) and the inventory (${inventory.spentUnits}) disagree. Nothing was written.`);
    const result = await initLedger(entries); console.log(`${result!.added} earlier requests booked. Used this month: ${result!.used} of ${monthlyCeiling()} units.`);
  } else { const ledger = await readAhrefsLedger(); console.log(`Used this month: ${unitsUsed(ledger)} of ${monthlyCeiling()} units. Requests: ${ledger.entries.length}. ${ledger.halted ? `Stopped: ${ledger.halted}` : 'State: ready'}`); }
}
if (/ahrefs\.ts$/.test(process.argv[1] ?? '')) main().catch(error => { console.error(error instanceof Error ? `${error.message}${'detail' in error ? ` (${error.detail})` : ''}` : 'Failed.'); process.exitCode = 1; });
