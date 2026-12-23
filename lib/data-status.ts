import { formatRange } from './reporting-periods';

/**
 * Where the figures on the screen come from and when they were last updated. The same description for
 * every source, used by the dashboard, Ask AI and exported files.
 *
 * Readers see the provider and the date of the last successful retrieval. How the figures were kept
 * in between (`origin`) is for diagnostics only and is never shown:
 *
 * live       retrieved from the provider for this view
 * cache      retrieved from the provider a little earlier and reused
 * stored     a dated snapshot that was saved; nothing was requested from the provider
 * synthetic  invented figures for testing; the only origin a reader is told about
 */
export type DataOrigin = 'live' | 'cache' | 'stored' | 'synthetic';
export type DataStatus = {
  source: 'GSC' | 'GA4' | 'Ahrefs' | 'Semrush'; origin: DataOrigin;
  /** When the provider last answered successfully; null when that is not known or nothing was retrieved. */
  retrievedAt: string | null; /** Set when parts of the report were retrieved at different times. */ oldestRetrievedAt?: string;
  /** The days or the month the figures describe. */
  reportingDate: string;
};

export const PROVIDER_NAME: Record<DataStatus['source'], string> = { GSC: 'Google Search Console', GA4: 'Google Analytics 4', Ahrefs: 'Ahrefs', Semrush: 'Semrush' };

type Zone = { timeZone?: string };
const dayKey = (value: string, zone: Zone) => new Date(value).toLocaleDateString('en-CA', { ...zone });
/** The day of the last update, or the days when parts were updated on different ones. Never newer than the real retrieval. */
export function updatedDays(retrievedAt: string, oldest?: string, zone: Zone = {}): string {
  const end = dayKey(retrievedAt, zone); const start = oldest ? dayKey(oldest, zone) : end;
  return formatRange({ start: start < end ? start : end, end });
}
/** "Updated Dec 24, 2026" for an Ask AI answer, whose parts keep the exact times. */
export const updatedOn = (updated: { at: string; oldest?: string } | undefined, zone: Zone = {}) => (updated ? `Updated ${updatedDays(updated.at, updated.oldest, zone)}` : '');
/** "Updated Dec 24, 12:22 AM", or the date alone for data that is not retrieved for every view. */
export function updatedText(status: DataStatus, zone: Zone = {}): string {
  if (status.origin === 'synthetic') return 'Invented preview figures';
  if (!status.retrievedAt) return 'Update date not recorded';
  const days = updatedDays(status.retrievedAt, status.oldestRetrievedAt, zone); const oneDay = days === updatedDays(status.retrievedAt, undefined, zone);
  if (status.origin === 'stored' || !oneDay) return `Updated ${days}`;
  const at = new Date(status.retrievedAt); const sameYear = at.getFullYear() === new Date().getFullYear();
  return `Updated ${at.toLocaleString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit', ...zone })}`;
}
const exactTime = (value: string) => new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
/** The exact time or times of the retrieval, for the details and for files. */
export function updatedExactly(status: DataStatus): string {
  if (status.origin === 'synthetic') return 'Never: the figures are invented';
  if (!status.retrievedAt) return 'Not recorded';
  return status.oldestRetrievedAt && status.oldestRetrievedAt.slice(0, 16) !== status.retrievedAt.slice(0, 16) ? `${exactTime(status.oldestRetrievedAt)} to ${exactTime(status.retrievedAt)}` : exactTime(status.retrievedAt);
}
/** The status as lines for an exported file. */
export function statusLines(status: DataStatus): string[] {
  return [...(status.origin === 'synthetic' ? ['SYNTHETIC PREVIEW: INVENTED FIGURES, NOT CLIENT DATA'] : []), `Source: ${PROVIDER_NAME[status.source]}`, `Updated: ${updatedExactly(status)}`];
}
