import { NextResponse } from 'next/server';
import { z } from 'zod';
import { internalErrorResponse } from '@/lib/api-errors';
import { Ga4Error } from '@/lib/ga4/client';
import { GRAINS } from '@/lib/ga4/periods';
import { GA4_REPORT_IDS, type Ga4ReportId } from '@/lib/ga4/reports';
import { ga4Report } from '@/lib/ga4/service';
import { ga4ReportsEnabled } from '@/lib/provider-access';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const text = z.string().trim().min(1).max(200).optional();
const flag = z.enum(['1']).optional().transform(value => value === '1');
const Query = z.object({
  report: z.enum(GA4_REPORT_IDS as unknown as [Ga4ReportId, ...Ga4ReportId[]]), start: z.string().max(10), end: z.string().max(10), grain: z.enum(GRAINS as unknown as ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly']).default('Weekly'), compare: z.enum(['previous', 'year']).default('previous'),
  channel: text, sourceMedium: text, country: text, page: text, event: text, device: z.enum(['desktop', 'mobile', 'tablet', 'smart tv']).optional(), excludeChat: flag, excludePortal: flag, refresh: flag,
});
const STATUS = { configuration: 503, authorization: 503, quota: 429, invalid: 400, unavailable: 502 } as const;

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  if (!ga4ReportsEnabled()) return NextResponse.json({ error: 'Google Analytics reports are not available.' }, { status: 403 });
  const parsed = Query.safeParse(Object.fromEntries([...new URL(req.url).searchParams].filter(([, value]) => value !== '')));
  if (!parsed.success) return NextResponse.json({ error: 'This report selection is not valid.' }, { status: 400 });
  const { report, start, end, grain, compare, refresh, ...filters } = parsed.data;
  try {
    // What was found while the report was prepared is in the server log and not sent to the browser.
    return NextResponse.json({ ...await ga4Report({ report, range: { start, end }, grain, compare, filters }, { refresh }), flags: undefined }, { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof RangeError) return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof Ga4Error) { console.error(`[ga4] ${error.kind}: ${error.detail}`); return NextResponse.json({ error: error.message, kind: error.kind }, { status: STATUS[error.kind] }); }
    return internalErrorResponse('api/ga4/report', error, 'The Google Analytics report could not be loaded. Please try again later.');
  }
}
