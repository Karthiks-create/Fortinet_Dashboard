/** The days Semrush itself reports for its rows: `date` (20261228) or the time a keyword was last checked. */
export const longDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
export const semrushDay = (row: Record<string, unknown>) => { const digits = String(row.date ?? '').replace(/-/g, ''); const seconds = Number(row.timestamp); return /^\d{8}$/.test(digits) ? Date.parse(`${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`) : seconds > 1e9 ? Math.floor(seconds / 86_400) * 86_400_000 : Number.NaN; };
export const dayText = (time: number) => longDate(new Date(time).toISOString().slice(0, 10));
/** What the dates of a list of the latest data are; without dates of its own, the day it was retrieved. */
export function semrushDates(rows: Record<string, unknown>[], retrievedAt: string, keywords = false) {
  const days = rows.map(semrushDay).filter(Number.isFinite); const first = dayText(days.length ? Math.min(...days) : Date.parse(retrievedAt)); const last = days.length ? dayText(Math.max(...days)) : first;
  return !days.length ? `Latest data available on ${first}.` : `${keywords ? 'Semrush last checked these keywords' : 'Semrush data'} ${first === last ? `${keywords ? 'on' : 'of'} ${first}` : `${keywords ? 'between' : 'from'} ${first} ${keywords ? 'and' : 'to'} ${last}`}.`;
}
