import { NextResponse } from 'next/server';
import * as z from 'zod/mini';
import { requireAdmin } from '@/lib/admin-access';
import { requireAuth } from '@/lib/require-auth';
import { confirmSemrushBalance, semrushBalanceStatus, SemrushBudgetError } from '@/lib/semrush-budget';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ units: z.int().check(z.nonnegative(), z.maximum(1_000_000_000)), key: z.string().check(z.regex(/^[a-f0-9]{32}$/)) });
const headers = { 'cache-control': 'private, no-store' };
const failed = (error: unknown) => {
  if (error instanceof SemrushBudgetError) return NextResponse.json({ error: error.message, kind: 'budget' }, { status: 409, headers });
  console.error('[semrush] balance confirmation failed'); return NextResponse.json({ error: 'The Semrush balance is not available.' }, { status: 503, headers });
};

/** The units of the whole Semrush account, so only for an administrator. Asks Semrush nothing. */
export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  const blocked = await requireAdmin();
  if (blocked) return blocked;
  try { return NextResponse.json(await semrushBalanceStatus(), { headers }); } catch (error) { return failed(error); }
}

/** An administrator confirms the units Semrush shows. Sends nothing to Semrush. */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const blocked = await requireAdmin();
  if (blocked) return blocked;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Enter the units left as a whole number.' }, { status: 400, headers });
  try { return NextResponse.json(await confirmSemrushBalance(parsed.data), { headers }); } catch (error) { return failed(error); }
}
