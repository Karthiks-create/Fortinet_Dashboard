import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BudgetBlockedError, committedUsd, configuredBudgetUsd, effectiveCapUsd, guardPath, ledgerPath, parseGuard, parseLedger, readGuard, readLedger, readSharedRecords, settledUsd, withLock, writeDurably, writeLedger, writeSharedLedger, type CallRecord, type Ledger } from './anthropic-budget';
import { sharedStoreEnabled } from './shared-store';

/**
 * Explicit administration of the Claude spend ledger (npm run ledger). The
 * application itself never creates, replaces or lowers a production ledger.
 */
const now = () => new Date().toISOString();
const exists = (file: string) => fs.access(file).then(() => true, () => false);
const usd = (value: number) => `$${value.toFixed(6)}`;
const stamp = () => now().replace(/[:.]/g, '-');
const amount = (value: number, name: string) => { if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be an amount in USD, for example 0.0228278.`); return value; };

/** Spend that has no individual request record; it can only ever add to the total. */
function carriedOver(value: number, reason: string): CallRecord {
  return { id: `adjustment-${Date.now()}-${randomUUID().slice(0, 8)}`, interactionId: null, model: null, reservedUsd: value, actualUsd: null, status: 'uncertain', createdAt: now(), settledAt: now(), failure: reason };
}
function addSpend(ledger: Ledger, value: number, reason: string) { if (value <= 1e-9) return; ledger.calls.push(carriedOver(value, reason)); ledger.uncertainUsd += value; }

async function prepareFolders() {
  await fs.mkdir(path.dirname(ledgerPath()), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.dirname(guardPath()), { recursive: true, mode: 0o700 });
}

/** A new ledger, only where none exists. Spend already made elsewhere must be stated (0 has to be typed). */
export async function initializeLedger(alreadySpentUsd: number) {
  amount(alreadySpentUsd, '--already-spent-usd');
  if (sharedStoreEnabled()) {
    const budgetUsd = configuredBudgetUsd();
    const ledger: Ledger = { version: 2, budgetUsd, spentUsd: 0, reservedUsd: 0, uncertainUsd: 0, budgetHistory: [{ at: now(), budgetUsd }], calls: [], ledgerId: randomUUID(), sequence: 0 };
    addSpend(ledger, alreadySpentUsd, 'spend recorded before this ledger was created');
    return createShared(ledger);
  }
  await prepareFolders();
  return withLock(async () => {
    if (await exists(ledgerPath())) throw new Error('A ledger already exists. It was not changed.');
    if (await exists(guardPath())) throw new Error('A ledger existed here before (its guard file is present). Use "restore" with the latest backup.');
    const budgetUsd = configuredBudgetUsd();
    const ledger: Ledger = { version: 2, budgetUsd, spentUsd: 0, reservedUsd: 0, uncertainUsd: 0, budgetHistory: [{ at: now(), budgetUsd }], calls: [], ledgerId: randomUUID(), sequence: 0 };
    addSpend(ledger, alreadySpentUsd, 'spend recorded before this ledger was created');
    await writeLedger(ledger);
    return ledger;
  });
}

/** Creates the shared ledger only where neither a ledger nor its guard exists (checked atomically by the store). */
async function createShared(ledger: Ledger) {
  if (!await writeSharedLedger(ledger, null)) throw new Error('A shared ledger already exists. It was not changed.');
  return readLedger();
}

/**
 * Moves the spend ledger from this computer to shared storage. Every record is kept, and the total is
 * never lower than the spend confirmed from the Anthropic Console. The local ledger is closed first, so
 * the same budget can never be spent in two places; if the upload fails, run the command again.
 */
export async function moveLedgerToShared(from: string, confirmedSpendUsd: number) {
  if (!sharedStoreEnabled()) throw new Error('Shared storage is not connected.');
  amount(confirmedSpendUsd, '--confirmed-spend-usd');
  const file = path.resolve(from);
  const existing = await readSharedRecords();
  if (existing.ledger !== null || existing.guard !== null) throw new Error('A shared ledger already exists. Nothing was changed.');
  const copy = `${file}.before-move-${stamp()}`;
  // Under the ledger's own lock, so a request being recorded at this moment is not lost.
  const { movedToShared: _closed, ...latest } = await (file === ledgerPath() ? withLock : <T>(fn: () => Promise<T>) => fn())(async () => {
    const text = await fs.readFile(file, 'utf8'); const source = parseLedger(text);
    await writeDurably(copy, text);
    await writeDurably(file, `${JSON.stringify({ ...source, movedToShared: source.movedToShared ?? now() }, null, 2)}\n`);
    return source;
  });
  const ledger: Ledger = { ...latest, ledgerId: randomUUID(), sequence: latest.sequence ?? 0 };
  for (const call of ledger.calls) if (call.status === 'reserved') { call.status = 'uncertain'; call.failure = 'open when the ledger was moved'; call.settledAt = now(); ledger.reservedUsd = Math.max(ledger.reservedUsd - call.reservedUsd, 0); ledger.uncertainUsd += call.reservedUsd; }
  const added = Math.max(confirmedSpendUsd - committedUsd(ledger), 0);
  addSpend(ledger, added, 'spend shown in the Anthropic Console but not in the moved ledger');
  return { ledger: await createShared(ledger), addedUsd: added, copy };
}
const refuseMoved = (ledger: Ledger | null) => { if (ledger?.movedToShared) throw new Error('This ledger was moved to shared storage. Its budget is counted there; it was not changed.'); };

/** Prepares the ledger already in place for production, keeping every record. */
export async function sealLedger() {
  if (sharedStoreEnabled()) throw new Error('A shared ledger is always prepared for production.');
  await prepareFolders();
  return withLock(async () => {
    const ledger = parseLedger(await fs.readFile(ledgerPath(), 'utf8')); refuseMoved(ledger);
    if (ledger.ledgerId) throw new Error('This ledger is already prepared for production. It was not changed.');
    if (await exists(guardPath())) throw new Error('A guard file for another ledger is present. Use "restore" instead.');
    await writeDurably(`${ledgerPath()}.before-seal-${stamp()}`, `${JSON.stringify(ledger, null, 2)}\n`);
    ledger.ledgerId = randomUUID(); ledger.sequence = 0;
    await writeLedger(ledger);
    return ledger;
  });
}

/** Copies a ledger from another folder or machine to a location that has none. The source is not changed. */
export async function migrateLedger(from: string) {
  if (sharedStoreEnabled()) throw new Error('Use "move" to put a ledger into shared storage.');
  const source = parseLedger(await fs.readFile(path.resolve(from), 'utf8')); refuseMoved(source);
  await prepareFolders();
  return withLock(async () => {
    if (await exists(ledgerPath())) throw new Error('A ledger already exists at the destination. It was not changed.');
    if (await exists(guardPath())) throw new Error('A ledger existed here before (its guard file is present). Use "restore" instead.');
    // A new identity: the copy left behind can no longer be mistaken for the ledger in use.
    const ledger: Ledger = { ...source, ledgerId: randomUUID(), sequence: source.sequence ?? 0 };
    await writeLedger(ledger);
    return ledger;
  });
}

export async function backupLedger(toDirectory: string) {
  const directory = path.resolve(toDirectory);
  const write = async () => {
    const ledger = await readLedger();
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, `claude-ledger-${stamp()}-seq${ledger.sequence ?? 0}.json`);
    const text = `${JSON.stringify(ledger, null, 2)}\n`;
    await writeDurably(file, text);
    if (committedUsd(parseLedger(await fs.readFile(file, 'utf8'))) !== committedUsd(ledger)) throw new Error('The backup could not be verified.');
    return { file, ledger };
  };
  return sharedStoreEnabled() ? write() : withLock(write);
}

/**
 * Puts a backup in place without giving back budget that was already used: the restored total is never
 * lower than the current ledger, the guard file, or the spend confirmed from the Anthropic Console.
 */
export async function restoreLedger(from: string, confirmedSpendUsd: number) {
  amount(confirmedSpendUsd, '--confirmed-spend-usd');
  const backup = parseLedger(await fs.readFile(path.resolve(from), 'utf8'));
  if (sharedStoreEnabled()) return restoreShared(backup, confirmedSpendUsd);
  await prepareFolders();
  return withLock(async () => {
    let current: Ledger | null = null;
    const hadLedger = await exists(ledgerPath());
    if (hadLedger) { try { current = parseLedger(await fs.readFile(ledgerPath(), 'utf8')); } catch (error) { if (!(error instanceof BudgetBlockedError)) throw error; } }
    refuseMoved(current);
    let guard = null;
    try { guard = await readGuard(); } catch (error) { if (!(error instanceof BudgetBlockedError)) throw error; }
    const highest = Math.max(committedUsd(backup), current ? committedUsd(current) : 0, guard?.settledUsd ?? 0, confirmedSpendUsd);
    const ledger: Ledger = { ...backup, ledgerId: randomUUID(), sequence: Math.max(backup.sequence ?? 0, current?.sequence ?? 0, guard?.sequence ?? 0) };
    const difference = highest - committedUsd(backup);
    addSpend(ledger, difference, 'spend made after the restored backup');
    const replaced = hadLedger ? `${ledgerPath()}.replaced-${stamp()}` : null;
    if (replaced) await fs.copyFile(ledgerPath(), replaced);
    await writeLedger(ledger);
    return { ledger, addedUsd: Math.max(difference, 0), replaced };
  });
}

async function restoreShared({ movedToShared: _moved, ...backup }: Ledger, confirmedSpendUsd: number) {
  const records = await readSharedRecords();
  const readable = <T>(raw: string | null, parse: (text: string) => T) => { try { return raw === null ? null : parse(raw); } catch (error) { if (error instanceof BudgetBlockedError) return null; throw error; } };
  const current = readable(records.ledger, parseLedger); const guard = readable(records.guard, parseGuard);
  const highest = Math.max(committedUsd(backup), current ? committedUsd(current) : 0, guard?.settledUsd ?? 0, confirmedSpendUsd);
  const ledger: Ledger = { ...backup, ledgerId: randomUUID(), sequence: Math.max(backup.sequence ?? 0, current?.sequence ?? 0, guard?.sequence ?? 0) };
  const addedUsd = Math.max(highest - committedUsd(backup), 0);
  addSpend(ledger, addedUsd, 'spend made after the restored backup');
  if (!await writeSharedLedger(ledger, records.guard, { replace: true })) throw new Error('The shared ledger changed in the meantime. Nothing was restored; run the command again.');
  return { ledger: await readLedger(), addedUsd, replaced: null };
}

export function describeLedger(ledger: Ledger) {
  const cap = effectiveCapUsd();
  return [...(sharedStoreEnabled() ? ['Ledger: shared storage'] : [`Ledger: ${ledgerPath()}`, `Guard: ${guardPath()}`]), `Requests: ${ledger.calls.length} (update ${ledger.sequence ?? 'not prepared for production'})`, `Spent: ${usd(ledger.spentUsd)}  Reserved: ${usd(ledger.reservedUsd)}  Uncertain: ${usd(ledger.uncertainUsd)}`, `Budget: ${usd(ledger.budgetUsd)}  Effective cap: ${usd(cap)}  Remaining: ${usd(Math.max(cap - committedUsd(ledger), 0))}`, `Settled total (compare with the Anthropic Console): ${usd(settledUsd(ledger))}`].join('\n');
}
