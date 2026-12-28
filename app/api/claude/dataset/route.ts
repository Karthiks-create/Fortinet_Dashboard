import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/require-auth';
import { getSessionOwner } from '@/lib/auth';
import { createWorkbook, XLSX_TYPE } from '@/lib/xlsx';
import { formatRange } from '@/lib/reporting-periods';
import { internalErrorResponse } from '@/lib/api-errors';
import { loadDatasetRows } from '@/lib/gsc-rows';
import { loadSharedDataset } from '@/lib/shared-answers';
import { streamBytes } from '@/lib/stream-response';
import { csvChunks, EXPIRED_MESSAGE, getDataset, leaseDataset, pageDataset, type StoredDataset } from '@/lib/ai-dataset-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Excel files are built in memory, so they are for result tables; CSV covers complete datasets. */
const XLSX_MAX_ROWS = 10_000;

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
  const format = url.searchParams.get('format');
  // A complete list is retrieved only now that its rows are wanted; what is known of it already needs no retrieval.
  const first = Number(url.searchParams.get('offset') ?? 0) + Number(url.searchParams.get('limit') ?? 25);
  const known = stored.source && !format && !url.searchParams.get('sort') && first <= Math.min(25, stored.totalRows);
  let dataset = stored;
  if (!known && !(format === 'xlsx' && stored.totalRows > XLSX_MAX_ROWS)) try { dataset = await loadDatasetRows(stored); } catch (error) { return internalErrorResponse('api/claude/dataset', error, 'This table could not be loaded. Please try again.'); }
  if (format === 'xlsx' && dataset.totalRows > XLSX_MAX_ROWS) return NextResponse.json({ error: `This table has more than ${XLSX_MAX_ROWS.toLocaleString('en-US')} rows. Please download it as CSV, which opens in Excel.` }, { status: 413 });
  if (format === 'csv' || format === 'xlsx') {
    const name = `${dataset.title}-${dataset.range.start}-to-${dataset.range.end}`.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 120) + `.${format}`;
    if (format === 'xlsx') {
      const rows = Array.from({ length: dataset.totalRows }, (_, index) => dataset.rowAt(index));
      const file = createWorkbook([{ name: dataset.title, intro: [dataset.title, `Reporting period: ${formatRange(dataset.range)}`], rows: [dataset.columns.map(column => column.type === 'percent' && !/%/.test(column.label) ? `${column.label} (%)` : column.label), ...rows.map(row => dataset.columns.map(column => { const value = row[column.key]; return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value ?? null; }))] }]);
      return new NextResponse(streamBytes(new Uint8Array(file)), { headers: { 'content-type': XLSX_TYPE, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
    }
    return new NextResponse(csvStream(dataset), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
  }
  const direction = url.searchParams.get('direction') === 'asc' ? 'asc' : 'desc';
  const page = pageDataset(dataset, Number(url.searchParams.get('offset') ?? 0), Number(url.searchParams.get('limit') ?? 25), url.searchParams.get('sort') ?? undefined, direction);
  return NextResponse.json({ id: dataset.id, columns: dataset.columns, coverage: dataset.coverage, ...page }, { headers: { 'cache-control': 'no-store' } });
}
