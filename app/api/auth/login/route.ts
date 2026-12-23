import { NextResponse } from 'next/server';
import { authConfigured, createSession, SESSION_COOKIE, sessionCookieOptions, verifyPassword } from '@/lib/auth';
import { admitLogin, clientAddress, loginFailed, loginSucceeded } from '@/lib/login-limiter';
import { sharedStoreMissing, SharedStoreError } from '@/lib/shared-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!authConfigured()) return NextResponse.json({ error: 'Authentication is not configured.' }, { status: 503 });
  if (sharedStoreMissing()) { console.error('[auth] sign-in is off: shared storage is not connected.'); return NextResponse.json({ error: 'Authentication is not configured.' }, { status: 503 }); }
  let password = '';
  try { password = String(((await req.json()) as { password?: unknown }).password ?? '').slice(0, 1024); } catch { /* generic response below */ }
  const client = clientAddress(req.headers);
  try {
  const wait = await admitLogin(client);
  if (wait) return NextResponse.json({ error: `Too many sign-in attempts. Please try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}.` }, { status: 429, headers: { 'retry-after': String(wait) } });
  if (!verifyPassword(password)) { await loginFailed(client); return NextResponse.json({ error: 'Unable to sign in with those details.' }, { status: 401 }); }
  await loginSucceeded(client);
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set(SESSION_COOKIE, createSession(), sessionCookieOptions());
  return response;
  } catch (error) {
    if (!(error instanceof SharedStoreError)) throw error;
    console.error('[auth] sign-in attempts cannot be counted:', error.reason);
    return NextResponse.json({ error: 'Sign-in is temporarily unavailable. Please try again in a moment.' }, { status: 503 });
  }
}
