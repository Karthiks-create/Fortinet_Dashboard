import { NextResponse } from 'next/server';
import { healthStatus, type Health } from '@/lib/production-checks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_MS = 5_000;
let latest: { at: number; result: Promise<Health> } | null = null;

/** Public by design (for monitoring): reports only which parts work. Results are reused for a few seconds, so it cannot be used to load the server. */
export async function GET() {
  if (!latest || Date.now() - latest.at > CACHE_MS) latest = { at: Date.now(), result: healthStatus() };
  const health = await latest.result.catch((): Health => ({ status: 'unavailable', checks: { application: 'ok', storage: 'unavailable', ledger: 'unavailable', configuration: 'unavailable' } }));
  return NextResponse.json(health, { status: health.status === 'ok' ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
