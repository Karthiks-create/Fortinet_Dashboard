import type { Granularity, Range } from '../periods';

export interface MetricRow {
  metric_key: string;
  period_start: string;
  granularity: Granularity;
  value: number;
  source: string;
}

export interface PageRow {
  page: string;
  metric_key: string;
  period_start: string;
  granularity: Granularity;
  value: number;
}

export interface ConnectorResult {
  metrics: MetricRow[];
  pages: PageRow[];
  /** Partial failures worth surfacing without failing the whole sync. */
  warnings?: string[];
}

export interface ConnectorContext {
  range: Range;
  granularity: Granularity;
}

export const EMPTY: ConnectorResult = { metrics: [], pages: [] };
