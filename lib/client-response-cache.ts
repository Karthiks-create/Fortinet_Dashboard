/** Keeps the reason, so that a missing permission is not reported as an outage. */
export class ReportRequestError extends Error {
  constructor(message: string, readonly status: number, readonly kind?: string) { super(message); this.name = 'ReportRequestError'; }
}

type CacheEntry = { expires: number; value: unknown; rows: number };
type InFlightEntry = {
  promise: Promise<unknown>;
  controller: AbortController;
  consumers: number;
  settled: boolean;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, InFlightEntry>();
/** Changes at sign-out, so that an answer still on its way is not kept. */
let generation = 0;
const defaultAgeMs = 60_000;
/** Rows kept in all; the oldest answers go first. */
const MAX_ROWS = 400_000;
const rowsOf = (value: unknown) => { const rows = (value as { rows?: unknown } | null)?.rows; return Array.isArray(rows) ? rows.length : 0; };

function keep(url: string, value: unknown, maxAgeMs: number) {
  for (const [known, entry] of cache) if (entry.expires <= Date.now()) cache.delete(known);
  cache.delete(url); cache.set(url, { expires: Date.now() + maxAgeMs, value, rows: rowsOf(value) });
  let rows = 0; for (const entry of cache.values()) rows += entry.rows;
  for (const [known, entry] of cache) { if (rows <= MAX_ROWS) break; rows -= entry.rows; if (entry.rows) cache.delete(known); }
}

function abortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const error = new Error('The report request was cancelled.');
  error.name = 'AbortError';
  return error;
}

function startRequest<T>(url: string, errorMessage: string, maxAgeMs: number, keepAs: string): InFlightEntry {
  const begun = generation;
  const controller = new AbortController();
  const promise = fetch(url, { signal: controller.signal }).then(async response => {
    const body = await response.json() as T & { error?: string };
    if (!response.ok) throw new ReportRequestError(body.error ?? errorMessage, response.status, (body as { kind?: string }).kind);
    // Large reports are streamed as they are stored, so the server says in a header whether it reused one.
    const origin = response.headers?.get?.('x-data-origin');
    const fetchedAt = response.headers?.get?.('x-retrieved-at');
    if (origin && body && typeof body === 'object') Object.assign(body, { origin, ...(fetchedAt ? { fetchedAt } : {}) });
    if (begun === generation) keep(keepAs, body, maxAgeMs);
    return body;
  });
  const entry: InFlightEntry = { promise, controller, consumers: 0, settled: false };
  inFlight.set(url, entry);
  promise.then(
    () => { entry.settled = true; if (inFlight.get(url) === entry) inFlight.delete(url); },
    () => { entry.settled = true; if (inFlight.get(url) === entry) inFlight.delete(url); },
  );
  return entry;
}

/** A report that was live when it arrived is a copy when it is shown again. */
const reused = <T>(value: T): T => (value && typeof value === 'object' && (value as { origin?: string }).origin === 'live' ? { ...value, origin: 'cache' } : value);

/** Small client-side JSON cache for identical report requests. `keepAs`: the address whose copy this answer replaces. */
export async function fetchJsonCached<T>(url: string, signal: AbortSignal, errorMessage: string, { maxAgeMs = defaultAgeMs, keepAs = url }: { maxAgeMs?: number; keepAs?: string } = {}): Promise<T> {
  const cached = cache.get(url);
  if (cached && cached.expires > Date.now()) return reused(cached.value as T);
  if (cached) cache.delete(url);

  if (signal.aborted) return Promise.reject(abortError(signal.reason));

  let entry = inFlight.get(url);
  if (!entry || entry.controller.signal.aborted) {
    if (entry && inFlight.get(url) === entry) inFlight.delete(url);
    entry = startRequest<T>(url, errorMessage, maxAgeMs, keepAs);
  }

  entry.consumers += 1;
  return new Promise<T>((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', onAbort);
      entry!.consumers = Math.max(0, entry!.consumers - 1);
      if (entry!.consumers === 0 && !entry!.settled) entry!.controller.abort();
    };
    const onAbort = () => {
      release();
      reject(abortError(signal.reason));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry!.promise.then(
      value => { if (!released) { release(); resolve(value as T); } },
      error => { if (!released) { release(); reject(error); } },
    );
  });
}

/** At sign-out nothing of a report stays in the page. */
export function clearCachedJson() { generation += 1; cache.clear(); }

export function invalidateCachedJson(prefix: string) {
  for (const url of cache.keys()) if (url.startsWith(prefix)) cache.delete(url);
}
