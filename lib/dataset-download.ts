import type { MouseEvent } from 'react';
import type { DatasetDescriptor } from './ai-dataset-store';
import { csvChunks, datasetWorkbook, fileName, tableOf, XLSX_MAX_ROWS, XLSX_TOO_LARGE } from './dataset-files';
import { rowsInBrowser } from './dataset-rows';
import { XLSX_TYPE } from './xlsx';

export const csvHref = (id: string) => `/api/claude/dataset?id=${encodeURIComponent(id)}&format=csv`;
export const xlsxHref = (id: string) => `/api/claude/dataset?id=${encodeURIComponent(id)}&format=xlsx`;

/** Hands a finished file to the browser. */
export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file); const link = document.createElement('a');
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
/** A file the server prepares. An expired report shows a message on the page instead of a broken download. */
export async function saveFromServer(href: string, failure: string, fallbackName: string) {
  const response = await fetch(href);
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || failure);
  saveFile(await response.blob(), response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? fallbackName);
}

export const downloadCsv = (event: MouseEvent<HTMLAnchorElement>, dataset: DatasetDescriptor, onError: (message: string) => void) => download(event, dataset, 'csv', onError);
export const downloadXlsx = (event: MouseEvent<HTMLAnchorElement>, dataset: DatasetDescriptor, onError: (message: string) => void) => download(event, dataset, 'xlsx', onError);
/** Prepared in the browser when it has or can put together the rows, otherwise by the server; the file is the same. */
async function download(event: MouseEvent<HTMLAnchorElement>, dataset: DatasetDescriptor, format: 'csv' | 'xlsx', onError: (message: string) => void) {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault(); onError('');
  try {
    if (format === 'xlsx' && dataset.totalRows > XLSX_MAX_ROWS) throw new Error(XLSX_TOO_LARGE);
    const rows = await rowsInBrowser(dataset)?.catch(() => null);
    if (!rows) return await saveFromServer((format === 'csv' ? csvHref : xlsxHref)(dataset.id), 'The file could not be downloaded.', fileName(dataset, format));
    const table = tableOf(dataset, rows);
    saveFile(format === 'csv' ? new Blob(['\uFEFF', ...csvChunks(table)], { type: 'text/csv;charset=utf-8' }) : new Blob([datasetWorkbook(table)], { type: XLSX_TYPE }), fileName(dataset, format));
  } catch (cause) { onError(cause instanceof Error ? cause.message : 'The file could not be downloaded.'); }
}
