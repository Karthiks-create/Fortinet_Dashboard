import type { DatasetCell, DatasetColumn } from './ai-dataset-store';

/**
 * Column sizing for dataset tables. The table's minimum width is the sum of
 * per-column minimums, so it only scrolls horizontally when its columns
 * genuinely cannot fit; columns are never hidden to avoid scrolling.
 */
export const COLUMN_MIN_WIDTH = { rank: 40, wide: 200, label: 104, narrow: 64, integer: 84, percent: 64, position: 68, number: 72, text: 140 } as const;

export function visibleColumns(columns: readonly DatasetColumn[]) {
  return columns.filter(column => !column.exportOnly);
}

export function columnMinWidth(column: DatasetColumn) {
  if (column.width) return COLUMN_MIN_WIDTH[column.width];
  return COLUMN_MIN_WIDTH[column.type];
}

export function tableMinWidth(columns: readonly DatasetColumn[]) {
  return visibleColumns(columns).reduce((sum, column) => sum + columnMinWidth(column), 0);
}

/** Display formatting; stored values stay exact (CSV exports the stored value). */
export function formatDatasetCell(value: DatasetCell | undefined, column: DatasetColumn) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (column.type === 'integer') return Math.round(value).toLocaleString('en-US');
  if (column.type === 'percent') return `${value.toFixed(2)}%`;
  if (column.type === 'position') return value.toFixed(2);
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function exactCellTitle(value: DatasetCell | undefined, column: DatasetColumn) {
  if (typeof value !== 'number' || column.type === 'integer') return undefined;
  return `Exact: ${Number(value.toFixed(6))}${column.type === 'percent' ? '%' : ''}`;
}
