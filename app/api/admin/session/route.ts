import { NextResponse } from 'next/server';
import * as z from 'zod/mini';
import { ADMIN_COOKIE, adminConfigured, adminCookieOptions, adminStatus, createAdminPass, verifyAdminPassword } from '@/lib/admin-access';
import { getSessionOwner } from '@/lib/auth';
import { ADMIN_ATTEMPTS, admitLogin, clientAddress, loginFailed, loginSucceeded } from '@/lib/login-limiter';
import { requireAuth } from '@/lib/require-auth';
import { SharedStoreError } from '@/lib/shared-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.union([z.strictObject({ password: z.string().check(z.maxLength(1024)) }), z.strictObject({ end: z.literal(true) })]);
const headers = { 'cache-control': 'private, no-store' };

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  return NextResponse.json(await adminStatus(), { headers });
}

/** Opens administrator access for a few minutes, or ends it. It requests no data itself. */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Enter the administrator password.' }, { status: 400 });
  if ('end' in parsed.data) { const response = NextResponse.json({ configured: adminConfigured(), active: false, expiresAt: null }, { headers }); response.cookies.set(ADMIN_COOKIE, '', adminCookieOptions(0)); return response; }
  if (!adminConfigured()) return NextResponse.json({ error: 'Administrator access is not set up.' }, { status: 403 });
  const client = clientAddress(req.headers);
  try {
    const wait = await admitLogin(client, ADMIN_ATTEMPTS);
    if (wait) return NextResponse.json({ error: `Too many attempts. Please try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}.` }, { status: 429, headers: { 'retry-after': String(wait) } });
    if (!verifyAdminPassword(parsed.data.password)) { await loginFailed(client, ADMIN_ATTEMPTS); return NextResponse.json({ error: 'This administrator password is not correct.' }, { status: 401 }); }
    await loginSucceeded(client, ADMIN_ATTEMPTS);
  } catch (error) {
    if (!(error instanceof SharedStoreError)) throw error;
    console.error('[admin] attempts cannot be counted:', error.reason);
    return NextResponse.json({ error: 'Administrator access is temporarily unavailable. Please try again in a moment.' }, { status: 503 });
  }
  const pass = createAdminPass((await getSessionOwner())!); const response = NextResponse.json({ configured: true, active: true, expiresAt: pass.expiresAt }, { headers });
  response.cookies.set(ADMIN_COOKIE, pass.value, adminCookieOptions());
  return response;
}
