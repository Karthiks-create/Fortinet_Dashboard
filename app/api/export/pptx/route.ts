import { NextResponse } from 'next/server';
import PptxGenJS from 'pptxgenjs';
import { deckPptx } from '@/lib/deck-pptx';
import { validateSpec } from '@/lib/deck-spec';
import { pptxLiveDeck } from '@/lib/pptx-live-deck';
import { internalErrorResponse } from '@/lib/api-errors';
import { requireAuth } from '@/lib/require-auth';
import { getSessionOwner } from '@/lib/auth';
import { loadContext } from '@/lib/ai-context-store';
import { loadSharedContext } from '@/lib/shared-answers';
import { streamBytes } from '@/lib/stream-response';
import type { ResolvedDeck } from '@/lib/report-types';
import path from 'node:path';
import { existsSync } from 'node:fs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const body = await req.json();
    // An Ask AI answer exports exactly what the user saw (stored, owner-bound); dashboards re-resolve their spec.
    let deck: ResolvedDeck;
    if (typeof body.contextId === 'string') {
      await loadSharedContext(body.contextId, await getSessionOwner(), { datasets: false });
      const context = loadContext(body.contextId, (await getSessionOwner()) ?? '');
      if (!context?.deck) return NextResponse.json({ error: 'This report has expired. Ask the question again to export it.' }, { status: 404 });
      deck = context.deck;
    } else deck = await pptxLiveDeck(validateSpec(body.spec));
    const logo = path.join(process.cwd(), 'public', 'leadwalnut.png');
    const pptx = deckPptx(new PptxGenJS(), deck, existsSync(logo) ? { path: logo } : null);
    const buffer = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;

    return new NextResponse(streamBytes(new Uint8Array(buffer)), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'content-disposition': `attachment; filename="${deck.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pptx"`,
      },
    });
  } catch (err) {
    return internalErrorResponse('api/export/pptx', err, 'The presentation could not be created. Please try again.');
  }
}
