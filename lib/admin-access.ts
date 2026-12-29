import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { getSessionOwner } from './auth';

/**
 * Second sign-in for requests that cost provider units.
 *
 * The shared dashboard password only opens the reports. Paid data needs ADMIN_REFRESH_PASSWORD as well,
 * which gives a pass for a few minutes. The pass is tied to the login session it was made in and ends with
 * it, and a changed password ends every pass. Without the password on the server nobody has this access.
 */
export const ADMIN_COOKIE = 'fortinet_admin';
export const ADMIN_MINUTES = 15;
const MIN_LENGTH = 16;

const password = () => process.env.ADMIN_REFRESH_PASSWORD?.trim() ?? '';
const digest = (value: string) => createHash('sha256').update(value).digest();
/** Never the same as the dashboard password, which everybody who may see the reports knows. */
export const adminConfigured = () => password().length >= MIN_LENGTH && password() !== process.env.DEMO_SHARED_PASSWORD?.trim() && (process.env.AUTH_SESSION_SECRET ?? '').length >= 32;
export const verifyAdminPassword = (given: string) => adminConfigured() && timingSafeEqual(digest(password()), digest(given));

const sign = (owner: string, expiresAt: number) => createHmac('sha256', `${process.env.AUTH_SESSION_SECRET}:${digest(password()).toString('hex')}`).update(`admin:${owner}:${expiresAt}`).digest('base64url');
export function createAdminPass(owner: string, now = Date.now()) { const expiresAt = Math.floor(now / 1000) + ADMIN_MINUTES * 60; return { value: `${expiresAt}.${sign(owner, expiresAt)}`, expiresAt }; }
/** When the pass ends (seconds), or null when it is not valid for this session. */
export function readAdminPass(value: string | undefined | null, owner: string, now = Date.now()): number | null {
  if (!value || !adminConfigured()) return null;
  const [end, given = ''] = value.split('.'); const expiresAt = Number(end); if (!Number.isInteger(expiresAt) || expiresAt * 1000 <= now) return null;
  const [a, b] = [Buffer.from(given), Buffer.from(sign(owner, expiresAt))]; return a.length === b.length && timingSafeEqual(a, b) ? expiresAt : null;
}
export const adminCookieOptions = (maxAge = ADMIN_MINUTES * 60) => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/api', maxAge });

export type AdminStatus = { configured: boolean; active: boolean; expiresAt: number | null };
export async function adminStatus(): Promise<AdminStatus> {
  if (!adminConfigured()) return { configured: false, active: false, expiresAt: null };
  const owner = await getSessionOwner(); const expiresAt = owner ? readAdminPass((await cookies()).get(ADMIN_COOKIE)?.value, owner) : null;
  return { configured: true, active: expiresAt !== null, expiresAt };
}
/** After requireAuth(), before anything that can cost units. */
export async function requireAdmin() {
  if ((await adminStatus()).active) return null;
  return NextResponse.json({ error: adminConfigured() ? 'Administrator access is needed to request paid data.' : 'Administrator access is not set up, so paid data cannot be requested.', kind: 'admin' }, { status: 403 });
}
