/** Keeps the reason, so that a missing permission is not reported as an outage. */
export class ReportRequestError extends Error {
  constructor(message: string, readonly status: number, readonly kind?: string) { super(message); this.name = 'ReportRequestError'; }
}

type CacheEntry = { expires: number; value: unknown };
type InFlightEntry = {
  promise: Promise<unknown>;
  controller: AbortController;
  consumers: number;
  settled: boolean;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, InFlightEntry>();
const maxAgeMs = 60_000;

function abortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const error = new Error('The report request was cancelled.');
  error.name = 'AbortError';
  return error;
}

function startRequest<T>(url: string, errorMessage: string): InFlightEntry {
  const controller = new AbortController();
  const promise = fetch(url, { signal: controller.signal }).then(async response => {
    const body = await response.json() as T & { error?: string };
    if (!response.ok) throw new ReportRequestError(body.error ?? errorMessage, response.status, (body as { kind?: string }).kind);
    // Large reports are streamed as they are stored, so the server says in a header whether it reused one.
    const origin = response.headers?.get?.('x-data-origin');
    const fetchedAt = response.headers?.get?.('x-retrieved-at');
    if (origin && body && typeof body === 'object') Object.assign(body, { origin, ...(fetchedAt ? { fetchedAt } : {}) });
    for (const [known, entry] of cache) if (entry.expires <= Date.now()) cache.delete(known);
    cache.set(url, { expires: Date.now() + maxAgeMs, value: body });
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

/** Small client-side JSON cache for identical report requests. */
export async function fetchJsonCached<T>(url: string, signal: AbortSignal, errorMessage: string): Promise<T> {
  const cached = cache.get(url);
  if (cached && cached.expires > Date.now()) return reused(cached.value as T);
  if (cached) cache.delete(url);

  if (signal.aborted) return Promise.reject(abortError(signal.reason));

  let entry = inFlight.get(url);
  if (!entry || entry.controller.signal.aborted) {
    if (entry && inFlight.get(url) === entry) inFlight.delete(url);
    entry = startRequest<T>(url, errorMessage);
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

export function invalidateCachedJson(prefix: string) {
  for (const url of cache.keys()) if (url.startsWith(prefix)) cache.delete(url);
}
