import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { dataPath, productionMode } from './persistent-data';
import { serverStopping } from './shutdown';
import { actualCostUsd, upperBoundCostUsd, type ProviderUsage } from './anthropic-pricing';

/**
 * Persistent Claude spend ledger.
 *
 * - Every paid request reserves its upper-bound cost before it is sent.
 * - Reservations are reconciled against provider-reported usage.
 * - A failure whose billing status is uncertain (timeout, 5xx, dropped
 *   connection) keeps its reservation as "uncertain" spend; only requests the
 *   provider definitively rejected (4xx) release it.
 * - The cumulative budget is read from ANTHROPIC_BUDGET_USD on every check, so
 *   changing it takes effect on an existing ledger without resetting spend.
 * - ANTHROPIC_TESTING_CAP_USD, when set, caps cumulative spend below the budget.
 * - A cross-process lock file plus an in-process queue serialize ledger updates.
 * - In production a missing, damaged or unreadable ledger blocks paid requests; a
 *   ledger is only ever created by `npm run ledger` (lib/ledger-admin.ts).
 * - A sealed ledger carries an id and a sequence number. A small guard file, kept
 *   apart from backups, remembers the latest sequence and spend, so putting an older
 *   ledger back is detected and blocks paid requests instead of freeing spent budget.
 */

export const BUDGET_BLOCKED_MESSAGE = 'AI service is temporarily unavailable. Please contact the administrator.';

export class BudgetBlockedError extends Error {
  constructor(readonly reason: string) { super(BUDGET_BLOCKED_MESSAGE); this.name = 'BudgetBlockedError'; }
}

export type CallStatus = 'reserved' | 'reconciled' | 'released' | 'uncertain';
export type CallRecord = {
  id: string; interactionId: string | null; model: string | null; reservedUsd: number; actualUsd: number | null; status: CallStatus; createdAt: string; settledAt?: string;
  countedInputTokens?: number; maxOutputTokens?: number; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; failure?: string;
};
export type Ledger = { version: 2; budgetUsd: number; spentUsd: number; reservedUsd: number; uncertainUsd: number; budgetHistory: { at: string; budgetUsd: number }[]; calls: CallRecord[]; ledgerId?: string; sequence?: number };
export type LedgerGuard = { version: 1; ledgerId: string; sequence: number; settledUsd: number; updatedAt: string };

type LedgerV1 = { version: 1; budgetUsd: number; reservedUsd: number; spentUsd: number; calls: { id: string; reservedUsd: number; actualUsd: number | null; status: 'reserved' | 'reconciled' | 'failed'; createdAt: string }[] };

const globalLocks = globalThis as typeof globalThis & { __anthropicLedgerLocks?: Map<string, Promise<void>> };
const locks = (globalLocks.__anthropicLedgerLocks ??= new Map<string, Promise<void>>()); // shared across route bundles
export const ledgerPath = () => path.resolve(process.env.ANTHROPIC_BUDGET_LEDGER_PATH || dataPath('anthropic', 'ledger.json'));
export const guardPath = () => path.resolve(process.env.ANTHROPIC_LEDGER_GUARD_PATH || (process.env.ANTHROPIC_BUDGET_LEDGER_PATH ? `${ledgerPath()}.guard` : dataPath('guard', 'anthropic-ledger-guard.json')));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const now = () => new Date().toISOString();

export function configuredBudgetUsd() {
  const value = Number(process.env.ANTHROPIC_BUDGET_USD ?? 5);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}
