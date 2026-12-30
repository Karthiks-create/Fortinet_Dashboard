import type { DataOrigin } from './data-status';

/**
 * One report format for every provider that is prepared on the server (GA4, Ahrefs).
 * The dashboard shows it with the same cards, charts, tables and exports as its other reports.
 * Missing numbers are null: a value that was not measured is never sent as zero.
 */
export type Value = number | null;
export type PayloadMetric = { id: string; label: string; color: string; unit: 'count' | 'percent' | 'rank'; lower?: boolean; description?: string;
  /** Where a metric appears that is no key figure: in the chart and the table over time, or in the table only. */ shownIn?: 'chart' | 'table';
  /** Neither more nor less is better, e.g. keywords in positions 21–50, which can have moved up or down. */ neutral?: boolean;
  /** The name in sentences, when the label is not one. */ spoken?: string };
export type PayloadRow = { name: string; url?: string; note?: string; values: Value[] };
export type PayloadTable = { tab: string; title: string; nameLabel: string; /** Heading of the row notes in exported files. */ noteLabel?: string; metrics: PayloadMetric[]; rows: PayloadRow[]; /** What the table covers, when it does not hold every record. */ note?: string };
export type PayloadPoint = { date: string; values: Value[] };
export type PayloadBand = { name: string; value: number; color: string };
export type ReportPayload = {
  source: 'GA4' | 'Ahrefs'; kind: 'Keywords' | 'Traffic';
  /** Subject of the overview section, e.g. "Direct Traffic". */
  subject: string; /** What the period line under the title says about the source. */ context: string;
  period: { start: string; end: string }; previousLabel?: string; /** The day or month the key metrics are for, when that is not the selected period. */ asOf?: string;
  metrics: PayloadMetric[]; totals: Value[]; previous: Value[]; now: PayloadPoint[]; before: PayloadPoint[];
  tables: PayloadTable[]; shareUnit?: string;
  bands?: PayloadBand[]; timelineBands?: { date: string; bands: PayloadBand[] }[]; bandNote?: string; /** What the bands divide, e.g. "Placements", and what they count, e.g. "Keywords". */ bandLabel?: string; bandUnit?: string;
  movement?: { categories: PayloadBand[]; note: string };
  /** Categories the report can be limited to. */
  categories?: { id: string; name: string }[];
  /** The points are measurements on single dates, not intervals that could be incomplete. */
  snapshots?: boolean;
  insights: { title: string; text: string }[];
  /** What helps a reader to interpret the figures: neutral notes for the details of the report and for exports. */
  notices: string[]; /** Limits found while the report was prepared, for the server log only; see lib/data-quality.ts. */ flags?: string[];
  disclaimer: string; synthetic?: boolean;
  /** Where the figures come from and when the provider supplied them; see lib/data-status.ts. */
  origin: DataOrigin; fetchedAt: string | null; oldestFetchedAt?: string; /** Why the figures can still change. */ provisional?: string;
};
/** A report that cannot be shown yet, with the reason. */
export type ReportUnavailable = { unavailable: string };

export const COLORS = ['#176655', '#2f6fb0', '#b9722a', '#7953bd', '#078887', '#a0640b', '#64748b'];
export const metric = (id: string, label: string, color = 0, unit: PayloadMetric['unit'] = 'count', extra: Partial<PayloadMetric> = {}): PayloadMetric => ({ id, label, color: COLORS[color % COLORS.length], unit, ...extra });
/** The name of the sessions for which GA4 has no page. */
export const NO_PAGE = 'Page not recorded';
