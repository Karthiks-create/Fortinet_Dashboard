import { NextResponse } from 'next/server';
import { authConfigured, createSession, SESSION_COOKIE, sessionCookieOptions, verifyPassword } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!authConfigured()) return NextResponse.json({ error: 'Authentication is not configured.' }, { status: 503 });
  let password = '';
  try { password = String(((await req.json()) as { password?: unknown }).password ?? ''); } catch { /* generic response below */ }
  if (!verifyPassword(password)) return NextResponse.json({ error: 'Unable to sign in with those details.' }, { status: 401 });
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set(SESSION_COOKIE, createSession(), sessionCookieOptions());
  return response;
}
