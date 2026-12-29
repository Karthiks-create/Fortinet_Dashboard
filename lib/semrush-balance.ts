import { createHash } from 'node:crypto';
import { INTERRUPTED_AFTER, unitLimit, unitsUsed, unitsUsedOn, type LedgerEntry, type Outcome, type UnitLedger } from './unit-ledger';

/**
 * The Semrush account balance, confirmed by an administrator.
 *
 * Version 4 of the API has no request for the units left ("coming soon"). An administrator therefore enters
 * the number Semrush shows. It counts for 15 minutes and for one API key, and is kept in the unit ledger, so
 * that a confirmation, a reservation and a reconciliation are each one atomic step.
 *
 * - The first request costs 10 units at most. The others wait until its answer has shown that the confirmed
 *   units belong to this key.
 * - The balance in an answer is not documented by Semrush. When it is missing, or does not fit, everything
 *   stops until an administrator confirms again.
 * - Other company projects use the same units. What they use is measured, and a reserve is left for them.
 */
/** The read-only version 4 key "Fortinet Dashboard". The fingerprint identifies it and cannot be turned back into the key. */
export const SEMRUSH_KEY = { suffix: 'gQw4', fingerprint: '2411fa31deb726f7f31713118fd6f161' };
export const CONFIRMATION_MINUTES = 15;
export const VERIFICATION_MAXIMUM = 10;
/** Units others may have used between the confirmation and the first answer. */
export const VERIFICATION_TOLERANCE = 500;
/** Units others may use while requests are made. */
export const EXTERNAL_LIMIT = 1_000;
const MINIMUM_RESERVE = 20_000; const DAY = 24 * 60 * 60_000; const MAXIMUM_BALANCE = 1_000_000_000;
/** The environment can only raise it. */
export const semrushReserve = () => Math.max(MINIMUM_RESERVE, unitLimit('SEMRUSH_MINIMUM_RESERVE', MINIMUM_RESERVE));

const apiKey = () => process.env.SEMRUSH_API_KEY?.trim() ?? '';
export const keySuffix = (key = apiKey()) => key.length >= 12 ? key.slice(-4) : null;
export const keyPrint = (key = apiKey()) => createHash('sha256').update(`semrush-key:${key}`).digest('hex').slice(0, 32);
let approved = SEMRUSH_KEY.fingerprint;
/** Tests use invented keys. */
export const setSemrushKeyForTests = (key: string) => { approved = keyPrint(key); };
/** Another key belongs to another automation of the company, so nothing paid is sent with it. */
export function semrushKeyProblem(key = apiKey()): string | null {
  if (!key) return 'No Semrush API key is configured.';
  return keyPrint(key) === approved ? null : 'The configured Semrush key is not the one approved for this dashboard.';
}

const ENDED = {
  missing: 'Semrush did not report the units left, so further requests are stopped.',
  increase: 'Semrush reported more units than expected. The subscription may have renewed, or the confirmed balance belongs to another account.',
  mismatch: 'The confirmed balance does not match the units of this API key.',
  external: 'Other projects are using the same Semrush units, so further requests are stopped.',
  reserve: 'The units reserved for other projects are reached.',
  uncertain: 'The cost of the last request is not known, so further requests are stopped.',
  refused: 'Semrush refused the last request, so further requests are stopped.',
} as const;
export type BalanceEnd = keyof typeof ENDED;
export type BalanceCheck = {
  keyPrint: string; keySuffix: string; confirmedUnits: number; confirmedAt: string;
  /** The units that should be left now. */ expected: number; /** When an answer showed that the balance belongs to the key. */ verifiedAt: string | null;
  /** Units used elsewhere since the confirmation. */ external: number; ended: BalanceEnd | null;
};
const units = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAXIMUM_BALANCE;
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
/** A damaged record counts as no confirmation. */
function read(ledger: UnitLedger): BalanceCheck | null {
  const item = ledger.balanceCheck as BalanceCheck | undefined;
  return item && typeof item.keyPrint === 'string' && units(item.confirmedUnits) && units(item.expected) && units(item.external) && date(item.confirmedAt) && (item.verifiedAt === null || date(item.verifiedAt)) && (item.ended === null || item.ended in ENDED) ? item : null;
}
const until = (check: BalanceCheck) => Date.parse(check.confirmedAt) + CONFIRMATION_MINUTES * 60_000;

