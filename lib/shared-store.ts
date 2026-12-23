/**
 * Shared storage for serverless hosting (Upstash Redis over its REST API).
 *
 * Vercel runs several short-lived copies of the application, so anything that
 * guards money or access, or that a later request needs, cannot live in memory
 * or on disk there. On Vercel this store is used whenever it is connected.
 * Everywhere else files and memory are used, unless SHARED_STORAGE=redis says
 * otherwise, so local work and tests never touch the live store by accident.
 */
export class SharedStoreError extends Error {
  constructor(readonly reason: string) { super('Shared storage is unavailable.'); this.name = 'SharedStoreError'; }
}

export const serverless = () => Boolean(process.env.VERCEL);

function credentials() {
  const [url, token] = process.env.KV_REST_API_URL ? [process.env.KV_REST_API_URL, process.env.KV_REST_API_TOKEN] : [process.env.UPSTASH_REDIS_REST_URL, process.env.UPSTASH_REDIS_REST_TOKEN];
  return url?.trim() && token?.trim() ? { url: url.trim().replace(/\/+$/, ''), token: token.trim() } : null;
}
export const sharedStoreEnabled = () => (serverless() || process.env.SHARED_STORAGE === 'redis') && credentials() !== null;
/** Serverless hosting without shared storage: sign-in and paid requests must stay off. */
export const sharedStoreMissing = () => (serverless() || process.env.SHARED_STORAGE === 'redis') && credentials() === null;

export const sharedKey = (...parts: string[]) => [process.env.SHARED_STORAGE_PREFIX || 'fortinet', ...parts].join(':');

export type RedisCommand = (string | number)[];
type Reply = { result?: unknown; error?: string };

/** Never includes the address or the token in an error. */
async function send(path: string, body: unknown): Promise<unknown> {
  const access = credentials();
  if (!access) throw new SharedStoreError('not configured');
  let response: Response; let reply: unknown;
  try {
    response = await fetch(`${access.url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${access.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    reply = await response.json();
  } catch (error) { throw new SharedStoreError(error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'connection failed'); }
  if (!response.ok) throw new SharedStoreError(`refused (${response.status}${typeof (reply as Reply)?.error === 'string' ? `: ${(reply as Reply).error!.slice(0, 80)}` : ''})`);
  return reply;
}
function resultOf(reply: unknown) {
  const { result, error } = (reply ?? {}) as Reply;
  if (error) throw new SharedStoreError(error.slice(0, 80));
  return result ?? null;
}

export async function redis(command: RedisCommand) { return resultOf(await send('', command)); }

/** For commands that change nothing: one more attempt after a connection problem. */
export async function redisRead(command: RedisCommand) {
  try { return await redis(command); } catch { return redis(command); }
}

/** Several commands in one request; fails when any of them fails. `atomic`: all or none become visible. */
export async function redisBatch(commands: RedisCommand[], atomic = false): Promise<unknown[]> {
  if (!commands.length) return [];
  const replies = await send(atomic ? '/multi-exec' : '/pipeline', commands);
  if (!Array.isArray(replies) || replies.length !== commands.length) throw new SharedStoreError('unexpected reply');
  return replies.map(resultOf);
}

/** Runs a script atomically in the store. */
export const redisScript = (script: string, keys: string[], args: (string | number)[]) => redis(['EVAL', script, keys.length, ...keys, ...args]);
