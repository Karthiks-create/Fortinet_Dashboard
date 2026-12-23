import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { deleteContextsOf } from '@/lib/ai-context-store';
import { deleteDatasetsOf } from '@/lib/ai-dataset-store';
import { endSession, endSessionEverywhere, SESSION_COOKIE } from '@/lib/auth';
import { forgetShared } from '@/lib/shared-answers';

export const runtime = 'nodejs';

export async function POST() {
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  let complete = true;
  // First, so that other instances refuse the session even if removing its data fails.
  try { await endSessionEverywhere(value).catch(() => endSessionEverywhere(value)); } catch { complete = false; console.error('[auth] a sign-out could not be recorded in shared storage.'); }
  const owner = endSession(value);
  if (owner) { deleteContextsOf(owner); deleteDatasetsOf(owner); await forgetShared(owner).catch(() => console.error('[auth] stored reports of a signed-out session are left to expire.')); }
  const response = NextResponse.json({ authenticated: false }, { status: complete ? 200 : 503 });
  response.cookies.set(SESSION_COOKIE, '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 });
  return response;
}
