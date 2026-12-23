import { redisRead, redisScript, SharedStoreError } from './shared-store';

/** Replaces a value only if nobody changed it since it was read. */
const SWAP = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1 --[[swap]]`;

/**
 * Changes one JSON record in shared storage without losing concurrent updates. `change` returns null
 * to leave the record as it is, and runs again on the newer record when another request was faster.
 * `repeatable`: the change recognises when it was already made, so an unanswered write is tried again.
 */
export async function updateSharedJson<T, R>(key: string, parse: (raw: string | null) => T, change: (value: T) => { value: T; result: R } | null, options: { repeatable?: boolean } = {}): Promise<R | null> {
  let failures = 0; let unconfirmed: { result: R } | null = null;
  for (const started = Date.now(); Date.now() - started < 15_000;) {
    try {
      const raw = await redisRead(['GET', key]) as string | null;
      const changed = change(parse(raw));
      if (!changed) return unconfirmed?.result ?? null;
      unconfirmed = changed;
      if (await redisScript(SWAP, [key], [raw ?? '', JSON.stringify(changed.value)]) === 1) return changed.result;
      unconfirmed = null;
    } catch (error) { if (!options.repeatable || !(error instanceof SharedStoreError) || (failures += 1) > 2) throw error; }
    await new Promise(resolve => setTimeout(resolve, 15 + Math.random() * 100));
  }
  throw new SharedStoreError('record is busy');
}
