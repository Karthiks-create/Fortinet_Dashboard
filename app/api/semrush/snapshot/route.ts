import { NextResponse } from 'next/server';
import { environmentSnapshotIssue, semrushStock } from '@/lib/semrush-snapshots';
import { semrushRefreshStatus } from '@/lib/semrush-live-service';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const url = new URL(req.url);
    const { months, current, ended } = await semrushStock();
    const all = current ? [...months, current] : months;
    const snapshots = all.map(snapshot => ({
      snapshotType: snapshot!.snapshotType, reportingPeriod: snapshot!.reportingPeriod,
      period: snapshot!.reportingPeriod, domain: snapshot!.domain, database: snapshot!.database,
      coverage: snapshot!.coverage, rowCount: snapshot!.rowCount, retrievedAt: snapshot!.retrievedAt, oldestRetrievedAt: snapshot!.oldestRetrievedAt,
      sourceReport: snapshot!.sourceReport ?? snapshot!.reportType, notes: snapshot!.notes ?? [],
      ...(url.searchParams.get('data') === '1' && snapshot!.datasets ? { datasets: snapshot!.datasets } : {}),
      ...(url.searchParams.get('data') === '1' ? { reportType: snapshot!.reportType, data: snapshot!.data } : {}),
    }));
    const issue = environmentSnapshotIssue();
    return NextResponse.json({ source: 'semrush', mode: process.env.SEMRUSH_MODE ?? 'snapshot', periods: snapshots, availability: snapshots.length ? 'available' : issue === 'invalid' ? 'invalid' : 'missing', message: snapshots.length ? undefined : ended ? 'Semrush data may be kept for one month. The last data has reached that limit, and no new data has been requested.' : issue === 'invalid' ? 'No Semrush data is available right now.' : undefined, live: await semrushRefreshStatus() });
  } catch { return NextResponse.json({ error: 'No Semrush data is available right now.' }, { status: 503 }); }
}