/** Why nothing can be requested with the stored confirmation; null when it can be used. */
function problem(check: BalanceCheck | null, now = Date.now()): { reason: string; message: string } | null {
  if (!check) return { reason: 'balance not confirmed', message: 'An administrator has to confirm the units left in the Semrush account first.' };
  if (check.keyPrint !== keyPrint()) return { reason: 'the API key changed', message: 'The Semrush API key changed, so the balance has to be confirmed again.' };
  if (check.ended) return { reason: `balance stopped: ${check.ended}`, message: `${ENDED[check.ended]} Check the account and confirm the balance again.` };
  if (now >= until(check) || now < Date.parse(check.confirmedAt) - 60_000) return { reason: 'the confirmation has expired', message: 'The confirmed balance is older than 15 minutes. Confirm it again.' };
  return null;
}

type Fail = (reason: string, message?: string) => Error;
/** The rules inside the atomic changes of the ledger. */
export const balanceGuard = (fail: Fail) => ({
  reserve(ledger: UnitLedger, entry: LedgerEntry) {
    const check = read(ledger); const issue = problem(check); if (issue) throw fail(issue.reason, issue.message);
    if (ledger.entries.some(item => item.status === 'reserved')) throw fail('another request is in progress', 'Another Semrush request is in progress. Requests are made one at a time.');
    if (!check!.verifiedAt && entry.reserved > VERIFICATION_MAXIMUM) throw fail(`verification first: ${entry.reserved} > ${VERIFICATION_MAXIMUM}`, `Request the domain overview first. It costs up to ${VERIFICATION_MAXIMUM} units and shows whether the confirmed balance belongs to this API key.`);
    if (check!.expected - entry.reserved < semrushReserve()) throw fail(`reserve: ${check!.expected} - ${entry.reserved} < ${semrushReserve()}`, `This request would use units reserved for other projects (${semrushReserve().toLocaleString('en-US')}).`);
  },
  settle(ledger: UnitLedger, entry: LedgerEntry, outcome: Outcome) {
    const check = read(ledger); if (!check) return;
    const end = (reason: BalanceEnd) => { check.ended ??= reason; };
    if (outcome.kind === 'released') return end('refused');
    if (outcome.kind === 'uncertain') { check.expected = Math.max(check.expected - entry.reserved, 0); return end('uncertain'); }
    const expected = check.expected - outcome.units;
    if (!units(outcome.balance)) { check.expected = Math.max(expected, 0); return end('missing'); }
    const external = expected - outcome.balance; check.expected = outcome.balance;
    if (external < 0) return end('increase');
    entry.external = external; check.external += external;
    if (!check.verifiedAt) { if (external > VERIFICATION_TOLERANCE) return end('mismatch'); check.verifiedAt = new Date().toISOString(); }
    if (check.external > EXTERNAL_LIMIT) return end('external');
    if (outcome.balance < semrushReserve()) end('reserve');
  },
});

