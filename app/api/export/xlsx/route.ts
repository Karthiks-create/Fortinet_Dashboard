import { NextResponse } from 'next/server';
import { internalErrorResponse } from '@/lib/api-errors';
import { loadContext } from '@/lib/ai-context-store';
import { getDataset } from '@/lib/ai-dataset-store';
import { getSessionOwner } from '@/lib/auth';
import { deckWorkbook } from '@/lib/deck-workbook';
import { requireAuth } from '@/lib/require-auth';
import { loadSharedContext } from '@/lib/shared-answers';
import { streamBytes } from '@/lib/stream-response';
import { XLSX_TYPE } from '@/lib/xlsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Every table of an Ask AI answer in one Excel file, with its sources. Only for the session that asked. */
export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const owner = await getSessionOwner(); const id = new URL(req.url).searchParams.get('contextId') ?? '';
    if (owner && /^[\w-]{8,80}$/.test(id)) await loadSharedContext(id, owner, { datasets: true });
    const context = owner ? loadContext(id, owner) : null;
    if (!context?.deck) return NextResponse.json({ error: 'This report has expired. Ask the question again to export it.' }, { status: 404 });
    const name = (context.deck.subtitle || context.deck.title).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 80) || 'report';
    return new NextResponse(streamBytes(deckWorkbook(context.deck, dataset => getDataset(dataset, owner))), { headers: { 'content-type': XLSX_TYPE, 'content-disposition': `attachment; filename="${name}.xlsx"`, 'cache-control': 'private, no-store' } });
  } catch (error) { return internalErrorResponse('api/export/xlsx', error, 'The Excel file could not be created. Please try again.'); }
}
