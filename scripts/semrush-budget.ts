/** Semrush administration. No command makes a paid request. */
import fs from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import { keySuffix, SEMRUSH_KEY, semrushKeyProblem } from '../lib/semrush-balance';
import { semrushBalanceStatus, semrushLedger, semrushLimits, unitsUsed, unitsUsedOn, type LedgerEntry } from '../lib/semrush-budget';
import { resetSharedSnapshots, semrushKeepUntil, semrushRetentionDays, semrushStock, snapshotDirectory, snapshotPath, splitSnapshot, storeParts, validateSnapshot } from '../lib/semrush-snapshots';
import { sharedStoreEnabled } from '../lib/shared-store';
import { reconcileQueryLog } from './semrush-query-log';

const HELP = `npm run semrush:budget -- <command>
  plan               show what "init" would book, from the local history (changes nothing)
  init               create the unit ledger in shared storage and book the earlier requests; safe to repeat
  status             show the units used, the limits and the state
  resume <reason>    allow paid requests again after an unexpected cost was checked
  key                show the last four characters of the configured key and whether it is the approved one
  balance            show the balance an administrator confirmed in the dashboard; asks Semrush nothing
  reconcile <file.csv> <zone>
                     compare an export of the Semrush query log with the ledger. <zone> is the time zone of the
                     log, such as +05:30. The file is only read here, and only totals are shown
  snapshots upload   copy the local data to shared storage, each part until its month is over
  snapshots expire   list local copies of Semrush data and until when they may be kept; "expire delete" removes those that are over
  snapshots repair   restore the traffic column of the stored page and subdomain tables from the saved answers

"init", "status", "resume", "balance" and "reconcile" use the shared storage named in .env.shared.local or .env.local.`;

type History = { records: { capturedAt: string; report: string; requestedMaxUnits: number; actualUnits: number | null; remainingBalance: number | null; status: string }[]; confirmedConsumedUnits: number };
export const historyFile = path.join('data', 'fortinet', 'semrush', 'usage-ledger.json');
/** The old local records with fixed ids. A request without a reported cost keeps its planned maximum, as uncertain. */
export function historyEntries(history: History): LedgerEntry[] {
  const entries = history.records.map(item => ({ id: `history-${item.capturedAt}-${item.report}`, fingerprint: `history-${item.capturedAt}-${item.report}`, endpoint: item.report, month: item.capturedAt.slice(0, 7), reserved: Math.max(item.requestedMaxUnits, item.actualUnits ?? 0), ...(item.actualUnits === null ? { actual: null, status: 'uncertain' as const } : { actual: item.actualUnits, status: 'settled' as const }), createdAt: item.capturedAt, settledAt: item.capturedAt, note: 'from the local ledger', ...(item.remainingBalance === null ? {} : { balance: item.remainingBalance }) }));
  const booked = entries.reduce((sum, item) => sum + (item.actual ?? 0), 0);
  if (booked !== history.confirmedConsumedUnits) throw new Error(`The records (${booked}) and the total (${history.confirmedConsumedUnits}) of the local ledger disagree. Nothing was written.`);
  if (new Set(entries.map(item => item.id)).size !== entries.length) throw new Error('The local ledger contains a record twice. Nothing was written.');
  return entries;
}

