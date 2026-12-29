import { randomUUID } from 'node:crypto';
import { redisRead, sharedStoreEnabled, SharedStoreError } from './shared-store';
import { updateSharedJson } from './shared-json';
import type { BalanceCheck } from './semrush-balance';

/**
 * Unit budget of a paid data provider, kept in the shared store. Used for Ahrefs and Semrush.
 *
 * - Without the shared store, or without a ledger in it, nothing paid is sent. A ledger is only created
 *   by an administrator command, which also books what was already used.
 * - The maximum cost is reserved in one atomic step before a request, checked against every limit and
 *   against requests that were already made.
 * - The provider's own figures (units used, or units left) are used where they are stricter than the
 *   ledger, so a lost or outdated ledger, or use outside this application, can never free units.
 * - A request whose outcome is unknown keeps its reservation as used. Nothing is sent a second time.
 * - A cost above the reservation stops all paid requests until an administrator looks at it.
 */
export type EntryStatus = 'reserved' | 'settled' | 'released' | 'uncertain';
export type LedgerEntry = { id: string; fingerprint: string; endpoint: string; month: string; reserved: number; actual: number | null; status: EntryStatus; createdAt: string; settledAt?: string; interactionId?: string; note?: string; /** Units left at the provider after the request, as it reported them. */ balance?: number; /** Units used elsewhere since the request before it. */ external?: number };
export type UnitLedger = { version: 1; halted: string | null; entries: LedgerEntry[]; /** Administrator actions. */ audit?: { at: string; action: string; detail: string }[]; /** Semrush: the balance an administrator confirmed. */ balanceCheck?: BalanceCheck };
export type Outcome = { kind: 'settled'; units: number; balance?: number } | { kind: 'released'; note: string } | { kind: 'uncertain'; note: string };

export class UnitBudgetError extends Error {
  constructor(readonly reason: string, message = 'No further paid requests can be made at the moment.') { super(message); this.name = 'UnitBudgetError'; }
}
export type UnitLimits = { monthly: number; daily?: number; perRequest?: number; perInteraction: number };
export type ReserveInput = {
  fingerprint: string; endpoint: string; maximum: number; interactionId?: string; /** The person asked for newer data: allowed once a day. */ refresh?: boolean;
  /** Units the provider has counted in the current month, or the units left; and when it was asked. One of them is required. */
  providerUsed?: number; providerRemaining?: number; providerReadAt: string;
};

/** Whole units from the environment. An unreadable value counts as zero, which blocks. */
export const unitLimit = (name: string, fallback: number) => { const raw = process.env[name]?.trim(); if (!raw) return fallback; const value = Number(raw); return Number.isInteger(value) && value >= 0 ? value : 0; };
export const unitMonth = (at = new Date()) => at.toISOString().slice(0, 7);
export const INTERRUPTED_AFTER = 15 * 60_000;
const isUnits = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0;
/** What an entry counts for: the actual cost once it is known, otherwise the full reservation. */
export const countedUnits = (entry: LedgerEntry) => entry.status === 'released' ? 0 : entry.status === 'settled' ? entry.actual! : entry.reserved;
const sum = (entries: LedgerEntry[]) => entries.reduce((total, item) => total + countedUnits(item), 0);
export const unitsUsed = (ledger: UnitLedger, month = unitMonth()) => sum(ledger.entries.filter(item => item.month === month));
export const unitsUsedOn = (ledger: UnitLedger, day = new Date().toISOString().slice(0, 10)) => sum(ledger.entries.filter(item => item.createdAt.startsWith(day)));

