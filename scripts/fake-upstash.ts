import http from 'node:http';

/**
 * Local stand-in for the Upstash REST API, for offline tests. Implements only the
 * commands the application uses. `runScript` replaces the built-in versions of its
 * scripts, so the same tests can also run them in a real Lua engine.
 */
type Entry = { value: string | Set<string>; expires: number };
export type FakeStore = { url: string; token: string; data: Map<string, Entry>; commands: number; largestRequest: number; largestReply: number; /** Called for each command; may throw to simulate a failure. */ intercept?: (command: unknown[], phase: 'before' | 'after') => void; close(): Promise<void> };
export type ScriptRunner = (script: string, keys: string[], args: string[], call: (command: string[]) => unknown) => Promise<unknown> | unknown;

export async function startFakeUpstash(runScript?: ScriptRunner): Promise<FakeStore> {
  const data = new Map<string, Entry>(); const token = 'test-token';
  const live = (key: string) => { const entry = data.get(key); if (entry && entry.expires <= Date.now()) { data.delete(key); return undefined; } return entry; };
  const text = (key: string) => (live(key)?.value as string | undefined) ?? null;
  const call = (command: unknown[]): unknown => {
    const [name, ...rest] = command.map(String); const [key] = rest;
    switch (name.toUpperCase()) {
      case 'PING': return 'PONG';
      case 'GET': return text(key);
      case 'MGET': return rest.map(text);
      case 'SET': { const options = rest.slice(2).map(item => item.toUpperCase()); if (options.includes('NX') && live(key)) return null; const ex = options.indexOf('EX'); data.set(key, { value: rest[1], expires: ex >= 0 ? Date.now() + Number(options[ex + 1]) * 1000 : Infinity }); return 'OK'; }
      case 'EXISTS': return rest.filter(live).length;
      case 'DEL': case 'UNLINK': return rest.filter(item => live(item) && data.delete(item)).length;
      case 'EXPIRE': { const entry = live(key); if (!entry) return 0; entry.expires = Date.now() + Number(rest[1]) * 1000; return 1; }
      case 'TTL': { const entry = live(key); return !entry ? -2 : entry.expires === Infinity ? -1 : Math.ceil((entry.expires - Date.now()) / 1000); }
      case 'INCR': case 'DECR': { const entry = live(key); const value = Number(entry?.value ?? 0) + (name.toUpperCase() === 'INCR' ? 1 : -1); data.set(key, { value: String(value), expires: entry?.expires ?? Infinity }); return value; }
      case 'SADD': { const entry = live(key) ?? { value: new Set<string>(), expires: Infinity }; const before = (entry.value as Set<string>).size; rest.slice(1).forEach(item => (entry.value as Set<string>).add(item)); data.set(key, entry); return (entry.value as Set<string>).size - before; }
      case 'SCAN': { const match = String(rest[rest.findIndex(item => item.toUpperCase() === 'MATCH') + 1]); const pattern = new RegExp(`^${match.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); return ['0', [...data.keys()].filter(item => live(item) && pattern.test(item))]; }
      case 'SMEMBERS': return [...((live(key)?.value as Set<string> | undefined) ?? [])];
      default: throw new Error(`ERR unknown command '${name}'`);
    }
  };
  const builtIn: ScriptRunner = (script, keys, args) => {
    const get = (key: string) => call(['GET', key]) as string | null;
    if (script.includes("'replace'")) {
      if ((get(keys[1]) ?? '') !== args[0]) return 0;
      if (args[0] === '' && args[3] !== 'replace' && get(keys[0]) !== null) return 0;
      call(['SET', keys[0], args[1]]); call(['SET', keys[1], args[2]]); return 1;
    }
    if (script.includes('[[swap]]')) { if ((get(keys[0]) ?? '') !== args[0]) return 0; call(['SET', keys[0], args[1]]); return 1; }
    if (script.includes('[[release]]')) return get(keys[0]) === args[0] ? call(['DEL', keys[0]]) : 0;
    if (script.includes("'INCR'")) {
      const wait = Math.max(...keys.map((key, index) => Number(get(key) ?? 0) >= Number(args[index]) ? Math.max(Number(call(['TTL', key])), 1) : 0));
      if (wait > 0) return wait;
      for (const key of keys) if (call(['INCR', key]) === 1) call(['EXPIRE', key, args[2]]);
      return 0;
    }
    if (script.includes("'DECR'")) { call(['DEL', keys[0]]); if (Number(get(keys[1]) ?? 0) > 0) call(['DECR', keys[1]]); return 1; }
    throw new Error('ERR unknown script');
  };
  let turn: Promise<unknown> = Promise.resolve(); // one command at a time, as in Redis
  const execute = (command: unknown[]) => {
    const run = turn.then(async () => {
      store.commands += 1; store.intercept?.(command, 'before');
      const values = command.map(String); let result: unknown;
      if (values[0].toUpperCase() === 'EVAL') { const count = Number(values[2]); result = await (runScript ?? builtIn)(values[1], values.slice(3, 3 + count), values.slice(3 + count), call); }
      else result = call(command);
      store.intercept?.(command, 'after');
      return result;
    });
    turn = run.catch(() => undefined);
    return run;
  };
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk)).on('end', async () => {
      const reply = (status: number, value: unknown) => { const out = JSON.stringify(value); store.largestReply = Math.max(store.largestReply, out.length); response.writeHead(status, { 'content-type': 'application/json' }).end(out); };
      const raw = Buffer.concat(chunks); store.largestRequest = Math.max(store.largestRequest, raw.length);
      if (request.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'Unauthorized' });
      if (raw.length > 10_000_000) return reply(400, { error: 'ERR max request size exceeded' });
      const body = JSON.parse(raw.toString('utf8')) as unknown[];
      try {
        if (request.url === '/pipeline' || request.url === '/multi-exec') {
          const results: unknown[] = [];
          for (const command of body as unknown[][]) results.push(await execute(command).then(result => ({ result }), error => { if (error.message === 'drop') throw error; return { error: error.message }; }));
          return reply(200, results);
        }
        return reply(200, { result: await execute(body) });
      } catch (error) { if ((error as Error).message === 'drop') return request.socket.destroy(); return reply(400, { error: (error as Error).message }); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const store: FakeStore = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token, data, commands: 0, largestRequest: 0, largestReply: 0, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
  return store;
}
