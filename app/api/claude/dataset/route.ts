import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/require-auth';
import { getSessionOwner } from '@/lib/auth';
import { datasetWorkbook, fileName, XLSX_MAX_ROWS, XLSX_TOO_LARGE } from '@/lib/dataset-files';
import { XLSX_TYPE } from '@/lib/xlsx';
import { internalErrorResponse } from '@/lib/api-errors';
import { listPage, listPlan, loadDatasetRows } from '@/lib/gsc-rows';
import { loadSharedDataset } from '@/lib/shared-answers';
import { streamBytes } from '@/lib/stream-response';
import { csvChunks, EXPIRED_MESSAGE, getDataset, leaseDataset, pageDataset, type StoredDataset } from '@/lib/ai-dataset-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Sends the file in pieces; the dataset stays in memory until the download ends or is cancelled. */
function csvStream(dataset: StoredDataset) {
  const release = leaseDataset(dataset.id);
  // A connection that neither continues nor closes gives up its hold after a while (the data it is reading stays valid).
  const timer = setTimeout(release, 15 * 60 * 1000); timer.unref();
  const finish = () => { clearTimeout(timer); release(); };
  const chunks = csvChunks(dataset); const encoder = new TextEncoder();
  let first = true;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.next();
      if (next.done) { finish(); controller.close(); return; }
      controller.enqueue(encoder.encode(first ? `\uFEFF${next.value}` : next.value)); first = false;
    },
    cancel: finish,
  });
}

/** Pages or downloads a dataset retrieved during an AI interaction (the requested records or the complete retrieval). */
export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const url = new URL(req.url);
  // Unknown, expired and other-session datasets are indistinguishable (404).
  const id = url.searchParams.get('id') ?? '';
  const owner = await getSessionOwner().catch(() => null);
  try { await loadSharedDataset(id, owner); } catch (error) { return internalErrorResponse('api/claude/dataset', error, 'This table could not be loaded. Please try again.'); }
  const stored = getDataset(id, owner);
  if (!stored) return NextResponse.json({ error: EXPIRED_MESSAGE }, { status: 404 });
  // The browser puts complete lists together itself (lib/dataset-rows.ts): how, and then Google's answers page by page.
  const part = url.searchParams.get('rows');
  if (part) try {
    const plan = part === 'plan' ? listPlan(stored) : null; if (plan) return NextResponse.json(plan, { headers: { 'cache-control': 'private, no-store' } });
    const page = part === 'plan' ? null : await listPage(stored, part, Number(url.searchParams.get('page') ?? 0));
    return page ? new NextResponse(page, { headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } }) : NextResponse.json({ error: 'This table is not available in parts.' }, { status: 400 });
  } catch (error) { return internalErrorResponse('api/claude/dataset', error, 'This table could not be loaded. Please try again.', 502); }
  const format = url.searchParams.get('format');
  // A complete list is retrieved only now that its rows are wanted; what is known of it already needs no retrieval.
  const first = Number(url.searchParams.get('offset') ?? 0) + Number(url.searchParams.get('limit') ?? 25);
  const known = stored.source && !format && !url.searchParams.get('sort') && first <= Math.min(25, stored.totalRows);
  let dataset = stored;
  if (!known && !(format === 'xlsx' && stored.totalRows > XLSX_MAX_ROWS)) try { dataset = await loadDatasetRows(stored); } catch (error) { return internalErrorResponse('api/claude/dataset', error, 'This table could not be loaded. Please try again.'); }
  if (format === 'xlsx' && dataset.totalRows > XLSX_MAX_ROWS) return NextResponse.json({ error: XLSX_TOO_LARGE }, { status: 413 });
  if (format === 'csv' || format === 'xlsx') {
    const disposition = { 'content-disposition': `attachment; filename="${fileName(dataset, format)}"`, 'cache-control': 'no-store' };
    if (format === 'xlsx') return new NextResponse(streamBytes(new Uint8Array(datasetWorkbook(dataset))), { headers: { 'content-type': XLSX_TYPE, ...disposition } });
    return new NextResponse(csvStream(dataset), { headers: { 'content-type': 'text/csv; charset=utf-8', ...disposition } });
  }
  const direction = url.searchParams.get('direction') === 'asc' ? 'asc' : 'desc';
  const page = pageDataset(dataset, Number(url.searchParams.get('offset') ?? 0), Number(url.searchParams.get('limit') ?? 25), url.searchParams.get('sort') ?? undefined, direction);
  return NextResponse.json({ id: dataset.id, columns: dataset.columns, coverage: dataset.coverage, ...page }, { headers: { 'cache-control': 'no-store' } });
}
