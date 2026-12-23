import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import dotenv from 'dotenv';
import { startFakeUpstash } from './fake-upstash';

/**
 * A store for tests: a local stand-in, or the real Upstash store under a random prefix that is removed at
 * the end. A guard around every network request refuses writes outside the prefix and all hosts except the
 * store and this computer. Production ledgers are only read, to show that they did not change.
 */
const environment = process.env as Record<string, string | undefined>; const READS = ['GET', 'MGET', 'SCAN', 'PING', 'TTL', 'EXISTS', 'SMEMBERS'];
export async function connectTestStore(root: string, real: boolean) {
  for (const name of Object.keys(environment)) if (/^(SEMRUSH_|AHREFS_|GA4_|ANTHROPIC_|GSC_|KV_|UPSTASH_|SHARED_|VERCEL|CRON_|DATA_REFRESH)/.test(name)) delete environment[name];
  const local = real ? null : await startFakeUpstash(); let url = local?.url ?? ''; let token = local?.token ?? '';
  if (real) { const known = dotenv.parse(await fs.readFile('.env.shared.local', 'utf8')); url = (known.KV_REST_API_URL ?? '').trim().replace(/\/+$/, ''); token = (known.KV_REST_API_TOKEN ?? '').trim(); if (!/^https:\/\/[\w-]+\.upstash\.io$/.test(url) || !token) throw new Error('The real store is not configured in .env.shared.local.'); }
  const prefix = `test-${root}:${randomBytes(8).toString('hex')}`; const realFetch = globalThis.fetch; const store = { prefix, commands: 0, down: false, real };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = String(input instanceof Request ? input.url : input);
    if (target.startsWith(url)) {
      const body = JSON.parse(String(init?.body)) as unknown[];
      for (const command of (Array.isArray(body[0]) ? body : [body]) as unknown[][]) {
        const name = String(command[0]).toUpperCase(); store.commands += 1; if (READS.includes(name)) continue;
        const keys = name === 'EVAL' ? command.slice(3, 3 + Number(command[2])) : name === 'DEL' ? command.slice(1) : ['SET', 'SADD', 'EXPIRE'].includes(name) ? [command[1]] : []; if (!keys.length || !keys.every(key => String(key).startsWith(prefix))) throw new Error(`guard: ${name} outside the test prefix`);
      }
      if (store.down) throw new Error('simulated: store not reachable'); return realFetch(input, init);
    }
    if (/^http:\/\/127\.0\.0\.1:\d+\//.test(target)) return realFetch(input, init);
    throw new Error('guard: this host is not allowed');
  }) as typeof fetch;
  const command = async (...parts: (string | number)[]) => { const response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(parts) }); return (await response.json() as { result?: unknown }).result; };
  const keys = async (match: string) => { const found: string[] = []; let cursor = '0'; do { const [next, page] = await command('SCAN', cursor, 'MATCH', match, 'COUNT', 1000) as [string, string[]]; cursor = String(next); found.push(...page); } while (cursor !== '0'); return [...new Set(found)].sort(); };
  const production = async () => { const names = (await keys('*')).filter(key => !key.startsWith('test-') && /ledger|budget|guard|schedule/i.test(key)); const values = []; for (const key of names) values.push([key, await command('GET', key)]); return JSON.stringify([names.length, createHash('sha256').update(JSON.stringify(values)).digest('hex')]); };
  const before = real ? await production() : ''; Object.assign(environment, { KV_REST_API_URL: url, KV_REST_API_TOKEN: token, SHARED_STORAGE: 'redis', SHARED_STORAGE_PREFIX: prefix });
  return Object.assign(store, { command, keys, /** Removes the test keys; false when something was left or a production ledger changed. */ async close(): Promise<boolean> {
    store.down = false; let fine = true;
    if (real) { const mine = await keys(`${prefix}*`); if (mine.length) await command('DEL', ...mine); const left = (await keys(`${prefix}*`)).length; fine = left === 0 && await production() === before; console.log(`Removed ${mine.length} test keys, ${left} left. Production ledger records ${await production() === before ? 'unchanged' : 'CHANGED'}. ${store.commands} commands.`); }
    globalThis.fetch = realFetch; await local?.close(); return fine;
  } });
}
