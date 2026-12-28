import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import * as z from 'zod/mini';
import { ahrefsErrorResponse } from '@/lib/ahrefs/http';
import { refreshDataset, refreshStatus } from '@/lib/ahrefs/refresh';
import { ahrefsPaidRequestsEnabled, ahrefsReportsEnabled, ahrefsSynthetic } from '@/lib/provider-access';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const Body = z.strictObject({ id: z.string().check(z.regex(/^[a-z-]{1,40}$/)), confirmUnits: z.int().check(z.positive(), z.maximum(5000)), /** From an Ask AI answer: the limit per question applies as well. */ fromQuestion: z.optional(z.literal(true)) });
const off = () => NextResponse.json({ error: 'Paid Ahrefs requests are switched off.' }, { status: 403 });

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  if (!ahrefsReportsEnabled()) return off();
  try { return NextResponse.json(await refreshStatus(), { headers: { 'cache-control': 'private, no-store' } }); } catch (error) { return ahrefsErrorResponse('api/ahrefs/refresh', error); }
}
/** One paid request, only with the exact maximum the person confirmed. */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  if (!ahrefsReportsEnabled() || !ahrefsPaidRequestsEnabled() || ahrefsSynthetic()) return off();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose the data to refresh and confirm its maximum cost.' }, { status: 400 });
  try { return NextResponse.json(await refreshDataset(parsed.data.id, parsed.data.confirmUnits, parsed.data.fromQuestion ? `question-${randomUUID()}` : undefined)); } catch (error) { return ahrefsErrorResponse('api/ahrefs/refresh', error); }
}
