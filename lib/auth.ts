import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';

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
  const expected = Buffer.from(config().password);
  const received = Buffer.from(password);
  return expected.length > 0 && expected.length === received.length && timingSafeEqual(expected, received);
}

export function createSession() {
  const current = config();
  const now = Math.floor(Date.now() / 1000);
  const body = encoded(JSON.stringify({ issuedAt: now, expiresAt: now + current.ttl }));
  return `${body}.${signature(body, current.secret)}`;
}

export function validSession(value?: string | null) {
  if (!value || !authConfigured()) return false;
  const [body, provided] = value.split('.');
  if (!body || !provided) return false;
  const expected = signature(body, config().secret);
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  if (expectedBuffer.length !== providedBuffer.length || !timingSafeEqual(expectedBuffer, providedBuffer)) return false;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { expiresAt?: number };
    return typeof payload.expiresAt === 'number' && payload.expiresAt > Math.floor(Date.now() / 1000);
  } catch { return false; }
}

export async function getSession() {
  const jar = await cookies();
  return validSession(jar.get(SESSION_COOKIE)?.value);
}

export function sessionCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge: config().ttl };
}
