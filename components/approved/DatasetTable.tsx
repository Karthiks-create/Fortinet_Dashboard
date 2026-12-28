'use client';

import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import type { DatasetDescriptor } from '@/lib/ai-dataset-store';
import { sortedOrder } from '@/lib/dataset-files';
import { rowsInBrowser } from '@/lib/dataset-rows';
import { csvHref, downloadCsv } from '@/lib/dataset-download';
import { formatRange } from '@/lib/reporting-periods';
import { columnMinWidth, exactCellTitle, formatDatasetCell, tableMinWidth, visibleColumns } from '@/lib/dataset-layout';

const PAGE_SIZE = 25;

/** A dataset from an AI answer: paging, sorting and CSV download, in the browser where it has the rows and otherwise by the server. */
export function DatasetTable({ dataset }: { dataset: DatasetDescriptor }) {
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<{ key: string; direction: 'asc' | 'desc' } | null>(null);
  const [rows, setRows] = useState(dataset.preview);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (offset === 0 && !sort) { setRows(dataset.preview); setError(''); return; }
    const controller = new AbortController();
    setLoading(true);
    const params = new URLSearchParams({ id: dataset.id, offset: String(offset), limit: String(PAGE_SIZE), ...(sort ? { sort: sort.key, direction: sort.direction } : {}) });
    const fromServer = async () => { const response = await fetch(`/api/claude/dataset?${params}`, { signal: controller.signal }); const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load rows.'); return body.rows as DatasetDescriptor['preview']; };
    const page = async () => {
      const all = await rowsInBrowser(dataset)?.catch(() => null); if (!all) return fromServer();
      const order = sort && dataset.columns.some(column => column.key === sort.key) ? sortedOrder(all.length, index => all[index][sort.key] ?? null, sort.direction) : null;
      return Array.from({ length: Math.min(PAGE_SIZE, Math.max(all.length - offset, 0)) }, (_, index) => all[order ? order[offset + index] : offset + index]);
    };
    page().then(next => { if (!controller.signal.aborted) { setRows(next); setError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load rows.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [dataset, offset, sort]);

  const last = Math.min(offset + PAGE_SIZE, dataset.totalRows);
  const columns = visibleColumns(dataset.columns);
  const hiddenInTable = dataset.columns.length - columns.length;
  const toggleSort = (key: string) => { setOffset(0); setSort(value => value?.key === key ? { key, direction: value.direction === 'desc' ? 'asc' : 'desc' } : { key, direction: key === 'avg_position' || key === 'week_start' || key === 'date' ? 'asc' : 'desc' }); };

  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
      <span>{formatRange(dataset.range)} · {dataset.totalRows.toLocaleString('en-US')} rows</span>
      <a href={csvHref(dataset.id)} onClick={event => void downloadCsv(event, dataset, setError)} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-edge px-2.5 font-semibold text-ink hover:bg-[#f5f8f4]"><Download size={14} aria-hidden="true" /> Download CSV</a>
    </div>
    {dataset.coverage.note && <p data-table-note className="rounded-lg bg-[#f5f8f4] px-3 py-2 text-xs text-muted">{dataset.coverage.note}</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <div className="relative -mx-1 overflow-x-auto px-1" data-table-scroll>
      <table className="w-full table-auto border-collapse text-[13px]" style={{ minWidth: tableMinWidth(dataset.columns) }} aria-busy={loading}>
        <thead><tr className="border-b border-line text-left">{columns.map(column => {
          const sortKey = column.sortKey ?? column.key;
          return <th key={column.key} scope="col" style={{ minWidth: columnMinWidth(column) }} className={`whitespace-nowrap px-2 py-1.5 font-medium text-muted ${column.type === 'text' ? '' : 'text-right'}`}>
            <button type="button" onClick={() => toggleSort(sortKey)} className="hover:text-ink" aria-label={`Sort by ${column.label}`}>{column.label}{sort?.key === sortKey ? (sort.direction === 'desc' ? ' ↓' : ' ↑') : ''}</button>
          </th>;
        })}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={`${offset}-${index}`} className="border-b border-line/60">{columns.map(column => {
          const value = row[column.key] ?? null;
          const wide = column.width === 'wide';
          return <td key={column.key} title={column.type === 'text' ? String(value ?? '') : exactCellTitle(value, column)} className={`px-2 py-1 ${column.type === 'text' ? `${wide ? 'max-w-[420px] truncate font-mono text-[12px]' : 'whitespace-nowrap'}` : 'whitespace-nowrap text-right tabular-nums'}`}>{formatDatasetCell(value, column)}</td>;
        })}</tr>)}</tbody>
      </table>
    </div>
    {hiddenInTable > 0 && <p className="text-[11px] text-muted">The CSV also includes {hiddenInTable} more column{hiddenInTable === 1 ? '' : 's'} and unrounded values.</p>}
    {dataset.totalRows > PAGE_SIZE && <div className="flex items-center justify-between gap-2 text-xs text-muted">
      <span>Rows {(offset + 1).toLocaleString('en-US')}–{last.toLocaleString('en-US')} of {dataset.totalRows.toLocaleString('en-US')}</span>
      <div className="flex gap-2">
        <button type="button" disabled={offset === 0 || loading} onClick={() => setOffset(value => Math.max(0, value - PAGE_SIZE))} className="min-h-9 rounded-lg border border-edge px-3 font-semibold disabled:opacity-40">Previous</button>
        <button type="button" disabled={last >= dataset.totalRows || loading} onClick={() => setOffset(value => value + PAGE_SIZE)} className="min-h-9 rounded-lg border border-edge px-3 font-semibold disabled:opacity-40">Next</button>
      </div>
    </div>}
  </div>;
}
