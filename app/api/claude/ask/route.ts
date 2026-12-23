import { NextResponse } from 'next/server';
import { expectedErrorResponse } from '@/lib/api-errors';
import { requireAuth } from '@/lib/require-auth';
import { getSessionOwner } from '@/lib/auth';
import { answerWithClaude } from '@/lib/anthropic-ask';
import { DataSourceError } from '@/lib/gsc-ai-tools';
import { loadSharedContext, shareAnswerSafely } from '@/lib/shared-answers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** Retrieval plus up to three AI rounds; an answer cut off here keeps its budget reservation. */
export const maxDuration = 300;

/** Spend and processing details are for development only; in production they go to the server log. */
const showTelemetry = () => process.env.NODE_ENV !== 'production';

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const body = await req.json() as { prompt?: unknown; conversation?: unknown; contextId?: unknown };
    if (typeof body.prompt !== 'string' || body.prompt.trim().length < 3) return NextResponse.json({ error: 'What would you like to know? You can ask about keywords, pages, countries, devices or overall search performance.', kind: 'ambiguous', suggestions: ['Show the top 10 keywords by clicks for last week', 'How did search performance change last month?'] }, { status: 400 });
    // Dashboard selections are not read here: subject and period come from the question and its conversation.
    const owner = await getSessionOwner();
    if (!owner) return NextResponse.json({ error: 'Your session has ended. Please sign in again.', kind: 'signed_out' }, { status: 401 });
    await loadSharedContext(body.contextId, owner, { datasets: true });
    const result = await answerWithClaude({ owner, prompt: body.prompt.trim().slice(0, 2000), conversation: Array.isArray(body.conversation) ? body.conversation as never : undefined, contextId: typeof body.contextId === 'string' ? body.contextId : undefined });
    await shareAnswerSafely(owner, result.contextId, [...result.datasets.map(dataset => dataset.id), ...(result.deck.datasets ? [...result.deck.datasets.result, ...result.deck.datasets.full] : [])]);
    return NextResponse.json({ deck: result.deck, answer: result.text, datasets: result.datasets, ...(showTelemetry() ? { telemetry: result.telemetry } : {}), contextId: result.contextId, provider: 'anthropic', sourceContext: { source: result.deck.context?.sources.join(', ') || 'Google Search Console', reportingPeriod: result.deck.rangeLabel, coverage: result.deck.notice } });
  } catch (error) {
    const expected = expectedErrorResponse(error);
    if (expected) return expected;
    // Problems of the application or its data source are never blamed on the question.
    if (error instanceof DataSourceError) {
      console.error(`[api/claude/ask] ${error.source}:`, error.reason);
      return NextResponse.json({ error: `I couldn't reach ${error.source} just now, so there is no data to show yet. Your question is fine. Please try again in a moment.`, kind: 'data_source' }, { status: 502 });
    }
    console.error('[api/claude/ask]', error instanceof Error ? error.message : 'Unknown error');
    return NextResponse.json({ error: 'Something went wrong on our side while preparing this answer. Your question is fine. Please try again, and contact your LeadWalnut team if it keeps happening.', kind: 'internal' }, { status: 500 });
  }
}
