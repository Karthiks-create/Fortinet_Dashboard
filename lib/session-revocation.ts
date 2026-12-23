import { mkdirSync, openSync, closeSync, fsyncSync, readFileSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';
import { dataPath } from './persistent-data';
import { redis, redisRead, sharedKey, sharedStoreEnabled } from './shared-store';

/**
 * Sessions ended by signing out. Kept until the session would have expired
 * anyway, and written to the persistent data directory so that a restart does
 * not make them valid again. If the file cannot be understood, every session
 * issued before this moment is refused (users simply sign in again).
 */
type State = { file: string; revoked: Map<string, number>; notBefore: number };
const globalState = globalThis as typeof globalThis & { __revokedSessions?: State };
const seconds = () => Math.floor(Date.now() / 1000);
const revocationFile = () => dataPath('auth', 'revoked-sessions.json');

function state(): State {
  const file = revocationFile();
  if (globalState.__revokedSessions?.file === file) return globalState.__revokedSessions;
  const loaded: State = { file, revoked: new Map(), notBefore: 0 };
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { version?: number; notBefore?: number; revoked?: Record<string, number> };
    if (saved.version !== 1 || typeof saved.revoked !== 'object' || !saved.revoked || typeof saved.notBefore !== 'number') throw new Error('unexpected content');
    loaded.notBefore = saved.notBefore;
    for (const [sid, expires] of Object.entries(saved.revoked)) loaded.revoked.set(sid, Number(expires));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { loaded.notBefore = seconds() + 1; console.error('[auth] the list of signed-out sessions could not be read; earlier sessions must sign in again.'); }
  }
  return (globalState.__revokedSessions = loaded);
}

export function isRevoked(sid: string, issuedAt: number) {
  const current = state();
  return current.revoked.has(sid) || issuedAt < current.notBefore;
}

export function revokeSession(sid: string, expiresAt: number) {
  const current = state();
  for (const [known, expires] of current.revoked) if (expires <= seconds()) current.revoked.delete(known);
  current.revoked.set(sid, expiresAt); // effective immediately, also when saving fails
  if (sharedStoreEnabled()) return; // kept in shared storage instead of a file (revokeShared)
  try {
    mkdirSync(path.dirname(current.file), { recursive: true, mode: 0o700 });
    const temporary = `${current.file}.${process.pid}.tmp`;
    const handle = openSync(temporary, 'w', 0o600);
    try { writeSync(handle, JSON.stringify({ version: 1, notBefore: current.notBefore, revoked: Object.fromEntries(current.revoked) })); fsyncSync(handle); } finally { closeSync(handle); }
    renameSync(temporary, current.file);
  } catch (error) { console.error('[auth] a signed-out session could not be saved:', (error as NodeJS.ErrnoException).code ?? 'unknown error'); }
}

/** With shared storage, signing out applies to every instance; the entry is kept until the session would have expired. */
export async function revokeShared(sid: string, expiresAt: number) {
  if (sharedStoreEnabled()) await redis(['SET', sharedKey('signed-out', sid), 1, 'EX', Math.max(expiresAt - seconds(), 1)]);
}
export async function isRevokedShared(sid: string) {
  return sharedStoreEnabled() && await redisRead(['EXISTS', sharedKey('signed-out', sid)]) !== 0;
}

/** Simulates a server restart (tests). */
export function reloadRevokedSessionsForTests() { globalState.__revokedSessions = undefined; }