export function effectiveCapUsd() {
  const budget = configuredBudgetUsd();
  const testCap = process.env.ANTHROPIC_TESTING_CAP_USD ? Number(process.env.ANTHROPIC_TESTING_CAP_USD) : Infinity;
  return Number.isFinite(testCap) && testCap >= 0 ? Math.min(budget, testCap) : budget;
}
export function maxInteractionUsd() {
  const value = Number(process.env.ANTHROPIC_MAX_COST_PER_INTERACTION_USD ?? 0.02);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

async function withFileLock<T>(fn: () => Promise<T>): Promise<T> {
  const lockFile = `${ledgerPath()}.lock`;
  // In production a missing folder means the persistent disk is not there; it must not be replaced by an empty one.
  if (!productionMode()) await fs.mkdir(path.dirname(lockFile), { recursive: true });
  const token = `${process.pid} ${randomUUID()}`;
  const started = Date.now();
  for (;;) {
    try {
      const handle = await fs.open(lockFile, 'wx');
      try { await handle.writeFile(token); } finally { await handle.close(); }
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows reports EPERM/EACCES briefly while another process deletes the lock file.
      if (code !== 'EEXIST' && !(process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES'))) throw new BudgetBlockedError(`ledger inaccessible (${code ?? 'unknown'})`);
      if (Date.now() - started > 15_000) throw new BudgetBlockedError('ledger lock timeout');
      if (await abandoned(lockFile)) continue;
      await sleep(10 + Math.random() * 25);
    }
  }
  try { return await fn(); } finally {
    // Only this holder's own lock is removed.
    if (await fs.readFile(lockFile, 'utf8').catch(() => '') === token) await fs.rm(lockFile, { force: true });
  }
}

/** Removes a lock left by a process that crashed (no longer running, or older than 30 seconds). */
async function abandoned(lockFile: string) {
  try {
    const [stat, owner] = [await fs.stat(lockFile), await fs.readFile(lockFile, 'utf8')];
    const pid = Number(owner.split(' ')[0]); let running = true;
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) { try { process.kill(pid, 0); } catch (error) { running = (error as NodeJS.ErrnoException).code !== 'ESRCH'; } }
    if (running && Date.now() - stat.mtimeMs <= 30_000) return false;
    // Taken aside under a unique name, then checked: if another process renewed the lock meanwhile, it is put back.
    const aside = `${lockFile}.${randomUUID()}`;
    await fs.rename(lockFile, aside);
    if (await fs.readFile(aside, 'utf8') !== owner) await fs.link(aside, lockFile).catch(() => undefined);
    await fs.rm(aside, { force: true });
    return true;
  } catch { return true; } // released in the meantime
}

export async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const key = ledgerPath();
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const queued = previous.then(() => current);
  locks.set(key, queued);
  await previous;
  try { return await withFileLock(fn); } finally { release(); if (locks.get(key) === queued) locks.delete(key); }
}

function migrate(value: LedgerV1): Ledger {
  // v1 "failed" calls released their reservation. A v1 call still "reserved"
  // was interrupted mid-flight, so its billing is uncertain.
  const calls: CallRecord[] = value.calls.map(call => ({ id: call.id, interactionId: null, model: null, reservedUsd: call.reservedUsd, actualUsd: call.actualUsd, createdAt: call.createdAt, status: call.status === 'failed' ? 'released' : call.status === 'reserved' ? 'uncertain' : 'reconciled' }));
  const uncertainUsd = calls.filter(call => call.status === 'uncertain').reduce((sum, call) => sum + call.reservedUsd, 0);
  return { version: 2, budgetUsd: value.budgetUsd, spentUsd: value.spentUsd, reservedUsd: 0, uncertainUsd, budgetHistory: [{ at: now(), budgetUsd: value.budgetUsd }], calls };
}

export async function readLedger(): Promise<Ledger> {
  // Read before the ledger: an update in between can then only make the ledger look newer, never outdated.
  const guard = await readGuard().catch((error: unknown) => error as BudgetBlockedError);
  let raw: string | null = null;
  try { raw = await fs.readFile(ledgerPath(), 'utf8'); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw new BudgetBlockedError(`ledger inaccessible (${code ?? 'unknown'})`);
    if (productionMode()) throw new BudgetBlockedError('ledger missing; run "npm run ledger -- status"');
  }
  if (raw === null) { const budgetUsd = configuredBudgetUsd(); return { version: 2, budgetUsd, spentUsd: 0, reservedUsd: 0, uncertainUsd: 0, budgetHistory: [{ at: now(), budgetUsd }], calls: [] }; }
  // A corrupt ledger must never be silently replaced by an empty one.
  const ledger = parseLedger(raw);
  checkGuard(ledger, guard);
  const budgetUsd = configuredBudgetUsd();
  if (ledger.budgetUsd !== budgetUsd) { ledger.budgetUsd = budgetUsd; ledger.budgetHistory.push({ at: now(), budgetUsd }); }
  return ledger;
}

/** Reads and verifies ledger content; damaged or inconsistent content blocks paid requests. */
export function parseLedger(raw: string): Ledger {
  let parsed: Ledger | LedgerV1;
  try { parsed = JSON.parse(raw) as Ledger | LedgerV1; } catch { throw new BudgetBlockedError('ledger damaged (not valid JSON)'); }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.calls)) throw new BudgetBlockedError('ledger damaged (no request records)');
  const ledger = parsed.version === 1 ? migrate(parsed) : parsed;
  const amount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  if (ledger.version !== 2 || !Array.isArray(ledger.budgetHistory) || ![ledger.spentUsd, ledger.reservedUsd, ledger.uncertainUsd].every(amount)) throw new BudgetBlockedError('ledger damaged (invalid totals)');
  if (!ledger.calls.every(call => amount(call.reservedUsd) && (call.status !== 'reconciled' || amount(call.actualUsd)))) throw new BudgetBlockedError('ledger damaged (invalid request record)');
  const sum = (status: CallStatus, value: (call: CallRecord) => number) => ledger.calls.filter(call => call.status === status).reduce((total, call) => total + value(call), 0);
  const matches = (total: number, expected: number) => Math.abs(total - expected) < 1e-6;
  if (!matches(ledger.spentUsd, sum('reconciled', call => call.actualUsd ?? 0)) || !matches(ledger.reservedUsd, sum('reserved', call => call.reservedUsd)) || !matches(ledger.uncertainUsd, sum('uncertain', call => call.reservedUsd))) throw new BudgetBlockedError('ledger damaged (totals do not match the request records)');
  return ledger;
}

