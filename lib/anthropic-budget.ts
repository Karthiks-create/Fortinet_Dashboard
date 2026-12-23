import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { dataPath, productionMode } from './persistent-data';
import { serverStopping } from './shutdown';
import { redisRead, redisScript, sharedKey, sharedStoreEnabled, sharedStoreMissing, SharedStoreError } from './shared-store';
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
 * - On serverless hosting the ledger and its guard live in shared storage. Each update
 *   replaces both in one atomic step, and only if nobody else changed them since they
 *   were read; otherwise the limits are checked again on the new ledger.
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
export type Ledger = { version: 2; budgetUsd: number; spentUsd: number; reservedUsd: number; uncertainUsd: number; budgetHistory: { at: string; budgetUsd: number }[]; calls: CallRecord[]; ledgerId?: string; sequence?: number; /** Set when this ledger was moved to shared storage: it may no longer pay for requests. */ movedToShared?: string };
export type LedgerGuard = { version: 1; ledgerId: string; sequence: number; settledUsd: number; updatedAt: string };

type LedgerV1 = { version: 1; budgetUsd: number; reservedUsd: number; spentUsd: number; calls: { id: string; reservedUsd: number; actualUsd: number | null; status: 'reserved' | 'reconciled' | 'failed'; createdAt: string }[] };

const globalLocks = globalThis as typeof globalThis & { __anthropicLedgerLocks?: Map<string, Promise<void>> };
const locks = (globalLocks.__anthropicLedgerLocks ??= new Map<string, Promise<void>>()); // shared across route bundles
export const ledgerPath = () => path.resolve(process.env.ANTHROPIC_BUDGET_LEDGER_PATH || dataPath('anthropic', 'ledger.json'));
const LOCAL_HOST = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/;
/** Scripted clients and local stand-ins must use a temporary ledger; the project's own one records real spend only. */
export function assertRealLedgerIsForRealRequests(scriptedClient: boolean) {
  if (!scriptedClient && !LOCAL_HOST.test(process.env.ANTHROPIC_BASE_URL ?? '')) return;
  const real = sharedStoreEnabled() ? !LOCAL_HOST.test(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '') : ledgerPath() === path.resolve('data', 'anthropic', 'ledger.json');
  if (real) throw new Error('Refused: a simulated Claude client must not write to the real spend ledger. Set ANTHROPIC_BUDGET_LEDGER_PATH to a temporary file.');
}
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

// ---------------------------------------------------------------- shared storage

const ledgerKey = () => sharedKey('ledger');
const guardKey = () => sharedKey('ledger-guard');
const SERVERLESS_BLOCK = 'serverless hosting without shared storage: a local ledger is not shared across instances';
const sharedFailure = (error: unknown, action: string) => error instanceof SharedStoreError ? new BudgetBlockedError(`shared ledger ${action} (${error.reason})`) : error;

/** Both records in one atomic read; `guard` is the exact text the next update must still find. */
export async function readSharedRecords(): Promise<{ ledger: string | null; guard: string | null }> {
  try {
    const [ledger, guard] = await redisRead(['MGET', ledgerKey(), guardKey()]) as (string | null)[];
    return { ledger: ledger ?? null, guard: guard ?? null };
  } catch (error) { throw sharedFailure(error, 'inaccessible'); }
}

const REPLACE = `
if (redis.call('GET', KEYS[2]) or '') ~= ARGV[1] then return 0 end
if ARGV[1] == '' and ARGV[4] ~= 'replace' and redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('SET', KEYS[2], ARGV[3])
return 1`;

/** Writes ledger and guard together. False: someone else updated them first, and nothing was written. */
export async function writeSharedLedger(value: Ledger, expectedGuard: string | null, options: { replace?: boolean } = {}): Promise<boolean> {
  const next: Ledger = { ...value, sequence: (value.sequence ?? 0) + 1 };
  try { return await redisScript(REPLACE, [ledgerKey(), guardKey()], [expectedGuard ?? '', JSON.stringify(next), JSON.stringify(guardOf(next)), options.replace ? 'replace' : 'keep']) === 1; }
  catch (error) { throw sharedFailure(error, 'cannot be written'); }
}

/**
 * The only way requests change the ledger. `change` returns null to leave it as it is, and may run
 * again on a newer ledger. `repeatable`: a change that recognises when it was already made (settling
 * a call), so it is tried again after a connection problem that left the outcome unknown.
 */
async function updateLedger<T>(change: (ledger: Ledger) => { result: T } | null, options: { repeatable?: boolean } = {}): Promise<T | null> {
  if (!sharedStoreEnabled()) return withLock(async () => {
    const ledger = await readLedger(); const changed = change(ledger);
    if (!changed) return null;
    await writeLedger(ledger); return changed.result;
  });
  let unconfirmed: { result: T } | null = null; let failures = 0;
  for (const started = Date.now(); Date.now() - started < 15_000;) {
    try {
      const records = await readSharedRecords(); const ledger = verifiedLedger(records.ledger, records.guard);
      const changed = change(ledger);
      if (!changed) return unconfirmed?.result ?? null;
      unconfirmed = changed;
      if (await writeSharedLedger(ledger, records.guard)) return changed.result;
      unconfirmed = null;
    } catch (error) { if (!options.repeatable || !(error instanceof BudgetBlockedError) || (failures += 1) > 2) throw error; }
    await sleep(15 + Math.random() * 120);
  }
  throw new BudgetBlockedError('shared ledger is busy');
}

