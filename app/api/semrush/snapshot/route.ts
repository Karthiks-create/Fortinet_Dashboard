import { NextResponse } from 'next/server';
import { availableSnapshotPeriods, readCurrentSnapshot, readSnapshot } from '@/lib/semrush-snapshots';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const url = new URL(req.url);
    const periods = await availableSnapshotPeriods();
    const loaded = (await Promise.all(periods.map(readSnapshot))).filter(Boolean);
    const current = await readCurrentSnapshot();
    const all = current ? [...loaded, current] : loaded;
    const snapshots = all.map(snapshot => ({
      snapshotType: snapshot!.snapshotType, reportingPeriod: snapshot!.reportingPeriod,
      period: snapshot!.reportingPeriod, domain: snapshot!.domain, database: snapshot!.database,
      coverage: snapshot!.coverage, rowCount: snapshot!.rowCount, retrievedAt: snapshot!.retrievedAt,
      sourceReport: snapshot!.sourceReport ?? snapshot!.reportType, notes: snapshot!.notes ?? [],
      ...(url.searchParams.get('data') === '1' && snapshot!.datasets ? { datasets: snapshot!.datasets } : {}),
      ...(url.searchParams.get('data') === '1' ? { reportType: snapshot!.reportType, data: snapshot!.data } : {}),
    }));
    return NextResponse.json({ source: 'semrush', mode: process.env.SEMRUSH_MODE ?? 'snapshot', periods: snapshots });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Snapshot status failed' }, { status: 500 }); }
}