/** `key`: the fingerprint of the key the administrator saw on the page. */
export type BalanceInput = { units: number; key: string };
/** Records what an administrator read in the Semrush account. Runs inside an atomic change of the ledger. */
export function confirmBalance(ledger: UnitLedger, input: BalanceInput, fail: Fail): UnitLedger {
  const now = Date.now(); const key = semrushKeyProblem(); if (key) throw fail('not the approved key', key);
  if (input.key !== keyPrint()) throw fail('another key was confirmed', 'The API key changed in the meantime. Load this page again.');
  if (ledger.halted) throw fail(`stopped: ${ledger.halted}`, 'Paid Semrush requests are stopped until an administrator has checked an unexpected cost.');
  if (!units(input.units)) throw fail('balance not readable', 'Enter the units left as a whole number.');
  // An answer that never came keeps its full cost, as in every reservation.
  for (const item of ledger.entries) if (item.status === 'reserved') { if (now - Date.parse(item.createdAt) <= INTERRUPTED_AFTER) throw fail('a request is in progress', 'A Semrush request is in progress. Confirm the balance when it has finished.'); item.status = 'uncertain'; item.settledAt = new Date(now).toISOString(); item.note = 'interrupted'; }
  if (input.units - VERIFICATION_MAXIMUM < semrushReserve()) throw fail(`reserve: ${input.units} - ${VERIFICATION_MAXIMUM} < ${semrushReserve()}`, `The account has no units above the ${semrushReserve().toLocaleString('en-US')} reserved for other projects.`);
  const before = read(ledger); const known = before && before.keyPrint === keyPrint() ? before : null; const change = known ? known.expected - input.units : null;
  // The key and the account are known to belong together for a day, unless something did not fit. The overview that
  // verifies them can only be requested once a day, and a balance above the expected one has to be verified again.
  const verified = known?.verifiedAt && [null, 'external', 'reserve'].includes(known.ended) && now - Date.parse(known.verifiedAt) < DAY && change! >= 0 && change! <= EXTERNAL_LIMIT ? known.verifiedAt : null;
  const at = new Date(now).toISOString(); const balanceCheck: BalanceCheck = { keyPrint: keyPrint(), keySuffix: keySuffix()!, confirmedUnits: input.units, confirmedAt: at, expected: input.units, verifiedAt: verified, external: 0, ended: null };
  const detail = `${input.units} units, key …${balanceCheck.keySuffix}${change === null ? '' : change >= 0 ? `, ${change} used elsewhere since ${before!.confirmedAt}` : `, ${-change} more than expected`}`;
  return { ...ledger, balanceCheck, audit: [...(ledger.audit ?? []), { at, action: 'balance confirmed', detail }] };
}

export type BalanceStatus = {
  key: { suffix: string | null; fingerprint: string; approved: boolean }; ready: boolean; verified: boolean; message: string; reserve: number; verificationMaximum: number; used: number; usedToday: number;
  confirmedUnits: number | null; confirmedUntil: string | null; expected: number | null; external: number | null;
};
/** For administrators only: it shows the units of the whole account. */
export function balanceStatus(ledger: UnitLedger): BalanceStatus {
  const check = read(ledger); const key = semrushKeyProblem(); const issue = key ? { message: key } : ledger.halted ? { message: 'Paid Semrush requests are stopped until an administrator has checked an unexpected cost.' } : problem(check); const same = check?.keyPrint === keyPrint() ? check : null;
  return {
    key: { suffix: keySuffix(), fingerprint: keyPrint(), approved: key === null }, ready: !issue, verified: Boolean(!issue && check?.verifiedAt), reserve: semrushReserve(), verificationMaximum: VERIFICATION_MAXIMUM, used: unitsUsed(ledger), usedToday: unitsUsedOn(ledger),
    message: issue?.message ?? (check!.verifiedAt ? 'The balance is confirmed and belongs to this API key.' : `The balance is confirmed. Request the domain overview first: it costs up to ${VERIFICATION_MAXIMUM} units and shows whether the balance belongs to this API key.`),
    confirmedUnits: same?.confirmedUnits ?? null, confirmedUntil: same ? new Date(until(same)).toISOString() : null, expected: same?.expected ?? null, external: same?.external ?? null,
  };
}
/** The units that should be left, before anything is sent. The same rules apply again when the units are reserved. */
export function expectedBalance(ledger: UnitLedger, fail: Fail): number {
  const check = read(ledger); const issue = problem(check); if (issue) throw fail(issue.reason, issue.message); return check!.expected;
}

type Json = Record<string, unknown>; const object = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;
/**
 * Cost and balance named in an answer. Only the places where Semrush puts them count, never a value somewhere in
 * the data; a value that is not a whole number, or differs between two places, counts as missing.
 */
export function answerUsage(answer: unknown): { api_units?: number; api_units_left?: number } {
  const result = object(object(answer)?.result); if (!result) return {};
  const texts = (Array.isArray(result.content) ? result.content : []).map(item => { try { return object(JSON.parse(String(object(item)?.text))); } catch { return null; } });
  const found = [object(result.structuredContent), result, ...texts].map(item => object(object(item?.metadata)?.usage)).filter((item): item is Json => item !== null);
  const one = (name: string) => { const values = found.filter(item => item[name] !== undefined).map(item => item[name]); return values.length && values.every(value => units(value) && value === values[0]) ? values[0] as number : undefined; };
  const [cost, left] = [one('api_units'), one('api_units_left')]; return { ...(cost === undefined ? {} : { api_units: cost }), ...(left === undefined ? {} : { api_units_left: left }) };
}
