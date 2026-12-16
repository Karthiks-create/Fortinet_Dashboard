import { NextResponse } from 'next/server';
import { availableSnapshotPeriods, environmentSnapshotIssue, readCurrentSnapshot, readSnapshot } from '@/lib/semrush-snapshots';
import { readSemrushLedger } from '@/lib/semrush-budget';
import { planLiveSemrushTest } from '@/lib/semrush-live-service';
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
    const issue = environmentSnapshotIssue();
    const ledger = await readSemrushLedger();
    return NextResponse.json({ source: 'semrush', mode: process.env.SEMRUSH_MODE ?? 'snapshot', periods: snapshots, availability: snapshots.length ? 'available' : issue === 'invalid' ? 'invalid' : 'missing', message: !snapshots.length && issue === 'invalid' ? 'Semrush report data is temporarily unavailable. Google Search Console reporting remains available.' : undefined, live: { plan: planLiveSemrushTest(), enabled: process.env.SEMRUSH_LIVE_RETRIEVAL_ENABLED === 'true', authorized: process.env.SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED === 'true' && process.env.SEMRUSH_METERED_REQUESTS_ENABLED === 'true' && process.env.SEMRUSH_METERED_REQUESTS_AUTHORIZED === 'true', ledgerStatus: ledger.status, confirmedConsumedUnits: ledger.confirmedConsumedUnits, authorizedAdditionalUnits: ledger.authorizedAdditionalUnits, lastRetrievedAt: current?.retrievedAt ?? null } });
  } catch { return NextResponse.json({ error: 'Semrush report data is temporarily unavailable. Google Search Console reporting remains available.' }, { status: 503 }); }
}
