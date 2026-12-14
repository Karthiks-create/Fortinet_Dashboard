import { NextResponse } from 'next/server';
import { validateSpec } from '@/lib/deck-spec';
import { liveDeck } from '@/lib/live-deck';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Re-render an existing spec against current data — no Claude call. */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const body = await req.json();
    const spec = validateSpec(body.spec);
    const deck = await liveDeck(spec);
    return NextResponse.json({ deck });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/data]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
