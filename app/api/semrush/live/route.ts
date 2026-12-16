import { NextResponse } from 'next/server';
import { readSemrushLedger } from '@/lib/semrush-budget';
import { planLiveSemrushTest, retrieveLiveSemrushBundle, SemrushLiveError, type LiveSemrushReport } from '@/lib/semrush-live-service';
import { readCurrentSnapshot } from '@/lib/semrush-snapshots';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function status() {
  const [ledger, current] = await Promise.all([readSemrushLedger(), readCurrentSnapshot()]);
  return {
    enabled: process.env.SEMRUSH_LIVE_RETRIEVAL_ENABLED === 'true',
    authorized: process.env.SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED === 'true' && process.env.SEMRUSH_METERED_REQUESTS_ENABLED === 'true' && process.env.SEMRUSH_METERED_REQUESTS_AUTHORIZED === 'true',
    ledgerStatus: ledger.status,
    confirmedConsumedUnits: ledger.confirmedConsumedUnits,
    authorizedAdditionalUnits: ledger.authorizedAdditionalUnits,
    lastRetrievedAt: current?.retrievedAt ?? null,
    currentSnapshotType: current?.snapshotType ?? null,
    currentCoverage: current?.coverage ?? null,
  };
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    return NextResponse.json({ source: 'semrush', plan: planLiveSemrushTest(), live: await status() });
  } catch { return NextResponse.json({ error: 'Semrush live retrieval status is unavailable.' }, { status: 503 }); }
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const body = await req.json() as { report?: LiveSemrushReport; confirm?: boolean };
    if (body.report !== 'domain_rank' && body.report !== 'resource_organic') return NextResponse.json({ error: 'Choose domain_rank or resource_organic.' }, { status: 400 });
    const limit = body.report === 'domain_rank' ? 1 : 5;
    const result = await retrieveLiveSemrushBundle([{ report: body.report, mode: 'current', target: process.env.SEMRUSH_DOMAIN ?? 'fortinet.com', database: process.env.SEMRUSH_DATABASE ?? 'us', limit, confirm: body.confirm === true }], { persist: true });
    return NextResponse.json({ source: 'semrush', report: body.report, result: { rows: result.results[0]?.rows ?? [], retrievedAt: result.retrievedAt, estimatedMaxUnits: result.estimatedMaxUnits, providerUsage: result.providerUsage ?? null, cached: result.cached, snapshot: result.snapshot ? { snapshotType: result.snapshot.snapshotType, reportingPeriod: result.snapshot.reportingPeriod, retrievedAt: result.snapshot.retrievedAt, coverage: result.snapshot.coverage, rowCount: result.snapshot.rowCount } : null }, live: await status() });
  } catch (error) {
    const liveError = error instanceof SemrushLiveError ? error : new SemrushLiveError('Semrush live retrieval failed.', 'provider');
    const statusCode = liveError.kind === 'budget' ? 409 : liveError.kind === 'disabled' || liveError.kind === 'authorization' || liveError.kind === 'permission' ? 403 : liveError.kind === 'validation' ? 400 : 502;
    const message = liveError.kind === 'provider' || liveError.kind === 'permission'
      ? 'Semrush live data is temporarily unavailable. No snapshot was written.'
      : liveError.message;
    return NextResponse.json({ error: message, kind: liveError.kind }, { status: statusCode });
  }
}
