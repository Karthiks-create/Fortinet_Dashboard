import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { deleteContextsOf } from '@/lib/ai-context-store';
import { deleteDatasetsOf } from '@/lib/ai-dataset-store';
import { endSession, SESSION_COOKIE } from '@/lib/auth';

export const runtime = 'nodejs';

export async function POST() {
  const owner = endSession((await cookies()).get(SESSION_COOKIE)?.value);
  if (owner) { deleteContextsOf(owner); deleteDatasetsOf(owner); }
  const response = NextResponse.json({ authenticated: false });
  response.cookies.set(SESSION_COOKIE, '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 });
  return response;
}
