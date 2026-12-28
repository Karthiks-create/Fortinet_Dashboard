import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import * as z from 'zod/mini';
import { retrieveSemrush, semrushRefreshStatus, SemrushLiveError } from '@/lib/semrush-live-service';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const Body = z.strictObject({ report: z.string().check(z.regex(/^[a-z_]{1,40}$/)), period: z.optional(z.nullable(z.string().check(z.regex(/^\d{4}-\d{2}$/)))), confirmUnits: z.int().check(z.positive(), z.maximum(5000)), /** From an Ask AI answer: the limit per question applies as well. */ fromQuestion: z.optional(z.literal(true)) });
const STATUS = { disabled: 403, permission: 403, budget: 409, confirmation: 409, validation: 400, provider: 502 } as const;
const headers = { 'cache-control': 'private, no-store' };

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  try { return NextResponse.json(await semrushRefreshStatus(), { headers }); } catch { return NextResponse.json({ error: 'The Semrush refresh options are not available.' }, { status: 503 }); }
}

/** One paid request, only with the exact maximum the person confirmed. */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose a Semrush report and confirm its maximum cost.' }, { status: 400 });
  try {
    const { reused, units, retrievedAt } = await retrieveSemrush({ report: parsed.data.report, period: parsed.data.period ?? null, confirmedUnits: parsed.data.confirmUnits, ...(parsed.data.fromQuestion ? { interactionId: `question-${randomUUID()}` } : {}) });
    return NextResponse.json({ reused, units, retrievedAt }, { headers });
  } catch (error) {
    if (error instanceof SemrushLiveError) { if (error.kind === 'provider' || error.kind === 'permission') console.error(`[semrush] ${error.kind}: ${error.details.mcpCode ?? error.details.httpStatus ?? 'no code'}`); return NextResponse.json({ error: error.message, kind: error.kind }, { status: STATUS[error.kind] }); }
    console.error('[semrush] live retrieval failed'); return NextResponse.json({ error: 'The Semrush data could not be retrieved.' }, { status: 502 });
  }
}
