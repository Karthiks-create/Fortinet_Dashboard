import { boundedStore, envNumber, heapPressure, MB } from './memory-budget';

/**
 * Limits how many large retrievals (tens of thousands of Search Console rows)
 * are processed at the same time. Others wait briefly in a queue; when the
 * queue is full or memory is nearly exhausted, the request is declined with a
 * clear message instead of putting the whole server at risk.
 */
export const BUSY_MESSAGE = 'Several large reports are being prepared right now. Please try again in a minute.';
export class ServerBusyError extends Error { constructor(readonly reason: string) { super(BUSY_MESSAGE); this.name = 'ServerBusyError'; } }

type GateState = { active: number; waiting: { start: () => void }[] };
const globalGate = globalThis as typeof globalThis & { __largeRequestGate?: GateState };
const gate = (globalGate.__largeRequestGate ??= { active: 0, waiting: [] });

const concurrency = () => envNumber('LARGE_REQUEST_CONCURRENCY', 2, 1, 16);
const queueLength = () => envNumber('LARGE_REQUEST_QUEUE', 12, 0, 200);
const waitMs = () => envNumber('LARGE_REQUEST_WAIT_SECONDS', 45, 0, 300) * 1000;

export function gateUsage() { return { active: gate.active, waiting: gate.waiting.length }; }

export async function withLargeRequestSlot<T>(work: () => Promise<T>): Promise<T> {
  if (gate.active < concurrency()) gate.active += 1;
  else {
    if (gate.waiting.length >= queueLength()) throw new ServerBusyError('queue full');
    await new Promise<void>((resolve, reject) => {
      const entry = { start: () => { clearTimeout(timer); resolve(); } }; // the finishing request hands over its slot
      const timer = setTimeout(() => { gate.waiting.splice(gate.waiting.indexOf(entry), 1); reject(new ServerBusyError('waited too long')); }, waitMs());
      gate.waiting.push(entry);
    });
  }
  try {
    if (heapPressure() > 0.8) gscCacheStore().clear(); // retrieved again when needed
    if (heapPressure() > 0.92) throw new ServerBusyError('memory nearly exhausted');
    return await work();
  } finally {
    const next = gate.waiting.shift();
    if (next) next.start(); else gate.active -= 1;
  }
}

/** Search Console rows kept for follow-up questions about the same period. */
export function gscCacheStore() {
  return boundedStore<unknown>('gsc-cache', { maxBytes: () => envNumber('GSC_CACHE_MAX_MB', process.env.VERCEL ? 192 : 384, 1, 4096) * MB, maxEntries: 500, ttlMs: () => envNumber('GSC_CACHE_TTL_MINUTES', 30, 1, 720) * 60_000 });
}
