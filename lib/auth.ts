import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { isRevoked, isRevokedShared, revokeSession, revokeShared } from './session-revocation';

export const SESSION_COOKIE = 'fortinet_session';
const DEFAULT_TTL = 8 * 60 * 60;

function config() {
  return {
    password: process.env.DEMO_SHARED_PASSWORD ?? '',
    secret: process.env.AUTH_SESSION_SECRET ?? '',
    ttl: Math.min(Math.max(Number(process.env.AUTH_SESSION_TTL_SECONDS ?? DEFAULT_TTL), 300), 86_400),
  };
}

function encoded(value: string) { return Buffer.from(value).toString('base64url'); }
function signature(body: string, secret: string) { return createHmac('sha256', secret).update(body).digest('base64url'); }

export function authConfigured() {
  const current = config();
  return Boolean(current.password && current.secret.length >= 32);
}

export function verifyPassword(password: string) {
  const expected = config().password;
  // Hashing first gives both sides the same length, so timing reveals nothing about the password's length.
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return expected.length > 0 && timingSafeEqual(digest(expected), digest(password));
}

export function createSession() {
  const current = config();
  const now = Math.floor(Date.now() / 1000);
  const body = encoded(JSON.stringify({ sid: randomUUID(), issuedAt: now, expiresAt: now + current.ttl }));
  return `${body}.${signature(body, current.secret)}`;
}

type SessionPayload = { sid: string; issuedAt: number; expiresAt: number };

function readSession(value?: string | null): SessionPayload | null {
  if (!value || !authConfigured()) return null;
  const [body, provided] = value.split('.');
  if (!body || !provided) return null;
  const expectedBuffer = Buffer.from(signature(body, config().secret));
  const providedBuffer = Buffer.from(provided);
  if (expectedBuffer.length !== providedBuffer.length || !timingSafeEqual(expectedBuffer, providedBuffer)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    if (typeof payload.sid !== 'string' || typeof payload.issuedAt !== 'number' || typeof payload.expiresAt !== 'number') return null;
    return payload.expiresAt > Math.floor(Date.now() / 1000) ? payload as SessionPayload : null;
  } catch { return null; }
}

export function validSession(value?: string | null) {
  const session = readSession(value);
  return Boolean(session && !isRevoked(session.sid, session.issuedAt));
}

/** As validSession, and also not signed out on another instance. Throws when that cannot be checked. */
export async function activeSession(value?: string | null) {
  const session = readSession(value);
  return Boolean(session && validSession(value) && !await isRevokedShared(session.sid));
}

/** Makes a sign-out effective on every instance. */
export async function endSessionEverywhere(value?: string | null) {
  const session = readSession(value);
  if (session) await revokeShared(session.sid, session.expiresAt);
}

/** Signs a session out on the server: a copy of its cookie no longer works. Returns the owner key of the ended session. */
export function endSession(value?: string | null) {
  const session = readSession(value);
  if (!session) return null;
  revokeSession(session.sid, session.expiresAt);
  return sessionOwnerKey(value!);
}

export async function getSession() {
  const jar = await cookies();
  return activeSession(jar.get(SESSION_COOKIE)?.value);
}

/** Stable, non-reversible identifier of the current login session (null when signed out). */
export async function getSessionOwner() {
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  return await activeSession(value) ? sessionOwnerKey(value!) : null;
}
export function sessionOwnerKey(sessionValue: string) {
  return createHash('sha256').update(sessionValue).digest('base64url');
}

export function sessionCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge: config().ttl };
}
