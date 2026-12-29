/** What to say when an Ask AI request fails. The server explains most failures itself; the hosting platform's own error pages do not. */
export type AskFailure = { title: string; message: string; suggestions: string[]; /** For support: status and request id, never data. */ reference?: string };
const TITLE: Record<string, string> = { ambiguous: 'A little more detail', data_source: 'Data source not reachable', busy: 'One moment', signed_out: 'Signed out', internal: 'Answer not ready', too_large: 'Too much data at once', interrupted: 'Interrupted', timeout: 'This took too long' };

export function askFailure(status: number, text: string, ray: string | null = null): AskFailure {
  let body: { error?: unknown; kind?: unknown; suggestions?: unknown } | null = null; try { const parsed = JSON.parse(text) as unknown; body = parsed && typeof parsed === 'object' ? parsed : null; } catch { /* a page of the hosting platform */ }
  const suggestions = Array.isArray(body?.suggestions) ? body.suggestions.filter((item): item is string => typeof item === 'string') : [];
  if (typeof body?.error === 'string' && body.error) {
    const kind = typeof body.kind === 'string' ? body.kind : status === 401 ? 'signed_out' : status === 413 ? 'too_large' : status === 503 || status === 429 ? 'busy' : 'internal';
    return { title: TITLE[kind] ?? TITLE.internal, message: body.error, suggestions };
  }
  // Cloudflare numbers its own errors: 1102 is the processing limit of the plan, 1015 and 1027 are request limits.
  const code = text.match(/\berror(?: code)?:?\s*(1\d{3})\b/i)?.[1] ?? ''; const reference = `Status ${status}${code ? `, code ${code}` : ''}${ray ? `, request ${ray}` : ''}`;
  if (status === 401 || status === 403) return { title: TITLE.signed_out, message: 'Your session has ended. Sign in again, then ask the question once more.', suggestions, reference };
  if (code === '1102') return { title: TITLE.interrupted, message: 'The server reached its processing limit while preparing this answer. Your question is fine. Try again; a shorter period or fewer rows needs less processing.', suggestions, reference };
  if (status === 429 || code === '1015' || code === '1027') return { title: TITLE.busy, message: 'There were too many requests at once. Wait a minute, then try again.', suggestions, reference };
  if (status === 504 || status === 524 || status === 408) return { title: TITLE.timeout, message: 'The data source needed too long to answer. Try again, or ask for a shorter period.', suggestions, reference };
  if (status === 502 || status === 503 || (status >= 520 && status < 530)) return { title: TITLE.busy, message: 'The dashboard server is not reachable at the moment. Try again in a minute.', suggestions, reference };
  return { title: TITLE.interrupted, message: 'The server stopped before the answer was ready. Your question is fine, so you can try again.', suggestions, reference };
}
