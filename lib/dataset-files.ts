import type { DatasetCell, DatasetColumn, DatasetRow } from './ai-dataset-store';
import { formatRange } from './reporting-periods';
import { createWorkbook } from './xlsx';

/** CSV and Excel files of a result table. The same code runs on the server and in the browser, so the files are the same. */
export type FileTable = { title: string; range: { start: string; end: string }; columns: DatasetColumn[]; totalRows: number; cell(index: number, key: string): DatasetCell };
export const tableOf = (dataset: Omit<FileTable, 'cell' | 'totalRows'>, rows: readonly DatasetRow[]): FileTable => ({ title: dataset.title, range: dataset.range, columns: dataset.columns, totalRows: rows.length, cell: (index, key) => rows[index][key] ?? null });

/** Excel files are built in memory, so they are for result tables; CSV covers complete datasets. */
export const XLSX_MAX_ROWS = 10_000;
export const XLSX_TOO_LARGE = `This table has more than ${XLSX_MAX_ROWS.toLocaleString('en-US')} rows. Please download it as CSV, which opens in Excel.`;

/** Data of one day is named after that day, once. */
export const fileName = ({ title, range }: Pick<FileTable, 'title' | 'range'>, format: 'csv' | 'xlsx') => `${range.start === range.end ? `${title.replace(/,? ?\b[A-Z][a-z]{2} \d{1,2}, \d{4}\b/g, '')}-${range.start}` : `${title}-${range.start}-to-${range.end}`}`.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 120) + `.${format}`;

function csvCell(value: DatasetCell) {
  if (value === null) return '';
  const text = String(value);
  // Neutralize spreadsheet formula injection from query/page strings.
  const safe = /^[=+\-@\t\r]/.test(text) && typeof value === 'string' ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
/** The CSV in pieces, so a large download never needs the whole file in memory. */
export function* csvChunks(dataset: Pick<FileTable, 'columns' | 'totalRows' | 'cell'>, rowsPerChunk = 2000): Generator<string> {
  yield dataset.columns.map(column => csvCell(column.label)).join(',');
  for (let start = 0; start < dataset.totalRows; start += rowsPerChunk) {
    let chunk = '';
    for (let index = start; index < Math.min(start + rowsPerChunk, dataset.totalRows); index += 1) chunk += `\r\n${dataset.columns.map(column => csvCell(dataset.cell(index, column.key))).join(',')}`;
    yield chunk;
  }
}

export function datasetWorkbook(dataset: FileTable) {
  const header = dataset.columns.map(column => (column.type === 'percent' && !/%/.test(column.label) ? `${column.label} (%)` : column.label));
  const rows = Array.from({ length: dataset.totalRows }, (_, index) => dataset.columns.map(column => { const value: unknown = dataset.cell(index, column.key); return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value as DatasetCell ?? null; }));
  return createWorkbook([{ name: dataset.title, intro: [dataset.title, `Reporting period: ${formatRange(dataset.range)}`], rows: [header, ...rows] }]);
}

/** The order of a table sorted by one column. Empty cells go last; equal ones keep their order. */
export function sortedOrder(total: number, cell: (index: number) => DatasetCell, direction: 'asc' | 'desc'): number[] {
  const factor = direction === 'asc' ? 1 : -1; const values = Array.from({ length: total }, (_, index) => cell(index));
  return values.map((_, index) => index).sort((a, b) => {
    const left = values[a]; const right = values[b];
    if (left === right) return 0; if (left === null) return 1; if (right === null) return -1;
    return (left > right ? 1 : -1) * factor;
  });
}
