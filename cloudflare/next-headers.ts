/** `next/headers` for the API routes that cloudflare/worker.ts answers without the Next.js server. */
import { AsyncLocalStorage } from 'node:async_hooks';

const current = new AsyncLocalStorage<Request>();
export const withRequest = <T>(request: Request, work: () => T) => current.run(request, work);

export async function cookies() {
  const request = current.getStore(); if (!request) throw new Error('cookies() was called outside a request.');
  const jar = new Map<string, string>();
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('='); if (at < 1) continue;
    const name = part.slice(0, at).trim(); let value = part.slice(at + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* used as sent */ }
    jar.set(name, value);
  }
  return { get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) };
}