/** Semrush sent "Traffic" and "Traffic (%)"; the old import kept the percentage under the name of the visits. */
async function repair() {
  const file = snapshotPath('2026-11'); const text = await fs.readFile(file, 'utf8'); const raw = JSON.parse(text) as { datasets: { report: string; retrievedAt: string; rows: Record<string, unknown>[] }[] };
  let changed = 0;
  for (const dataset of raw.datasets.filter(item => ['domain_organic_subdomains', 'resource_organic_unique'].includes(item.report))) {
    const name = (await fs.readdir(path.join(snapshotDirectory, 'diagnostics'))).find(item => item.startsWith(dataset.retrievedAt.slice(0, 16).replace(':', '-')) && item.endsWith(`-${dataset.report}.json`));
    if (!name) throw new Error(`No saved answer for ${dataset.report}.`);
    const found: string[] = []; const collect = (value: unknown): void => { if (typeof value === 'string') { if (value.startsWith('Url;Number of Keywords;Traffic;Traffic (%)')) found.push(value); } else if (value && typeof value === 'object') Object.values(value).forEach(collect); };
    collect(JSON.parse(await fs.readFile(path.join(snapshotDirectory, 'diagnostics', name), 'utf8'))); if (!found.length) throw new Error(`The saved answer for ${dataset.report} has another form.`);
    const answer = new Map(found[0].trim().split(/\r?\n/).slice(1).map(line => { const cells = line.split(';'); return [cells[0], cells] as const; }));
    for (const row of dataset.rows) {
      const cells = answer.get(String(row.url)); if (!cells || cells[1] !== row.number_of_keywords || ![row.traffic, row.traffic_share].includes(cells[3])) throw new Error(`${dataset.report}: the stored rows and the saved answer do not match.`);
      if (row.traffic_share === undefined) { row.traffic = cells[2]; row.traffic_share = cells[3]; changed += 1; }
    }
  }
  if (!changed) { console.log('Nothing to repair.'); return; }
  validateSnapshot(raw); await fs.writeFile(path.join(snapshotDirectory, '2026-11.before-traffic-repair.json'), text, { flag: 'wx' }); await fs.writeFile(file, `${JSON.stringify(raw, null, 2)}\n`);
  console.log(`${changed} rows repaired. The previous file is kept as 2026-11.before-traffic-repair.json.`);
}

type LocalCopy = { file: string; until: number };
/** Every local file with Semrush data: snapshots, saved answers, and the files made for a server. */
async function localCopies(): Promise<LocalCopy[]> {
  const found: LocalCopy[] = []; const folders = [snapshotDirectory, path.join(snapshotDirectory, 'diagnostics'), path.join('data', 'imports', 'semrush')];
  for (const folder of folders) for (const name of await fs.readdir(folder).catch(() => [] as string[])) {
    const file = path.join(folder, name); if (!(await fs.stat(file)).isFile() || name === '.gitkeep' || name === 'usage-ledger.json' || /account-discovery/.test(name)) continue;
    const text = await fs.readFile(file, 'utf8'); const dates = [...text.matchAll(/"(?:retrievedAt|_retrieved_at|capturedAt)":\s*"([^"]+)"/g)].map(match => match[1]).sort();
    // The oldest part decides. A file without a date counts from the day it was written.
    found.push({ file, until: semrushKeepUntil(dates[0] ?? (await fs.stat(file)).mtime.toISOString()) });
  }
  return found;
}
async function expire(remove: boolean) {
  const copies = await localCopies(); const over = copies.filter(item => item.until <= Date.now());
  for (const item of copies) console.log(`${item.until <= Date.now() ? 'over ' : 'until'} ${new Date(item.until).toISOString().slice(0, 10)}  ${item.file}`);
  if (remove) for (const item of over) await fs.unlink(item.file);
  console.log(`${copies.length} files, kept for ${semrushRetentionDays()} days. ${over.length} are over${remove ? ' and were deleted' : ''}.`);
}
async function upload() {
  const local = await semrushStock(); const snapshots = [...local.months, ...(local.current ? [local.current] : [])]; process.env.SHARED_STORAGE = 'redis'; if (!sharedStoreEnabled()) throw new Error('Shared storage is not connected.');
  const count = await storeParts(snapshots.flatMap(splitSnapshot)); resetSharedSnapshots(); console.log(`${count} parts copied (${snapshots.map(item => item.reportingPeriod ?? 'latest').join(', ')}).`);
}

