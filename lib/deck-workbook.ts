import type { DatasetColumn, DatasetRow } from './ai-dataset-store';
import { updatedOn } from './data-status';
import { businessPeriod } from './reporting-periods';
import type { ResolvedDeck } from './report-types';
import { createWorkbook, type Sheet, type SheetCell } from './xlsx';

const MAX_ROWS = 10_000;
export const workbookName = (deck: ResolvedDeck) => `${(deck.subtitle || deck.title).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 80) || 'report'}.xlsx`;
/** The tables of an answer, one sheet each with all rows of the result, and a sheet with the question, sources and notes. */
export function deckWorkbook(deck: ResolvedDeck, dataset: (id: string) => { columns: DatasetColumn[]; rows: DatasetRow[]; range?: { start: string; end: string } } | null | undefined): Uint8Array<ArrayBuffer> {
  const context = deck.context; const period = context ? `${context.period}${context.comparison ? `, compared with ${context.comparison}` : ''}` : deck.rangeLabel; const sheets: Sheet[] = [];
  const shown = [...(deck.layout?.primary ?? []), ...(deck.layout?.sections ?? []).filter(section => section.key === 'supporting').flatMap(section => section.slides)];
  for (const index of shown) {
    const slide = deck.slides[index]; if (slide?.type !== 'data_table') continue;
    const stored = slide.datasetId ? dataset(slide.datasetId) : null; const columns = stored?.columns ?? slide.exportTable?.columns ?? slide.columns; const rows = stored?.rows ?? slide.exportTable?.rows ?? slide.rows;
    sheets.push({ name: slide.title, intro: [slide.title, stored?.range && (stored.range.start !== deck.range.from || stored.range.end !== deck.range.to) ? businessPeriod(stored.range) : period, ...(slide.note ? [slide.note] : [])], rows: [columns.map(column => column.label), ...rows.slice(0, MAX_ROWS).map(row => columns.map(column => (row[column.key] ?? null) as SheetCell))] });
  }
  const plain = (text: string) => text.replace(/\*\*(.+?)\*\*/g, '$1');
  const notes: SheetCell[][] = [['Topic', 'Details'], ['Question', deck.title], ...(context ? [['Client', context.client], ['Period', `${context.period}${context.periodDates && context.periodDates !== context.period ? ` (${context.periodDates})` : ''}`], ...(context.comparison ? [['Compared with', context.comparison]] : []), ...context.filters.map(filter => ['Filter', filter])] : []),
    ...(context?.sourceNotes?.length ? context.sourceNotes.map(note => ['Source', `${note.source}: ${note.covers}, ${note.period}.${[note.status, updatedOn(note.updated)].filter(Boolean).map(text => ` ${text}.`).join('')}`]) : [...(context?.sources ?? []).map(source => ['Source', source]), ...(context?.updated ? [['Updated', updatedOn(context.updated).replace(/^Updated /, '')]] : [])]),
    ...(deck.notice ? [['Note', deck.notice]] : []), ...(deck.answer && !deck.exportReady ? [['Answer', plain(deck.answer)]] : []), ...(deck.findings ?? []).map(item => ['Finding', plain(item)]), ...(deck.recommendations ?? []).map(item => ['Recommendation', plain(item)]), ...(deck.details ?? []).map(item => [item.label, item.value])];
  return createWorkbook([...sheets, { name: 'Sources and notes', rows: notes }]);
}
