import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { providerAvailability } from '@/lib/provider-access';
import { SharedStoreError } from '@/lib/shared-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whether this browser is signed in and, only then, which sources have reports. */
export async function GET() {
  let authenticated = false;
  try { authenticated = await getSession(); } catch (error) {
    if (!(error instanceof SharedStoreError)) throw error;
    // As elsewhere, access is refused while the session cannot be checked.
    console.error('[auth] sessions cannot be checked:', error.reason);
  }
  return NextResponse.json({ authenticated, ...(authenticated ? { providers: providerAvailability() } : {}) }, { headers: { 'cache-control': 'private, no-store' } });
}
