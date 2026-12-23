import { NextResponse } from 'next/server';
import { liveDeck } from '@/lib/live-deck';
import { internalErrorResponse } from '@/lib/api-errors';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const end = new Date(); end.setUTCDate(end.getUTCDate() - Number(process.env.GSC_REPORTING_LAG_DAYS ?? 3));
    const start = new Date(end); start.setUTCDate(start.getUTCDate() - 29);
    const deck = await liveDeck({ title: 'Fortinet Search Performance', subtitle: 'Live GSC demonstration report', range: { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) }, granularity: 'day', compare: 'prev_period', slides: [{ type: 'insights', title: 'Key Insights', metrics: ['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position'] }, { type: 'kpi_tiles', title: 'Search Performance', metrics: ['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position'] }, { type: 'trend_chart', title: 'Performance Timeline', metrics: ['gsc_clicks', 'gsc_impressions'], chart: 'line', indexed: false }] } as any);
    return NextResponse.json({ deck });
  } catch (err) {
    return internalErrorResponse('api/demo', err, 'The report could not be created. Please try again later.');
  }
}
