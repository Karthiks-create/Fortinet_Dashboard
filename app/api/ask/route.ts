import { NextResponse } from 'next/server';
import { buildDeck, MissingDataError } from '@/lib/claude';
import { liveDeck } from '@/lib/live-deck';
import { toISO } from '@/lib/periods';
import { loadSemrushAiContext } from '@/lib/semrush-ai-context';
import { semrushPeriodGap } from '@/lib/gsc-ai-tools';
import { buildSemrushDeck } from '@/lib/source-aware-deck';
import { getLiveGscReport } from '@/lib/live-reporting';
import { internalErrorResponse } from '@/lib/api-errors';
import { conversationForAi } from '@/lib/provider-access';
import { requireAuth } from '@/lib/require-auth';
import { assistantSources } from '@/lib/assistant';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const { prompt, granularity, sources, conversation, client, page, timeline } = (await req.json()) as {
      prompt?: string;
      granularity?: 'day' | 'week' | 'month';
      sources?: string[];
      conversation?: { role?: string; content?: string }[];
      client?: string;
      page?: string;
      timeline?: { start?: string; end?: string; grain?: string; semrushSnapshot?: 'historical' | 'current' };
    };

    if (!prompt || prompt.trim().length < 3) {
      return NextResponse.json({ error: 'Ask a question first.' }, { status: 400 });
    }

    const selectedSources = assistantSources(sources, prompt);
    if (!selectedSources.length) return NextResponse.json({ error: 'Select GSC, Semrush, or both before asking for a report.' }, { status: 400 });
    if (client && client !== 'Fortinet') return NextResponse.json({ error: `No live connector is configured for ${client}.` }, { status: 422 });
    const history = conversationForAi(conversation ?? [])
      .filter(item => (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')
      .slice(-8)
      .map(item => `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.content!.slice(0, 600)}`)
      .join('\n');
    const contextualPrompt = history ? `Previous conversation context:\n${history}\n\nCurrent question:\n${prompt.trim()}` : prompt.trim();
    if (selectedSources.includes('Semrush')) {
      const range = timeline?.start && timeline?.end ? { from: timeline.start, to: timeline.end } : { from: `${new Date(Date.now() - 33 * 86400000).toISOString().slice(0, 10)}`, to: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10) };
      // Only the snapshot of the selected month (or the latest one when selected); never another period's.
      const latest = timeline?.semrushSnapshot === 'current';
      const gap = await semrushPeriodGap({ start: range.from, end: range.to }, latest ? 'latest' : 'period');
      const context = gap ? null : latest ? await loadSemrushAiContext('current') : await loadSemrushAiContext('historical', range.to.slice(0, 7));
      if (!context) return NextResponse.json({ error: gap ?? 'No Semrush snapshot is available for this request.' }, { status: 422 });
      const gsc = selectedSources.includes('GSC') ? await getLiveGscReport(range) : undefined;
      const deck = await buildSemrushDeck(contextualPrompt, context, selectedSources.length > 1, gsc ? { report: gsc, previous: null } : undefined);
      return NextResponse.json({ deck, sourceContext: { sources: selectedSources, client: client ?? 'Fortinet', page: page ?? 'unknown', reportingPeriod: context.snapshot.reportingPeriod, snapshotType: context.snapshot.snapshotType, coverage: context.snapshot.coverage } });
    }

    // Bounds for whichever granularity the question is most likely to use —
    // Claude is told the real coverage so it never asks for empty months.
    const available = new Map<string, Set<string>>(['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position'].map((key) => [key, new Set(['day', 'week', 'month'])]));
    const spec = await buildDeck(contextualPrompt, { bounds: null, today: toISO(new Date()), available });
    const deck = await liveDeck(spec);

    return NextResponse.json({ deck });
  } catch (err) {
    if (err instanceof MissingDataError) {
      return NextResponse.json({ error: err.message, missing: err.metrics }, { status: 422 });
    }
    return internalErrorResponse('api/ask', err, 'The report could not be created. Please try again later.');
  }
}
