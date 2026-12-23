'use client';

import { columnMinWidth, exactCellTitle, formatDatasetCell } from '@/lib/dataset-layout';
import type { DatasetCell } from '@/lib/ai-dataset-store';
import type { TableColumn } from '@/lib/report-types';

/**
 * The requested records as a clean table: exactly the rows the question asked for,
 * the requested sort metric emphasised, numbers right-aligned.
 */
export function DataTable({ columns, rows, totalRows, note, caption }: { columns: TableColumn[]; rows: Record<string, DatasetCell>[]; totalRows: number; note?: string; caption?: string }) {
  const minWidth = columns.reduce((sum, column) => sum + columnMinWidth(column), 0);
  const right = (column: TableColumn) => column.align === 'right' || (column.type !== 'text' && column.align !== 'left');
  return <div className="grid gap-2" data-answer-table>
    <div className="relative -mx-1 overflow-x-auto px-1" data-table-scroll>
      <table className="w-full border-collapse text-[13.5px]" style={{ minWidth }}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b border-ink/15 text-left">
            {columns.map(column => <th key={column.key} scope="col" style={{ minWidth: columnMinWidth(column) }} className={`whitespace-nowrap px-2.5 py-2 text-[12px] font-semibold ${column.highlight ? 'text-ink' : 'text-muted'} ${right(column) ? 'text-right' : ''}`}>{column.label}{column.highlight ? <span className="sr-only"> (sorted)</span> : null}{column.highlight ? <span aria-hidden="true" className="ml-1 text-[#176655]">↓</span> : null}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => <tr key={index} className="border-b border-edge last:border-0 hover:bg-[#f8faf7]">
            {columns.map(column => {
              const value = row[column.key] ?? null;
              const wide = column.width === 'wide';
              return <td key={column.key} title={column.type === 'text' ? String(value ?? '') : exactCellTitle(value, column)} className={`px-2.5 py-2 ${right(column) ? 'whitespace-nowrap text-right tabular-nums' : wide ? 'max-w-[460px] break-words' : 'whitespace-nowrap'} ${column.width === 'narrow' || column.width === 'rank' ? 'text-muted' : ''} ${column.highlight ? 'font-semibold text-ink' : ''}`}>{formatDatasetCell(value, column)}</td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
    {(note || totalRows > rows.length) && <p className="text-xs text-muted">{totalRows > rows.length ? `Showing the first ${rows.length.toLocaleString('en-US')} of ${totalRows.toLocaleString('en-US')} rows; the download contains all of them. ` : ''}{note}</p>}
  </div>;
}
