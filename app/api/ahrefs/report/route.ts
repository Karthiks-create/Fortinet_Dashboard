import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ahrefsErrorResponse } from '@/lib/ahrefs/http';
import { resetAhrefsData } from '@/lib/ahrefs/datasets';
import { AHREFS_REPORT_IDS, buildAhrefsReport } from '@/lib/ahrefs/reports';
import { validateRange } from '@/lib/ga4/periods';
import { ahrefsReportsEnabled } from '@/lib/provider-access';
import { requireAuth } from '@/lib/require-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const Query = z.object({ report: z.enum(AHREFS_REPORT_IDS), start: z.string().max(10), end: z.string().max(10), device: z.enum(['desktop', 'mobile']).default('desktop'), category: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(), refresh: z.enum(['1']).optional(), reload: z.enum(['1']).optional() });

/** Works on stored data and free positions only; it never makes a paid request. */
export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  if (!ahrefsReportsEnabled()) return NextResponse.json({ error: 'Ahrefs data may not be shown yet.', kind: 'permission' }, { status: 403 });
  const parsed = Query.safeParse(Object.fromEntries([...new URL(req.url).searchParams].filter(([, value]) => value !== '')));
  if (!parsed.success) return NextResponse.json({ error: 'This report selection is not valid.' }, { status: 400 });
  const { report, start, end, device, category, refresh, reload } = parsed.data; const range = { start, end };
  const problem = validateRange(range); if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  // Another server may have stored newer data since this one read it.
  if (refresh || reload) resetAhrefsData();
  // What was found while the report was prepared is in the server log and not sent to the browser.
  try { const built = await buildAhrefsReport({ report, range, device, category, refresh: refresh === '1' }); return NextResponse.json({ ...built, flags: undefined }, { headers: { 'cache-control': 'private, no-store' } }); }
  catch (error) { return ahrefsErrorResponse('api/ahrefs/report', error); }
}
