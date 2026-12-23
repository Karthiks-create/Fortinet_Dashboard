import { NextResponse } from 'next/server';
import { internalErrorResponse } from '../api-errors';
import { AhrefsBudgetError } from './budget';
import { AhrefsCostError } from './catalog';
import { AhrefsError } from './client';
import { AhrefsDataError } from './datasets';

const STATUS = { disabled: 403, confirmation: 409, limit: 429, authorization: 503, unavailable: 502, incomplete: 502 } as const;
/** Reasons stay in the server log; the browser gets a sentence without internal details. */
export function ahrefsErrorResponse(where: string, error: unknown) {
  if (error instanceof AhrefsError) { console.error(`[ahrefs] ${where}: ${error.kind} ${error.detail}`); return NextResponse.json({ error: error.message, kind: error.kind }, { status: STATUS[error.kind] }); }
  if (error instanceof AhrefsBudgetError) { console.error(`[ahrefs] ${where}: ${error.reason}`); return NextResponse.json({ error: error.message, kind: 'budget' }, { status: 409 }); }
  if (error instanceof AhrefsCostError) { console.error(`[ahrefs] ${where}: ${error.message}`); return NextResponse.json({ error: 'The cost of this request is not known, so it was not sent.', kind: 'budget' }, { status: 409 }); }
  if (error instanceof AhrefsDataError) { console.error(`[ahrefs] ${where}: ${error.detail}`); return NextResponse.json({ error: error.message, kind: 'data' }, { status: 503 }); }
  return internalErrorResponse(where, error, 'The Ahrefs report could not be loaded. Please try again later.');
}
