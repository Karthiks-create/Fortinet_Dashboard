import { NextResponse } from 'next/server';
import { DatasetTooLargeError } from './ai-dataset-store';
import { ServerBusyError } from './request-gate';
import { SharedStoreError } from './shared-store';

/** Expected conditions with a message written for users; null for anything else. */
export function expectedErrorResponse(error: unknown) {
  if (error instanceof ServerBusyError) { console.warn('[server] busy:', error.reason); return NextResponse.json({ error: error.message }, { status: 503, headers: { 'retry-after': '60' } }); }
  if (error instanceof DatasetTooLargeError) return NextResponse.json({ error: error.message }, { status: 413 });
  if (error instanceof SharedStoreError) { console.error('[shared] storage unavailable:', error.reason); return NextResponse.json({ error: 'The service is temporarily unavailable. Please try again in a moment.' }, { status: 503, headers: { 'retry-after': '10' } }); }
  return null;
}

/** Unexpected errors are logged on the server; the browser only gets a general message (provider errors can contain confidential detail). */
export function internalErrorResponse(route: string, error: unknown, message: string, status = 500) {
  const expected = expectedErrorResponse(error);
  if (expected) return expected;
  console.error(`[${route}]`, error instanceof Error ? error.message : 'Unknown error');
  return NextResponse.json({ error: message }, { status });
}