async function main() {
  const [command, extra] = process.argv.slice(2);
  if (command === 'snapshots' && extra === 'repair') return repair();
  if (command === 'snapshots' && extra === 'expire') return expire(process.argv[4] === 'delete');
  dotenv.config({ path: ['.env.shared.local', '.env.local'], quiet: true } as dotenv.DotenvConfigOptions); delete process.env.VERCEL;
  if (command === 'snapshots' && extra === 'upload') { delete process.env.SHARED_STORAGE; return upload(); }
  if (command === 'key') { const problem = semrushKeyProblem(); console.log(`Configured key: ${keySuffix() ? `…${keySuffix()}` : 'none'}. Approved key: …${SEMRUSH_KEY.suffix}, compared by its fingerprint. ${problem ?? 'The approved key is configured.'}`); if (problem) process.exitCode = 1; return; }
  if (!['plan', 'init', 'status', 'resume', 'balance', 'reconcile'].includes(command)) { console.log(HELP); return; }
  if (command === 'plan') { const entries = historyEntries(JSON.parse(await fs.readFile(historyFile, 'utf8'))); for (const item of entries) console.log(`${item.createdAt}  ${item.endpoint.padEnd(28)} ${item.status.padEnd(9)} ${item.actual ?? `up to ${item.reserved}`}`); console.log(`${entries.length} requests, ${entries.reduce((sum, item) => sum + (item.actual ?? item.reserved), 0)} units. Nothing was changed.`); return; }
  process.env.SHARED_STORAGE = 'redis'; if (!sharedStoreEnabled()) throw new Error('Shared storage is not connected.');
  if (command === 'init') { const result = await semrushLedger.init(historyEntries(JSON.parse(await fs.readFile(historyFile, 'utf8')))); console.log(`${result!.added} earlier requests booked. Used this month: ${result!.used} units.`); return; }
  if (command === 'resume') { const reason = process.argv.slice(3).join(' ').trim(); if (reason.length < 5) throw new Error('Give the reason: npm run semrush:budget -- resume "<reason>"'); console.log(await semrushLedger.resume(reason) ? 'Paid requests are allowed again. The recorded units are unchanged.' : 'The ledger was not stopped.'); return; }
  if (command === 'balance') { const state = await semrushBalanceStatus(); console.log(`${state.message}${state.confirmedUnits === null ? '' : ` Confirmed: ${state.confirmedUnits}, until ${state.confirmedUntil}; expected now: ${state.expected}; used elsewhere since: ${state.external}.`} Reserve: ${state.reserve}.`); return; }
  if (command === 'reconcile') {
    const [file, zone] = [extra, process.argv[4]]; if (!file || !zone) throw new Error('Give the file and the time zone of the log: npm run semrush:budget -- reconcile <file.csv> +05:30');
    const result = reconcileQueryLog(await fs.readFile(file, 'utf8'), zone, (await semrushLedger.read()).entries);
    console.log(`Log: ${result.from} to ${result.to}, ${result.requests} requests, ${result.units} units.\nThis dashboard: ${result.matched.requests} requests found, ${result.matched.units} units.\nOther use of the same units: ${result.others.requests} requests, ${result.others.units} units.`);
    for (const item of result.missing) console.log(`Not in the log: ${item.createdAt}  ${item.endpoint}  ${item.status}  ${item.units} units`);
    for (const item of result.different) console.log(`Uncertain in the ledger, found in the log: ${item.createdAt}  ${item.endpoint}  ${item.units} units instead of up to ${item.reserved}`);
    console.log(result.missing.length ? 'The ledger and the log do not agree. The ledger was not changed.' : 'Every request of the ledger in this period is in the log. The ledger was not changed.'); return;
  }
  const ledger = await semrushLedger.read(); const limits = semrushLimits();
  console.log(`Used this month: ${unitsUsed(ledger)} of ${limits.monthly} units; today: ${unitsUsedOn(ledger)} of ${limits.daily}. Requests: ${ledger.entries.length}. ${ledger.halted ? `Stopped: ${ledger.halted}` : limits.monthly && limits.daily ? 'State: ready' : 'State: no limit is configured, so nothing paid is sent'}`);
}
if (/semrush-budget\.ts$/.test(process.argv[1] ?? '') && !/test-/.test(process.argv[1])) main().catch(error => { console.error(error instanceof Error ? `${error.message}${'reason' in error ? ` (${error.reason})` : ''}` : 'Failed.'); process.exitCode = 1; });
