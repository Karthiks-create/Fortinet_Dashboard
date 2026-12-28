import { NextResponse } from 'next/server';
import * as z from 'zod/mini';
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

const text = z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(200)));
const flag = z.optional(z.literal('1'));
const Query = z.object({
  report: z.enum(GA4_REPORT_IDS as unknown as [Ga4ReportId, ...Ga4ReportId[]]), start: z.string().check(z.maxLength(10)), end: z.string().check(z.maxLength(10)), grain: z._default(z.enum(GRAINS as unknown as ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly']), 'Weekly'), compare: z._default(z.enum(['previous', 'year']), 'previous'),
  channel: text, sourceMedium: text, country: text, page: text, event: text, device: z.optional(z.enum(['desktop', 'mobile', 'tablet', 'smart tv'])), excludeChat: flag, excludePortal: flag, refresh: flag,
});
const STATUS = { configuration: 503, authorization: 503, quota: 429, invalid: 400, unavailable: 502 } as const;

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  if (!ga4ReportsEnabled()) return NextResponse.json({ error: 'Google Analytics reports are not available.' }, { status: 403 });
  const parsed = Query.safeParse(Object.fromEntries([...new URL(req.url).searchParams].filter(([, value]) => value !== '')));
  if (!parsed.success) return NextResponse.json({ error: 'This report selection is not valid.' }, { status: 400 });
  const { report, start, end, grain, compare, refresh, excludeChat, excludePortal, ...more } = parsed.data; const filters = { ...more, excludeChat: excludeChat === '1', excludePortal: excludePortal === '1' };
  try {
    // What was found while the report was prepared is in the server log and not sent to the browser.
    return NextResponse.json({ ...await ga4Report({ report, range: { start, end }, grain, compare, filters }, { refresh: refresh === '1' }), flags: undefined }, { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof RangeError) return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof Ga4Error) { console.error(`[ga4] ${error.kind}: ${error.detail}`); return NextResponse.json({ error: error.message, kind: error.kind }, { status: STATUS[error.kind] }); }
    return internalErrorResponse('api/ga4/report', error, 'The Google Analytics report could not be loaded. Please try again later.');
  }
}
