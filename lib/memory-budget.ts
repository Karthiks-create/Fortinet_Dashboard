import v8 from 'node:v8';

/**
 * In-memory stores limited by size, not only by entry count.
 *
 * - Entries expire after a time and the least recently used are evicted first
 *   when the size limit is reached.
 * - A leased entry (an active download) is never evicted.
 * - Data shared by several entries (the same retrieved rows in two answers) is
 *   counted, and held, once.
 * - One timer removes expired entries from every store, so memory is released
 *   even when nobody asks another question.
 */
export type StoreLimits = { maxBytes: () => number; maxEntries: number; ttlMs: () => number };
type SharedPart = { key: string; bytes: number };
type Entry<T> = { value: T; bytes: number; shared?: SharedPart; expires: number; leases: number };

export const MB = 1024 * 1024;
export function envNumber(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

export class BoundedStore<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly shared = new Map<string, { bytes: number; users: number }>();
  private total = 0;
  constructor(readonly name: string, private readonly limits: StoreLimits) {}

  get bytes() { return this.total; }
  get size() { return this.entries.size; }

  /** Returns false when the entry alone is larger than the whole limit (it is then not stored). */
  set(key: string, value: T, bytes: number, options: { shared?: SharedPart; now?: number } = {}): boolean {
    const now = options.now ?? Date.now();
    this.sweep(now);
    this.delete(key);
    const max = this.limits.maxBytes();
    if (bytes + (options.shared?.bytes ?? 0) > max) return false;
    const added = () => bytes + (options.shared && !this.shared.has(options.shared.key) ? options.shared.bytes : 0);
    this.evictUntil(() => this.total + added() <= max && this.entries.size < this.limits.maxEntries);
    this.entries.set(key, { value, bytes, shared: options.shared, expires: now + this.limits.ttlMs(), leases: 0 });
    this.total += bytes;
    if (options.shared) {
      const part = this.shared.get(options.shared.key);
      if (part) part.users += 1;
      else { this.shared.set(options.shared.key, { bytes: options.shared.bytes, users: 1 }); this.total += options.shared.bytes; }
    }
    return true;
  }

  /** Marks the entry as recently used; `extend` also restarts its lifetime. */
  get(key: string, options: { now?: number; extend?: boolean } = {}): T | undefined {
    const now = options.now ?? Date.now();
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= now) { if (!entry.leases) this.delete(key); return undefined; }
    if (options.extend) entry.expires = now + this.limits.ttlMs();
    this.entries.delete(key); this.entries.set(key, entry);
    return entry.value;
  }

  /** Keeps an entry in place until the returned function is called (safe to call more than once). */
  lease(key: string): () => void {
    const entry = this.entries.get(key);
    if (!entry) return () => undefined;
    entry.leases += 1;
    let released = false;
    return () => { if (!released) { released = true; entry.leases -= 1; } };
  }

  delete(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.total -= entry.bytes;
    if (entry.shared) {
      const part = this.shared.get(entry.shared.key);
      if (part && (part.users -= 1) === 0) { this.shared.delete(entry.shared.key); this.total -= part.bytes; }
    }
  }

  deleteWhere(match: (value: T) => boolean) { for (const [key, entry] of [...this.entries]) if (match(entry.value)) this.delete(key); }
  sweep(now = Date.now()) { for (const [key, entry] of [...this.entries]) if (entry.expires <= now && !entry.leases) this.delete(key); }
  clear() { this.entries.clear(); this.shared.clear(); this.total = 0; }

  private evictUntil(fits: () => boolean) {
    for (const [key, entry] of [...this.entries]) { if (fits()) return; if (!entry.leases) this.delete(key); }
  }
}

// Next.js bundles each route separately; globalThis is shared by every bundle in the server process.
const globalStores = globalThis as typeof globalThis & { __boundedStores?: Map<string, BoundedStore<unknown>>; __boundedStoreTimer?: NodeJS.Timeout };
const stores = (globalStores.__boundedStores ??= new Map());

export function boundedStore<T>(name: string, limits: StoreLimits): BoundedStore<T> {
  let store = stores.get(name) as BoundedStore<T> | undefined;
  if (!store) { store = new BoundedStore<T>(name, limits); stores.set(name, store as BoundedStore<unknown>); }
  if (!globalStores.__boundedStoreTimer) { globalStores.__boundedStoreTimer = setInterval(() => sweepAll(), 60_000); globalStores.__boundedStoreTimer.unref(); }
  return store;
}

export function sweepAll(now = Date.now()) { for (const store of stores.values()) store.sweep(now); }
export function storeUsage() { return [...stores.values()].map(store => ({ name: store.name, entries: store.size, megabytes: Math.round((store.bytes / MB) * 10) / 10 })); }

/** Share of the JavaScript heap limit in use (0–1). */
export function heapPressure() { return process.memoryUsage().heapUsed / v8.getHeapStatistics().heap_size_limit; }

// ---------------------------------------------------------------- size estimates

/** Bytes a string occupies in V8 (one byte per character for Latin text, two otherwise). */
export function stringBytes(text: string) {
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) > 255) return 24 + text.length * 2;
  return 24 + text.length;
}

/** Estimated heap size of a JSON-like value. */
export function estimateBytes(value: unknown): number {
  if (typeof value === 'string') return stringBytes(value);
  if (typeof value === 'number') return 16;
  if (Array.isArray(value)) return 32 + value.reduce<number>((sum, item) => sum + 8 + estimateBytes(item), 0);
  if (value && typeof value === 'object') return 56 + Object.values(value).reduce<number>((sum, item) => sum + 8 + estimateBytes(item), 0);
  return 8;
}
