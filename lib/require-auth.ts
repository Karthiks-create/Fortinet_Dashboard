import { NextResponse } from 'next/server';
import { getSession } from './auth';
import { SharedStoreError } from './shared-store';

export async function requireAuth() {
  try { if (await getSession()) return null; } catch (error) {
    // Access is refused while it cannot be checked whether the session was signed out.
    if (!(error instanceof SharedStoreError)) throw error;
    console.error('[auth] sessions cannot be checked:', error.reason);
    return NextResponse.json({ error: 'The service is temporarily unavailable. Please try again in a moment.' }, { status: 503 });
  }
  return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
}
