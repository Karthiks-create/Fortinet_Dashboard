import { NextResponse } from 'next/server';
import { authConfigured, createSession, SESSION_COOKIE, sessionCookieOptions, verifyPassword } from '@/lib/auth';
import { clientAddress, loginWaitSeconds, recordLoginFailure, recordLoginSuccess } from '@/lib/login-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!authConfigured()) return NextResponse.json({ error: 'Authentication is not configured.' }, { status: 503 });
  let password = '';
  try { password = String(((await req.json()) as { password?: unknown }).password ?? '').slice(0, 1024); } catch { /* generic response below */ }
  const client = clientAddress(req.headers);
  const wait = loginWaitSeconds(client);
  if (wait) return NextResponse.json({ error: `Too many sign-in attempts. Please try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}.` }, { status: 429, headers: { 'retry-after': String(wait) } });
  if (!verifyPassword(password)) { recordLoginFailure(client); return NextResponse.json({ error: 'Unable to sign in with those details.' }, { status: 401 }); }
  recordLoginSuccess(client);
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set(SESSION_COOKIE, createSession(), sessionCookieOptions());
  return response;
}
