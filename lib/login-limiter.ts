import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { envNumber } from './memory-budget';
import { redisScript, serverless, sharedKey, sharedStoreEnabled } from './shared-store';

/**
 * Limits failed sign-ins per client address, plus a much higher limit for all
 * addresses together (the password is shared, so guesses could be spread out).
 * In memory for a single instance; counted in shared storage on serverless hosting.
 */
type Window = { failures: number; resets: number };
const globalWindows = globalThis as typeof globalThis & { __loginFailures?: Map<string, Window> };
const windows = (globalWindows.__loginFailures ??= new Map());
const MAX_TRACKED = 10_000;
const EVERYONE = 'all';

/** Sign-in and administrator access are counted apart, so that attempts at one do not lock the other. */
export type Attempts = { name: string; perClient: () => number; overall: () => number };
const windowMs = () => envNumber('LOGIN_WINDOW_MINUTES', 15, 1, 1440) * 60_000;
const perClient = () => envNumber('LOGIN_MAX_FAILURES', 10, 1, 1000);
const overall = () => envNumber('LOGIN_MAX_FAILURES_TOTAL', 200, 1, 100_000);
const SIGN_IN: Attempts = { name: 'sign-in', perClient, overall };
export const ADMIN_ATTEMPTS: Attempts = { name: 'admin', perClient: () => 5, overall: () => 25 };
const own = (client: string, area: Attempts) => (area === SIGN_IN ? client : `${area.name}:${client}`);

/** The address set by our own reverse proxy (or by Vercel, which overwrites x-forwarded-for); client-supplied headers are ignored unless TRUST_PROXY=true. */
export function clientAddress(headers: Headers) {
  if (!serverless() && process.env.TRUST_PROXY !== 'true') return 'direct';
  const address = (serverless() ? (headers.get('x-forwarded-for') ?? '').split(',')[0] : headers.get('x-real-ip') ?? '').trim();
  const version = isIP(address);
  if (!version) return 'unknown';
  if (version === 4) return address;
  if (/^::ffff:\d+\./i.test(address)) return address.slice(7);
  // One IPv6 customer usually controls a whole /64 network.
  const [head, tail] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : []; const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(8 - left.length - right.length, 0)).fill('0'), ...right];
  return `${groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

function active(key: string, now: number) {
  const entry = windows.get(key);
  if (entry && entry.resets <= now) { windows.delete(key); return undefined; }
  return entry;
}

/** Seconds to wait before another attempt, or 0 when one is allowed. */
export function loginWaitSeconds(client: string, now = Date.now(), area = SIGN_IN) {
  const mine = active(own(client, area), now); const all = active(own(EVERYONE, area), now);
  const until = Math.max(mine && mine.failures >= area.perClient() ? mine.resets : 0, all && all.failures >= area.overall() ? all.resets : 0);
  return until ? Math.max(Math.ceil((until - now) / 1000), 1) : 0;
}

export function recordLoginFailure(client: string, now = Date.now(), area = SIGN_IN) {
  if (windows.size >= MAX_TRACKED) {
    for (const key of [...windows.keys()]) active(key, now);
    for (const key of windows.keys()) { if (windows.size < MAX_TRACKED) break; if (key !== EVERYONE && key !== own(EVERYONE, ADMIN_ATTEMPTS)) windows.delete(key); }
  }
  for (const key of [own(client, area), own(EVERYONE, area)]) {
    const entry = active(key, now);
    if (entry) entry.failures += 1; else windows.set(key, { failures: 1, resets: now + windowMs() });
  }
}
export function recordLoginSuccess(client: string, area = SIGN_IN) { windows.delete(own(client, area)); }

// ---------------------------------------------------------------- used by the sign-in route

/** Counts the attempt before the password is checked, so parallel guesses cannot pass the limit together. */
const ADMIT = `
local own = tonumber(redis.call('GET', KEYS[1]) or '0')
local all = tonumber(redis.call('GET', KEYS[2]) or '0')
local wait = 0
if own >= tonumber(ARGV[1]) then wait = math.max(wait, redis.call('TTL', KEYS[1]), 1) end
if all >= tonumber(ARGV[2]) then wait = math.max(wait, redis.call('TTL', KEYS[2]), 1) end
if wait > 0 then return wait end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], ARGV[3]) end
return 0`;
const FORGIVE = `
redis.call('DEL', KEYS[1])
if tonumber(redis.call('GET', KEYS[2]) or '0') > 0 then redis.call('DECR', KEYS[2]) end
return 1`;
/** Addresses are stored only as a keyed hash. */
const sharedKeys = (client: string, area: Attempts) => [sharedKey(area.name, createHmac('sha256', process.env.AUTH_SESSION_SECRET ?? '').update(client).digest('base64url').slice(0, 32)), sharedKey(area.name, EVERYONE)];

/** Seconds to wait, or 0 when this attempt may proceed. Throws when shared storage cannot be reached. */
export async function admitLogin(client: string, area = SIGN_IN): Promise<number> {
  if (!sharedStoreEnabled()) return loginWaitSeconds(client, Date.now(), area);
  return Number(await redisScript(ADMIT, sharedKeys(client, area), [area.perClient(), area.overall(), Math.ceil(windowMs() / 1000)]));
}
export async function loginFailed(client: string, area = SIGN_IN) { if (!sharedStoreEnabled()) recordLoginFailure(client, Date.now(), area); }
export async function loginSucceeded(client: string, area = SIGN_IN) {
  if (!sharedStoreEnabled()) { recordLoginSuccess(client, area); return; }
  await redisScript(FORGIVE, sharedKeys(client, area), []);
}
export function trackedClients() { return windows.size; }
export function resetLoginLimiterForTests() { windows.clear(); }
