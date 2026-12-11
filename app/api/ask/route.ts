import { NextResponse } from 'next/server';
import { buildDeck, MissingDataError } from '@/lib/claude';
import { liveDeck } from '@/lib/live-deck';
import { toISO } from '@/lib/periods';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const { prompt, granularity } = (await req.json()) as {
      prompt?: string;
      granularity?: 'day' | 'week' | 'month';
    };

    if (!prompt || prompt.trim().length < 3) {
      return NextResponse.json({ error: 'Ask a question first.' }, { status: 400 });
    }

    // Bounds for whichever granularity the question is most likely to use —
    // Claude is told the real coverage so it never asks for empty months.
    const available = new Map<string, Set<string>>(['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position'].map((key) => [key, new Set(['day', 'week', 'month'])]));
    const spec = await buildDeck(prompt, { bounds: null, today: toISO(new Date()), available });
    const deck = await liveDeck(spec);

    return NextResponse.json({ deck });
  } catch (err) {
    if (err instanceof MissingDataError) {
      return NextResponse.json({ error: err.message, missing: err.metrics }, { status: 422 });
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/ask]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
