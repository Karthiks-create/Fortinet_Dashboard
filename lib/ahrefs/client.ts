import { ahrefsFreeRequestsEnabled, ahrefsPaidRequestsEnabled } from '../provider-access';
import { redisBatch, sharedKey, sharedStoreEnabled } from '../shared-store';
import { AhrefsBudgetError, reserveUnits, settleUnits } from './budget';
import { FREE_ENDPOINTS, maximumUnits, requestFingerprint, type FreeEndpoint, type Params } from './catalog';

/**
 * Ahrefs API v3. Two separate doors: `ahrefsFree` for requests that cost nothing, `ahrefsPaid` for
 * everything else. Nothing is ever repeated automatically. The key is only sent to Ahrefs.
 */
export type AhrefsErrorKind = 'disabled' | 'confirmation' | 'limit' | 'authorization' | 'unavailable' | 'incomplete';
export class AhrefsError extends Error { constructor(readonly kind: AhrefsErrorKind, message: string, readonly detail = '') { super(message); this.name = 'AhrefsError'; } }
const DISABLED = 'Live Ahrefs requests are switched off. Reports use stored data.';

const testUrl = () => { const value = process.env.AHREFS_TEST_BASE_URL?.trim(); return value && /^http:\/\/127\.0\.0\.1:\d+$/.test(value) && !process.env.VERCEL ? value : null; };
type Reply = { status: number; data: unknown; units: number | null };

/** One request. Throws only when no answer arrived. */
async function send(endpoint: string, params: Params): Promise<Reply> {
  const url = new URL(`${testUrl() ?? 'https://api.ahrefs.com'}/v3${endpoint}`); for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  const response = await fetch(url, { headers: { authorization: `Bearer ${process.env.AHREFS_API_KEY!.trim()}`, accept: 'application/json' }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60_000) });
  const header = response.headers.get('x-api-units-cost-total-actual'); const units = header !== null && /^\d+$/.test(header.trim()) ? Number(header) : null;
  return { status: response.status, units, data: await response.json().catch(() => null) };
}

const globalState = globalThis as typeof globalThis & { __ahrefs?: { sent: number[]; halted: string | null } };
const state = (globalState.__ahrefs ??= { sent: [], halted: null });
export function resetAhrefsClient() { state.sent = []; state.halted = null; }
const PER_MINUTE = 30; // Ahrefs allows 60 for the whole workspace

async function countRequest() {
  const now = Date.now(); state.sent = state.sent.filter(time => now - time < 60_000);
  let sent = state.sent.length + 1;
  // Other instances count too. This limit protects comfort, not money, so it works without shared storage as well.
  if (sharedStoreEnabled()) { const key = sharedKey('ahrefs', 'minute', String(Math.floor(now / 60_000))); const [count] = await redisBatch([['INCR', key], ['EXPIRE', key, 120]]).catch(() => [sent]); sent = Math.max(sent, Number(count)); }
  if (sent > PER_MINUTE) throw new AhrefsError('limit', 'Too many Ahrefs requests in a short time. Please try again in a minute.');
  state.sent.push(now);
}
const failure = (reply: Reply) => reply.status === 401 || reply.status === 403 ? new AhrefsError('authorization', 'Ahrefs refused access. An administrator needs to check the connection.', String(reply.status)) : reply.status === 429 ? new AhrefsError('limit', 'Ahrefs is receiving too many requests. Please try again in a minute.', '429') : new AhrefsError('unavailable', 'Ahrefs did not answer as expected. Please try again later.', String(reply.status));

/** Requests that cost nothing. If Ahrefs ever charges for one, no more are sent until the server restarts. */
export async function ahrefsFree(endpoint: FreeEndpoint, params: Params = {}): Promise<unknown> {
  if (!ahrefsFreeRequestsEnabled()) throw new AhrefsError('disabled', DISABLED);
  if (!(FREE_ENDPOINTS as readonly string[]).includes(endpoint)) throw new AhrefsError('disabled', 'This is not a free Ahrefs request.', endpoint);
  if (state.halted) throw new AhrefsError('disabled', DISABLED, state.halted);
  await countRequest();
  const reply = await send(endpoint, params).catch(() => { throw new AhrefsError('unavailable', 'Ahrefs did not answer. Please try again later.', 'no answer'); });
  if (reply.units !== null && reply.units > 0) { state.halted = `${endpoint} was charged ${reply.units} units`; console.error(`[ahrefs] free requests stopped: ${state.halted}`); }
  if (reply.status !== 200) throw failure(reply);
  return reply.data;
}

export type Usage = { workspaceLimit: number; workspaceUsed: number; keyUsed: number; keyLimit: number | null; resetsAt: string };
export async function ahrefsUsage(): Promise<Usage> {
  const raw = (await ahrefsFree('/subscription-info/limits-and-usage') as { limits_and_usage?: Record<string, unknown> } | null)?.limits_and_usage ?? {};
  const usage = { workspaceLimit: raw.units_limit_workspace, workspaceUsed: raw.units_usage_workspace, keyUsed: raw.units_usage_api_key, keyLimit: raw.units_limit_api_key ?? null, resetsAt: String(raw.usage_reset_date ?? '') };
  if (![usage.workspaceLimit, usage.workspaceUsed, usage.keyUsed].every(value => typeof value === 'number')) throw new AhrefsBudgetError('usage at Ahrefs is unknown');
  return usage as Usage;
}

export type PaidOptions = { /** The maximum the person agreed to; must be the calculated maximum. */ confirmedUnits: number; interactionId?: string; refresh?: boolean };
export async function ahrefsPaid(endpoint: string, params: Params, options: PaidOptions): Promise<{ data: unknown; units: number | null; maximum: number }> {
  if (!ahrefsPaidRequestsEnabled()) throw new AhrefsError('disabled', DISABLED);
  const maximum = maximumUnits(endpoint, params);
  if (options.confirmedUnits !== maximum) throw new AhrefsError('confirmation', `This request can use up to ${maximum} Ahrefs units and needs to be confirmed.`);
  const providerReadAt = new Date().toISOString(); const usage = await ahrefsUsage();
  // Past the allowance, plans with pay-as-you-go are charged money.
  if (usage.workspaceUsed + maximum > usage.workspaceLimit) throw new AhrefsBudgetError('workspace allowance used up');
  const entry = await reserveUnits({ fingerprint: requestFingerprint(endpoint, params), endpoint, maximum, providerUsed: usage.keyUsed, providerReadAt, interactionId: options.interactionId, refresh: options.refresh });
  let reply: Reply;
  try { await countRequest(); } catch (error) { await settleUnits(entry.id, { kind: 'released', note: 'not sent' }); throw error; }
  try { reply = await send(endpoint, params); } catch { await settleUnits(entry.id, { kind: 'uncertain', note: 'no answer' }); throw new AhrefsError('unavailable', 'Ahrefs did not answer. The units are counted as used, and the request is not repeated.', 'no answer'); }
  // Only a clear refusal counts as free. Without a cost in the answer the full maximum stays booked.
  const refused = [400, 401, 403, 404, 429].includes(reply.status);
  await settleUnits(entry.id, reply.units !== null ? { kind: 'settled', units: reply.units } : refused ? { kind: 'released', note: `refused (${reply.status})` } : { kind: 'uncertain', note: `no cost reported (${reply.status})` });
  if (reply.status !== 200) throw failure(reply);
  return { data: reply.data, units: reply.units, maximum };
}