export function createUnitLedger(config: { provider: 'Ahrefs' | 'Semrush'; key: () => string; initCommand: string; limits: () => UnitLimits; error: new (reason: string, message?: string) => UnitBudgetError; /** Further rules, inside the same atomic step. */ guard?: { reserve(ledger: UnitLedger, entry: LedgerEntry): void; settle(ledger: UnitLedger, entry: LedgerEntry, outcome: Outcome): void } }) {
  const fail = (reason: string, message?: string) => new config.error(reason, message);
  const blocked = (error: unknown) => error instanceof SharedStoreError ? fail(`shared budget storage: ${error.reason}`) : error;
  const requireStore = () => { if (!sharedStoreEnabled()) throw fail('shared budget storage is not available'); };

  function parse(raw: string | null): UnitLedger {
    if (raw === null) throw fail(`ledger missing; run "${config.initCommand}"`);
    try {
      const ledger = JSON.parse(raw) as UnitLedger;
      if (ledger.version === 1 && Array.isArray(ledger.entries) && ledger.entries.every(item => typeof item.id === 'string' && /^\d{4}-\d{2}$/.test(item.month) && isUnits(item.reserved) && ['reserved', 'settled', 'released', 'uncertain'].includes(item.status) && (item.status !== 'settled' || isUnits(item.actual)))) return ledger;
    } catch { /* reported below */ }
    throw fail('ledger damaged');
  }
  const change = async <R>(apply: (ledger: UnitLedger) => { value: UnitLedger; result: R } | null, options: { repeatable?: boolean; create?: boolean } = {}) => {
    requireStore();
    try { return await updateSharedJson(config.key(), raw => raw === null && options.create ? { version: 1, halted: null, entries: [] } as UnitLedger : parse(raw), apply, options); } catch (error) { throw blocked(error); }
  };
  async function read(): Promise<UnitLedger> {
    requireStore();
    try { return parse(await redisRead(['GET', config.key()]) as string | null); } catch (error) { throw blocked(error); }
  }

  async function reserve(input: ReserveInput): Promise<LedgerEntry> {
    requireStore();
    if (!isUnits(input.maximum) || input.maximum < 1) throw fail('the maximum cost is not known');
    const known = (value: number | undefined) => value !== undefined && Number.isFinite(value) && value >= 0;
    if (!known(input.providerUsed) && !known(input.providerRemaining)) throw fail(`usage at ${config.provider} is unknown`);
    const limits = config.limits(); const now = new Date().toISOString();
    if (limits.perRequest !== undefined && input.maximum > limits.perRequest) throw fail(`limit per request: ${input.maximum} > ${limits.perRequest}`, `This request could cost ${input.maximum} ${config.provider} units, more than the ${limits.perRequest} allowed for one request.`);
    const entry: LedgerEntry = { id: randomUUID(), fingerprint: input.fingerprint, endpoint: input.endpoint, month: unitMonth(), reserved: input.maximum, actual: null, status: 'reserved', createdAt: now, ...(input.interactionId ? { interactionId: input.interactionId } : {}) };
    await change(ledger => {
      if (ledger.halted) throw fail(`stopped: ${ledger.halted}`);
      for (const item of ledger.entries) if (item.status === 'reserved' && Date.now() - Date.parse(item.createdAt) > INTERRUPTED_AFTER) { item.status = 'uncertain'; item.settledAt = new Date().toISOString(); item.note = 'interrupted'; }
      const same = ledger.entries.filter(item => item.fingerprint === entry.fingerprint && item.status !== 'released');
      if (same.some(item => item.status === 'reserved')) throw fail('the same request is in progress', 'This data is being retrieved already.');
      const age = Math.min(...same.map(item => Date.now() - Date.parse(item.createdAt)));
      if (same.length && (!input.refresh || age < 24 * 60 * 60_000)) throw fail('the same request was already made', 'This data was retrieved already and is reused.');
      // What the provider's figure may not include yet: open requests, and those finished since it was read.
      const newer = sum(ledger.entries.filter(item => item.month === entry.month && (item.status === 'reserved' || (item.settledAt ?? '') >= input.providerReadAt)));
      const used = Math.max(unitsUsed(ledger, entry.month), input.providerUsed === undefined ? 0 : input.providerUsed + newer);
      if (used + entry.reserved > limits.monthly) throw fail(`monthly ceiling: ${used} + ${entry.reserved} > ${limits.monthly}`, `This request would exceed the monthly ${config.provider} unit limit of this project.`);
      const today = unitsUsedOn(ledger, now.slice(0, 10));
      if (limits.daily !== undefined && today + entry.reserved > limits.daily) throw fail(`daily ceiling: ${today} + ${entry.reserved} > ${limits.daily}`, `This request would exceed the daily ${config.provider} unit limit of this project.`);
      if (input.providerRemaining !== undefined && newer + entry.reserved > input.providerRemaining) throw fail(`account balance: ${newer} + ${entry.reserved} > ${input.providerRemaining}`, `The ${config.provider} account does not have enough units left for this request.`);
      if (input.interactionId) {
        const interaction = sum(ledger.entries.filter(item => item.interactionId === input.interactionId));
        if (interaction + entry.reserved > limits.perInteraction) throw fail(`limit per question: ${interaction} + ${entry.reserved} > ${limits.perInteraction}`, `This question would need more ${config.provider} units than one question may use.`);
      }
      config.guard?.reserve(ledger, entry);
      return { value: { ...ledger, entries: [...ledger.entries, entry] }, result: true };
    });
    return entry;
  }

  /** When this fails, the reservation stays in place and counts in full. */
  async function settle(id: string, outcome: Outcome) {
    await change(ledger => {
      const entry = ledger.entries.find(item => item.id === id);
      if (!entry || entry.status !== 'reserved') return null;
      entry.status = outcome.kind; entry.settledAt = new Date().toISOString();
      if (outcome.kind === 'settled') {
        entry.actual = outcome.units; if (outcome.balance !== undefined && isUnits(outcome.balance)) entry.balance = outcome.balance;
        if (outcome.units > entry.reserved) ledger.halted = `request ${entry.id} cost ${outcome.units} units, more than its maximum of ${entry.reserved}`;
      } else entry.note = outcome.note.slice(0, 200);
      config.guard?.settle(ledger, entry, outcome);
      return { value: ledger, result: true };
    }, { repeatable: true });
  }

  /** Creates the ledger if there is none, and books earlier requests. Entries already there are left alone, so it can be repeated safely. */
  const init = (earlier: LedgerEntry[]) => change(ledger => {
    const known = new Set(ledger.entries.map(item => item.id)); const added = earlier.filter(item => !known.has(item.id));
    const value: UnitLedger = { ...ledger, entries: [...ledger.entries, ...added], ...(added.length ? { audit: [...(ledger.audit ?? []), { at: new Date().toISOString(), action: 'history booked', detail: `${added.length} earlier requests, ${sum(added)} units` }] } : {}) };
    return { value, result: { added: added.length, used: unitsUsed(value) } };
  }, { repeatable: true, create: true });

  /** After an administrator has checked an unexpected cost. The recorded units stay as they are. */
  const resume = (reason: string) => change(ledger => ledger.halted === null ? null : { value: { ...ledger, halted: null, audit: [...(ledger.audit ?? []), { at: new Date().toISOString(), action: 'resumed', detail: `${reason} (was: ${ledger.halted})`.slice(0, 300) }] }, result: true });

  return { parse, read, reserve, settle, init, resume, change };
}