/** Shared storage always follows the production rules: a missing, damaged or outdated ledger blocks. */
function verifiedLedger(raw: string | null, guardRaw: string | null): Ledger {
  if (raw === null) throw new BudgetBlockedError('shared ledger missing; run "npm run ledger -- --shared status"');
  const ledger = parseLedger(raw);
  checkGuard(ledger, guardRaw === null ? null : parseGuard(guardRaw), true);
  return withCurrentBudget(ledger);
}

// ---------------------------------------------------------------- local files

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
  if (sharedStoreMissing()) throw new BudgetBlockedError(SERVERLESS_BLOCK);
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
  if (sharedStoreMissing()) throw new BudgetBlockedError(SERVERLESS_BLOCK);
  if (sharedStoreEnabled()) { const records = await readSharedRecords(); return verifiedLedger(records.ledger, records.guard); }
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
  if (ledger.movedToShared) throw new BudgetBlockedError('this ledger was moved to shared storage; the budget is counted there');
  checkGuard(ledger, guard);
  return withCurrentBudget(ledger);
}

function withCurrentBudget(ledger: Ledger) {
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
  return parseGuard(raw);
}

export function parseGuard(raw: string): LedgerGuard {
  try {
    const guard = JSON.parse(raw) as LedgerGuard;
    if (guard.version === 1 && typeof guard.ledgerId === 'string' && Number.isInteger(guard.sequence) && Number.isFinite(guard.settledUsd)) return guard;
  } catch { /* reported below */ }
  throw new BudgetBlockedError('ledger guard damaged');
}

export const settledUsd = (ledger: Ledger) => ledger.spentUsd + ledger.uncertainUsd;

function checkGuard(ledger: Ledger, guard: LedgerGuard | BudgetBlockedError | null, strict = productionMode()) {
  if (!ledger.ledgerId) {
    if (strict) throw new BudgetBlockedError('ledger not prepared for production; run "npm run ledger -- seal" or "migrate"');
    return;
  }
  if (guard instanceof Error) throw guard;
  if (!guard) { if (strict) throw new BudgetBlockedError('ledger guard missing; run "npm run ledger -- restore"'); return; }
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
const guardOf = (ledger: Ledger): LedgerGuard => ({ version: 1, ledgerId: ledger.ledgerId!, sequence: ledger.sequence ?? 0, settledUsd: settledUsd(ledger), updatedAt: now() });
export async function writeGuard(ledger: Ledger) {
  const guard = guardOf(ledger);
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
  if (serverStopping()) throw new BudgetBlockedError('server is stopping');
  const bound = upperBoundCostUsd(model, countedInputTokens, maxOutputTokens);
  if (!Number.isFinite(bound.costUsd) || bound.costUsd <= 0) throw new BudgetBlockedError('invalid cost estimate');
  if (interaction.committedUsd + bound.costUsd > interaction.maxUsd) throw new BudgetBlockedError(`interaction limit: ${(interaction.committedUsd + bound.costUsd).toFixed(6)} > ${interaction.maxUsd}`);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await updateLedger(ledger => {
    keepInterruptedReservations(ledger);
    const day = now().slice(0, 10);
    const dailyLimit = Number(process.env.ANTHROPIC_DAILY_REQUEST_LIMIT ?? 100);
    if (Number.isFinite(dailyLimit) && ledger.calls.filter(call => call.createdAt.startsWith(day)).length >= dailyLimit) throw new BudgetBlockedError('daily request limit');
    const cap = effectiveCapUsd();
    if (committedUsd(ledger) + bound.costUsd > cap) throw new BudgetBlockedError(`cumulative cap: ${(committedUsd(ledger) + bound.costUsd).toFixed(6)} > ${cap}`);
    ledger.reservedUsd += bound.costUsd;
    ledger.calls.push({ id, interactionId: interaction.id, model, reservedUsd: bound.costUsd, actualUsd: null, status: 'reserved', createdAt: now(), countedInputTokens, maxOutputTokens });
    return { result: true };
  });
  interaction.committedUsd += bound.costUsd;
  return { id, reservedUsd: bound.costUsd, inputBound: bound.inputBound, longContext: bound.longContext, model };
}

export type Settlement = { kind: 'success'; usage: ProviderUsage } | { kind: 'not_billed'; failure: string } | { kind: 'uncertain'; failure: string };

export async function settleAnthropicCall(interaction: InteractionBudget, reservation: Reservation, outcome: Settlement) {
  const actual = outcome.kind === 'success' ? actualCostUsd(reservation.model, outcome.usage) : null;
  const cost = await updateLedger(ledger => {
    const call = ledger.calls.find(item => item.id === reservation.id);
    if (!call || call.status !== 'reserved') return null;
    ledger.reservedUsd = Math.max(ledger.reservedUsd - call.reservedUsd, 0);
    call.settledAt = now();
    if (actual) {
      call.status = 'reconciled'; call.actualUsd = actual.costUsd; call.usage = { input: actual.input, output: actual.output, cacheRead: actual.cacheRead, cacheWrite: actual.cacheWrite };
      ledger.spentUsd += actual.costUsd;
    } else if (outcome.kind === 'uncertain') {
      call.status = 'uncertain'; call.failure = outcome.failure.slice(0, 200);
      ledger.uncertainUsd += call.reservedUsd;
    } else if (outcome.kind === 'not_billed') {
      call.status = 'released'; call.failure = outcome.failure.slice(0, 200);
    }
    return { result: actual?.costUsd ?? 0 };
  }, { repeatable: true });
  if (cost === null) return null;
  // The interaction limit follows once the ledger has the record.
  if (outcome.kind !== 'uncertain') interaction.committedUsd += cost - reservation.reservedUsd;
  if (actual) { interaction.actualUsd += cost; interaction.paidCalls += 1; interaction.inputTokens += actual.promptTokens; interaction.outputTokens += actual.output; }
  return cost;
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
