import assert from 'node:assert/strict';
import { fetchJsonCached, invalidateCachedJson } from '../lib/client-response-cache';

const originalFetch = globalThis.fetch;
let calls = 0;
const underlyingSignals: AbortSignal[] = [];

globalThis.fetch = (async (input, init) => {
  const url = String(input);
  calls += 1;
  const signal = init?.signal as AbortSignal;
  underlyingSignals.push(signal);
  if (url.includes('/api/error')) return new Response(JSON.stringify({ error: 'synthetic provider failure' }), { status: 502 });
  if (url.includes('/api/timeout')) return Promise.reject(Object.assign(new Error('synthetic timeout'), { name: 'TimeoutError' }));
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(new Response(JSON.stringify({ ok: true, calls }), { status: 200 })), 15);
    signal.addEventListener('abort', () => { clearTimeout(timer); const error = new Error('signal is aborted without reason'); error.name = 'AbortError'; reject(error); }, { once: true });
  });
}) as typeof fetch;

async function rejects(promise: Promise<unknown>, message: string) {
  await assert.rejects(promise, error => error instanceof Error && (error.name === 'AbortError' || error.message.includes(message)));
}

void (async () => {
  try {
    invalidateCachedJson('/api/');

    const firstController = new AbortController();
    const first = fetchJsonCached('/api/gsc?strict-mode=1', firstController.signal, 'GSC failed');
    firstController.abort();
    await rejects(first, 'aborted');
    const second = await fetchJsonCached<{ ok: boolean }>('/api/gsc?strict-mode=1', new AbortController().signal, 'GSC failed');
    assert.equal(second.ok, true);
    assert.equal(calls, 2, 'an aborted request must not be reused');

    const sharedA = new AbortController();
    const sharedB = new AbortController();
    const requestA = fetchJsonCached('/api/gsc?shared=1', sharedA.signal, 'GSC failed');
    const requestB = fetchJsonCached<{ ok: boolean }>('/api/gsc?shared=1', sharedB.signal, 'GSC failed');
    sharedA.abort();
    await rejects(requestA, 'aborted');
    assert.equal((await requestB).ok, true);
    assert.equal(calls, 3, 'active consumers should share one request');
    assert.equal(underlyingSignals.at(-1)?.aborted, false, 'one consumer cancellation must not abort the shared request');

    await fetchJsonCached('/api/gsc?shared=1', new AbortController().signal, 'GSC failed');
    assert.equal(calls, 3, 'successful result should be reused from cache');
    await rejects(fetchJsonCached('/api/error', new AbortController().signal, 'GSC failed'), 'synthetic provider failure');
    await rejects(fetchJsonCached('/api/error', new AbortController().signal, 'GSC failed'), 'synthetic provider failure');
    assert.equal(calls, 5, 'provider errors must not be cached');
    await rejects(fetchJsonCached('/api/timeout', new AbortController().signal, 'GSC failed'), 'synthetic timeout');
    await rejects(fetchJsonCached('/api/timeout', new AbortController().signal, 'GSC failed'), 'synthetic timeout');
    assert.equal(calls, 7, 'timeouts must not be cached');

    console.log(JSON.stringify({ passed: true, strictModeCancellation: true, sharedConsumerCancellation: true, successfulCacheReuse: true, errorsNotCached: true, timeoutNotCached: true }));
  } finally {
    globalThis.fetch = originalFetch;
  }
})().catch(error => { console.error(error instanceof Error ? error.message : 'Client cache test failed'); process.exitCode = 1; });