/** Writes a small file so that a crash or power loss leaves either the old or the new version, never a partial one. */
export async function writeDurably(target: string, text: string) {
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    for (let attempt = 0; ; attempt += 1) {
      try { await fs.rename(temporary, target); break; }
      // Windows refuses the replacement while another process is reading the file.
      catch (error) { if (process.platform !== 'win32' || attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; await sleep(10 + Math.random() * 20); }
    }
  } catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error; }
  if (process.platform !== 'win32') { const folder = await fs.open(path.dirname(target), 'r'); try { await folder.sync(); } finally { await folder.close(); } }
}

export async function readGuard(): Promise<LedgerGuard | null> {
  let raw: string;
  try { raw = await fs.readFile(guardPath(), 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new BudgetBlockedError('ledger guard inaccessible');
  }
  try {
    const guard = JSON.parse(raw) as LedgerGuard;
    if (guard.version === 1 && typeof guard.ledgerId === 'string' && Number.isInteger(guard.sequence) && Number.isFinite(guard.settledUsd)) return guard;
  } catch { /* reported below */ }
  throw new BudgetBlockedError('ledger guard damaged');
}

export const settledUsd = (ledger: Ledger) => ledger.spentUsd + ledger.uncertainUsd;

function checkGuard(ledger: Ledger, guard: LedgerGuard | BudgetBlockedError | null) {
  if (!ledger.ledgerId) {
    if (productionMode()) throw new BudgetBlockedError('ledger not prepared for production; run "npm run ledger -- seal" or "migrate"');
    return;
  }
  if (guard instanceof Error) throw guard;
  if (!guard) { if (productionMode()) throw new BudgetBlockedError('ledger guard missing; run "npm run ledger -- restore"'); return; }
  if (guard.ledgerId !== ledger.ledgerId) throw new BudgetBlockedError('a different ledger was put in place; run "npm run ledger -- restore"');
  if ((ledger.sequence ?? 0) < guard.sequence || settledUsd(ledger) < guard.settledUsd - 1e-9) throw new BudgetBlockedError('an outdated ledger was put in place; run "npm run ledger -- restore"');
}

/** The ledger is written before the guard: a crash in between leaves a ledger that is ahead, which is valid. */
export async function writeLedger(value: Ledger) {
  const target = ledgerPath();
  if (!productionMode()) await fs.mkdir(path.dirname(target), { recursive: true });
  if (value.ledgerId) value.sequence = (value.sequence ?? 0) + 1;
  try { await writeDurably(target, `${JSON.stringify(value, null, 2)}\n`); } catch (error) { throw new BudgetBlockedError(`ledger cannot be written (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`); }
  if (value.ledgerId) await writeGuard(value);
}
export async function writeGuard(ledger: Ledger) {
  const guard: LedgerGuard = { version: 1, ledgerId: ledger.ledgerId!, sequence: ledger.sequence ?? 0, settledUsd: settledUsd(ledger), updatedAt: now() };
  try { await writeDurably(guardPath(), `${JSON.stringify(guard, null, 2)}\n`); } catch (error) { throw new BudgetBlockedError(`ledger guard cannot be written (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`); }
}

export const committedUsd = (ledger: Ledger) => ledger.spentUsd + ledger.reservedUsd + ledger.uncertainUsd;

/** Longer than any request can run: a reservation this old belongs to a server that stopped before the answer arrived. */
const INTERRUPTED_AFTER_MS = 15 * 60 * 1000;
/** The provider may have billed an interrupted request, so its full reservation stays counted as uncertain spend. */
function keepInterruptedReservations(ledger: Ledger) {
  for (const call of ledger.calls) {
    if (call.status !== 'reserved' || Date.now() - Date.parse(call.createdAt) < INTERRUPTED_AFTER_MS) continue;
    call.status = 'uncertain'; call.failure = 'server stopped before the request was settled'; call.settledAt = now();
    ledger.reservedUsd = Math.max(ledger.reservedUsd - call.reservedUsd, 0); ledger.uncertainUsd += call.reservedUsd;
  }
}

/** Throws before any data is sent to the AI provider when spending could not be recorded. */
export async function assertLedgerReady() {
  if (process.env.VERCEL) throw new BudgetBlockedError('local ledger is not shared across serverless instances');
  if (serverStopping()) throw new BudgetBlockedError('server is stopping');
  return readLedger();
}

/** Spend tracking for one user interaction across every tool-calling round. */
export class InteractionBudget {
  readonly id = `int-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  readonly maxUsd = maxInteractionUsd();
  /** Settled actual cost plus uncertain failures plus open reservations. */
  committedUsd = 0;
  actualUsd = 0;
  paidCalls = 0;
  inputTokens = 0;
  outputTokens = 0;
}

export type Reservation = { id: string; reservedUsd: number; inputBound: number; longContext: boolean; model: string };

export async function reserveAnthropicCall(interaction: InteractionBudget, model: string, countedInputTokens: number, maxOutputTokens: number): Promise<Reservation> {
  if (process.env.VERCEL) throw new BudgetBlockedError('local ledger is not shared across serverless instances');
  if (serverStopping()) throw new BudgetBlockedError('server is stopping');
  const bound = upperBoundCostUsd(model, countedInputTokens, maxOutputTokens);
  if (!Number.isFinite(bound.costUsd) || bound.costUsd <= 0) throw new BudgetBlockedError('invalid cost estimate');
  if (interaction.committedUsd + bound.costUsd > interaction.maxUsd) throw new BudgetBlockedError(`interaction limit: ${(interaction.committedUsd + bound.costUsd).toFixed(6)} > ${interaction.maxUsd}`);
  return withLock(async () => {
    const ledger = await readLedger();
    keepInterruptedReservations(ledger);
    const day = now().slice(0, 10);
    const dailyLimit = Number(process.env.ANTHROPIC_DAILY_REQUEST_LIMIT ?? 100);
    if (Number.isFinite(dailyLimit) && ledger.calls.filter(call => call.createdAt.startsWith(day)).length >= dailyLimit) throw new BudgetBlockedError('daily request limit');
    const cap = effectiveCapUsd();
    if (committedUsd(ledger) + bound.costUsd > cap) throw new BudgetBlockedError(`cumulative cap: ${(committedUsd(ledger) + bound.costUsd).toFixed(6)} > ${cap}`);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    ledger.reservedUsd += bound.costUsd;
    ledger.calls.push({ id, interactionId: interaction.id, model, reservedUsd: bound.costUsd, actualUsd: null, status: 'reserved', createdAt: now(), countedInputTokens, maxOutputTokens });
    await writeLedger(ledger);
    interaction.committedUsd += bound.costUsd;
    return { id, reservedUsd: bound.costUsd, inputBound: bound.inputBound, longContext: bound.longContext, model };
  });
}

export type Settlement = { kind: 'success'; usage: ProviderUsage } | { kind: 'not_billed'; failure: string } | { kind: 'uncertain'; failure: string };

export async function settleAnthropicCall(interaction: InteractionBudget, reservation: Reservation, outcome: Settlement) {
  return withLock(async () => {
    const ledger = await readLedger();
    const call = ledger.calls.find(item => item.id === reservation.id);
    if (!call || call.status !== 'reserved') return null;
    ledger.reservedUsd = Math.max(ledger.reservedUsd - call.reservedUsd, 0);
    interaction.committedUsd -= call.reservedUsd;
    call.settledAt = now();
    let cost = 0;
    if (outcome.kind === 'success') {
      const actual = actualCostUsd(reservation.model, outcome.usage);
      cost = actual.costUsd;
      call.status = 'reconciled'; call.actualUsd = cost; call.usage = { input: actual.input, output: actual.output, cacheRead: actual.cacheRead, cacheWrite: actual.cacheWrite };
      ledger.spentUsd += cost;
      interaction.committedUsd += cost; interaction.actualUsd += cost; interaction.paidCalls += 1; interaction.inputTokens += actual.promptTokens; interaction.outputTokens += actual.output;
    } else if (outcome.kind === 'uncertain') {
      call.status = 'uncertain'; call.failure = outcome.failure.slice(0, 200);
      ledger.uncertainUsd += call.reservedUsd;
      interaction.committedUsd += call.reservedUsd;
    } else {
      call.status = 'released'; call.failure = outcome.failure.slice(0, 200);
    }
    await writeLedger(ledger);
    return cost;
  });
}

/**
 * Only failures the provider definitively rejected before processing are
 * treated as unbilled. Timeouts, aborts, connection drops and 5xx/529 responses
 * may have consumed tokens, so their reservation is kept.
 */
export function classifyAnthropicFailure(error: unknown): Settlement {
  const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status?: unknown }).status) : NaN;
  const failure = `${Number.isFinite(status) ? status : 'no-status'} ${error instanceof Error ? error.name : 'Error'}`;
  if (Number.isFinite(status) && status >= 400 && status < 500 && status !== 408) return { kind: 'not_billed', failure };
  return { kind: 'uncertain', failure };
}

export async function budgetSnapshot() {
  const ledger = await readLedger();
  const cap = effectiveCapUsd();
  return { budgetUsd: ledger.budgetUsd, capUsd: cap, spentUsd: ledger.spentUsd, reservedUsd: ledger.reservedUsd, uncertainUsd: ledger.uncertainUsd, remainingUsd: Math.max(cap - committedUsd(ledger), 0), calls: ledger.calls.length };
}
