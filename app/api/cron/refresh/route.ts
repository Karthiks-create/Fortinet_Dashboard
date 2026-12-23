import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { readPlan, runDueJobs, scheduleEnabled } from '@/lib/refresh-schedule';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const headers = { 'cache-control': 'no-store' };
/** Vercel sends CRON_SECRET as a bearer token. A missing or short secret refuses every call. */
function authorized(req: Request) {
  const secret = process.env.CRON_SECRET?.trim() ?? ''; if (secret.length < 32) return false;
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(req.headers.get('authorization') ?? ''), hash(`Bearer ${secret}`));
}

/** Scheduled updates. `?dry=1` shows the plan with the highest cost and changes nothing. */
export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: 'Not authorized.' }, { status: 401, headers });
  try {
    if (new URL(req.url).searchParams.get('dry') === '1') return NextResponse.json({ enabled: scheduleEnabled(), jobs: await readPlan() }, { headers });
    if (!scheduleEnabled()) return NextResponse.json({ enabled: false, results: [] }, { headers });
    const { busy, results } = await runDueJobs(); for (const item of results) console.log(`[refresh] ${item.id}: ${item.ok ? 'done' : 'failed'}`);
    return NextResponse.json({ enabled: true, busy, results: results.map(({ id, ok, units }) => ({ id, ok, units })) }, { status: results.some(item => !item.ok) ? 500 : 200, headers });
  } catch (error) { console.error('[refresh]', error instanceof Error ? error.message : 'failed'); return NextResponse.json({ error: 'The scheduled updates could not run.' }, { status: 503, headers }); }
}
