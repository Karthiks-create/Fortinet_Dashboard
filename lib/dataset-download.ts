import type { MouseEvent } from 'react';

export const csvHref = (id: string) => `/api/claude/dataset?id=${encodeURIComponent(id)}&format=csv`;

export const xlsxHref = (id: string) => `/api/claude/dataset?id=${encodeURIComponent(id)}&format=xlsx`;

/** Checks that the report still exists before the browser starts the download, so an expired one shows a message on the page. */
export const downloadCsv = (event: MouseEvent<HTMLAnchorElement>, id: string, onError: (message: string) => void) => download(event, id, csvHref(id), onError);
export const downloadXlsx = (event: MouseEvent<HTMLAnchorElement>, id: string, onError: (message: string) => void) => download(event, id, xlsxHref(id), onError);
async function download(event: MouseEvent<HTMLAnchorElement>, id: string, href: string, onError: (message: string) => void) {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault(); onError('');
  try {
    const response = await fetch(`/api/claude/dataset?id=${encodeURIComponent(id)}&limit=1`);
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'The file could not be downloaded.');
    window.location.assign(href);
  } catch (cause) { onError(cause instanceof Error ? cause.message : 'The file could not be downloaded.'); }
}
