import { NextResponse } from 'next/server';
import { getSession } from './auth';

export async function requireAuth() {
  if (await getSession()) return null;
  return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
}
