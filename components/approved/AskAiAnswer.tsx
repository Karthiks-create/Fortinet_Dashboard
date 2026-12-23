'use client';

import { useState } from 'react';
import { Download, FileSpreadsheet, FileText, Presentation, Sparkles } from 'lucide-react';
import { updatedOn } from '@/lib/data-status';
import { SlideBody } from '../SlideBody';
import { RichText } from '../slides/RichText';
import { CollapsibleSection } from './CollapsibleSection';
import { DatasetTable } from './DatasetTable';
import { PaidRequestCard } from './PaidRequestCard';
import { csvHref, downloadCsv, downloadXlsx, xlsxHref } from '@/lib/dataset-download';
import { SECTION } from '@/lib/visibility';
import type { DatasetDescriptor } from '@/lib/ai-dataset-store';
import type { PaidRequest, ResolvedDeck, ResolvedSlide } from '@/lib/report-types';

const ACTION = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-muted transition hover:bg-[#eef3ef] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#176655] disabled:opacity-50';
const FULL_NOUN: Record<string, string> = { keywords: 'keywords', pages: 'pages', breakdown_country: 'countries', breakdown_device: 'devices', breakdown_searchAppearance: 'search appearance types' };

/** Discreet line stating what the answer is based on: client, source, period, comparison, filters. */
export function AnswerContextLine({ deck }: { deck: ResolvedDeck }) {
  const context = deck.context;
  if (!context) return null;
  // One line per source when GA4, Ahrefs or several sources are used: they differ in coverage and period.
  if (context.sourceNotes?.length) return <ul aria-label="Sources of this answer" className="grid gap-0.5 text-[12.5px] leading-5 text-muted" data-answer-context>{context.sourceNotes.map((note, index) => <li key={index}><span className="font-semibold text-ink">{note.source}</span>, {note.period}: {note.covers}.{[note.status, updatedOn(note.updated)].filter(Boolean).map(text => ` ${text}.`).join('')}</li>)}</ul>;
  const items = [context.client, ...context.sources, context.period && `${context.period}${context.periodDates && context.periodDates !== context.period ? ` (${context.periodDates})` : ''}`, context.comparison && `vs ${context.comparison}`, ...context.filters, updatedOn(context.updated)].filter(Boolean) as string[];
  return <p className="text-[12.5px] leading-5 text-muted" data-answer-context>{items.map((item, index) => <span key={index}>{index > 0 && <span aria-hidden="true" className="px-1.5 text-edge">•</span>}{item}</span>)}</p>;
}

function SlideBlock({ slide, deck, heading = true }: { slide: ResolvedSlide; deck: ResolvedDeck; heading?: boolean }) {
  return <section className="min-w-0">
    {heading && <div className="mb-2"><h3 className="text-[15px] font-semibold text-ink">{slide.title}</h3>{slide.subtitle && <p className="mt-0.5 text-xs text-muted">{slide.subtitle}</p>}</div>}
    <SlideBody slide={slide} deck={deck} />
  </section>;
}

/**
 * One Ask AI answer, laid out for the kind of question: the answer and the requested
 * table are visible; metrics, charts, findings, recommendations, supporting data and
 * report details are collapsed (chevron on the right) and only present when they have content.
 */
/** "Refresh the …" would ask for a purchase again, so the stored data is asked for instead. */
export const questionAfterPurchase = (question: string, request: PaidRequest) => /\b(?:refresh|update|renew|buy|new|fresh|live)\b/i.test(question) ? `Show ${request.title.replace(/^[A-Z](?=[a-z])/, letter => letter.toLowerCase())} from ${request.provider === 'semrush' ? 'Semrush' : 'Ahrefs'}` : question;

export function AskAiAnswer({ deck, datasets, contextId, onAsk }: { deck: ResolvedDeck; datasets: DatasetDescriptor[]; contextId: string | null; onAsk?: (question: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [exportError, setExportError] = useState('');
  const layout = deck.layout ?? { primary: [], sections: [] };
  const byId = new Map(datasets.map(dataset => [dataset.id, dataset]));
  const results = (deck.datasets?.result ?? []).map(id => byId.get(id)).filter(Boolean) as DatasetDescriptor[];
  const supporting = datasets.filter(dataset => dataset.role !== 'result' && dataset.role !== 'full');
  // CSV defaults to the requested scope: the result records, else the primary supporting table.
  const csv = results.length ? results : supporting.slice(0, 1);
  const full = (deck.datasets?.full ?? []).map(id => byId.get(id)).filter(Boolean) as DatasetDescriptor[];

  async function exportPptx() {
    if (!contextId) return;
    setBusy(true); setExportError('');
    try {
      const response = await fetch('/api/export/pptx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contextId }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'The presentation could not be created.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url; link.download = `${(deck.subtitle || deck.title).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}.pptx`; link.click();
      URL.revokeObjectURL(url);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : 'The presentation could not be created.'); } finally { setBusy(false); }
  }
  async function exportWorkbook() {
    if (!contextId) return;
    setBusy(true); setExportError('');
    try {
      const response = await fetch(`/api/export/xlsx?contextId=${encodeURIComponent(contextId)}`);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'The Excel file could not be created.');
      const name = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'report.xlsx'; const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url; link.download = name; link.click(); URL.revokeObjectURL(url);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : 'The Excel file could not be created.'); } finally { setBusy(false); }
  }
  function printAnswer(event: React.MouseEvent<HTMLButtonElement>) {
    const turn = event.currentTarget.closest('[data-turn]');
    turn?.setAttribute('data-print-target', '');
    document.body.setAttribute('data-print-answer', '');
    const clear = () => { turn?.removeAttribute('data-print-target'); document.body.removeAttribute('data-print-answer'); window.removeEventListener('afterprint', clear); };
    window.addEventListener('afterprint', clear);
    window.print();
  }

  const hasSlides = (keys: string[]) => layout.sections.filter(section => keys.includes(section.key));
  const findings = deck.findings ?? [];
  const recommendations = deck.recommendations ?? [];
  const unavailable = deck.answerKind === 'unavailable' || deck.answerKind === 'clarification';
  // A calculated list can be interpreted on request; that is when Claude is used.
  const explainable = Boolean(onAsk && contextId) && !unavailable && !findings.length && !recommendations.length && ['ranking', 'comparison', 'breakdown', 'history', 'distribution'].includes(deck.answerKind ?? '');
  const bullets = (items: string[]) => <ul className="grid max-w-[760px] list-disc gap-2 pl-5 text-[14.5px] leading-6 text-ink marker:text-[#176655]">{items.map((item, index) => <li key={index}><RichText text={item} /></li>)}</ul>;

  if (unavailable) return <div data-answer data-answer-kind={deck.answerKind} className="max-w-[760px] rounded-xl bg-[#f6f8f6] px-4 py-3.5">
    {deck.subtitle && <p className="text-[15px] font-semibold text-ink">{deck.subtitle}</p>}
    <div className="mt-0.5 text-[14.5px] leading-6 text-[#3c5048]" data-answer-text><RichText text={deck.answer ?? ''} /></div>
    {deck.paidRequest && <PaidRequestCard request={deck.paidRequest} onShow={onAsk ? () => onAsk(questionAfterPurchase(deck.title, deck.paidRequest!)) : undefined} />}
    {(deck.issue?.suggestions.length ?? 0) > 0 && <div className="mt-3 grid gap-2" data-suggestions><p className="text-[13px] text-muted">Try asking:</p><div className="flex flex-wrap gap-2">{deck.issue!.suggestions.map(question => <button key={question} type="button" disabled={!onAsk} onClick={() => onAsk?.(question)} className="min-h-9 rounded-md border border-[#d5ddd7] bg-white px-3 py-1.5 text-left text-[13px] font-medium text-ink hover:border-[#9eb9ad] disabled:opacity-50">{question}</button>)}</div></div>}
  </div>;

  return <div className="grid gap-5" data-answer data-answer-kind={deck.answerKind}>
    <div className="grid gap-2">
      <AnswerContextLine deck={deck} />
      {deck.notice && <p className="max-w-[760px] text-[13px] leading-5 text-muted" data-answer-notice>{deck.notice}</p>}
      <div className={`max-w-[760px] text-[15.5px] leading-7 text-ink `} data-answer-text><RichText text={deck.answer ?? ''} /></div>
      {deck.exportReady && <div data-print-hide><button type="button" data-workbook onClick={() => void exportWorkbook()} disabled={busy} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#176655] px-4 text-[14px] font-semibold text-white hover:bg-[#12513f] disabled:opacity-60"><FileSpreadsheet size={16} aria-hidden="true" /> {busy ? 'Preparing…' : 'Download Excel file'}</button></div>}
      {deck.assumption && <p className="max-w-[760px] text-[13px] leading-5 text-muted" data-answer-assumption>{deck.assumption}</p>}
    </div>

    {layout.primary.map(index => deck.slides[index] && <SlideBlock key={index} slide={deck.slides[index]} deck={deck} />)}

    <div className="flex flex-wrap items-center gap-1 border-y border-edge py-1.5" data-answer-actions data-print-hide>
      {csv.map(dataset => <a key={dataset.id} href={csvHref(dataset.id)} onClick={event => void downloadCsv(event, dataset.id, setExportError)} className={ACTION} data-csv-scope={dataset.role ?? 'supporting'}><Download size={15} aria-hidden="true" /> {csv.length > 1 ? `CSV: ${dataset.title}` : 'CSV'}</a>)}
      {results.length > 1 && contextId ? <button type="button" onClick={() => void exportWorkbook()} disabled={busy} className={ACTION}><FileSpreadsheet size={15} aria-hidden="true" /> Excel</button> : results.map(dataset => <a key={`x-${dataset.id}`} href={xlsxHref(dataset.id)} onClick={event => void downloadXlsx(event, dataset.id, setExportError)} className={ACTION}><FileSpreadsheet size={15} aria-hidden="true" /> Excel</a>)}
      {contextId && <button type="button" onClick={() => void exportPptx()} disabled={busy} className={ACTION}><Presentation size={15} aria-hidden="true" /> {busy ? 'Preparing…' : 'PowerPoint'}</button>}
      <button type="button" onClick={printAnswer} className={ACTION}><FileText size={15} aria-hidden="true" /> PDF</button>
      {explainable && <button type="button" onClick={() => onAsk?.('Explain these results')} className={`${ACTION} text-[#176655] sm:ml-auto`}><Sparkles size={15} aria-hidden="true" /> Explain these results</button>}
      {exportError && <span role="alert" className="text-xs text-red-700">{exportError}</span>}
    </div>

    <div className="grid" data-answer-sections>
      {hasSlides(['kpis', 'charts']).map(section => <CollapsibleSection key={section.key} variant="plain" title={section.title}>
        <div className="grid gap-6">{section.slides.map(index => deck.slides[index] && <SlideBlock key={index} slide={deck.slides[index]} deck={deck} heading={section.slides.length > 1 || section.key === 'charts'} />)}</div>
      </CollapsibleSection>)}
      {findings.length + recommendations.length > 0 && <CollapsibleSection variant="plain" title={SECTION.insights}><div className="grid gap-4">
        {findings.length > 0 && <div>{recommendations.length > 0 && <h3 className="mb-1.5 text-[14px] font-semibold text-ink">Insights</h3>}{bullets(findings)}</div>}
        {recommendations.length > 0 && <div>{findings.length > 0 && <h3 className="mb-1.5 text-[14px] font-semibold text-ink">Recommendations</h3>}{bullets(recommendations)}</div>}
      </div></CollapsibleSection>}
      {(hasSlides(['supporting']).length > 0 || supporting.length > 0) && <CollapsibleSection variant="plain" title={SECTION.details}>
        <div className="grid gap-6">
          {hasSlides(['supporting']).flatMap(section => section.slides).map(index => deck.slides[index] && <SlideBlock key={index} slide={deck.slides[index]} deck={deck} />)}
          {supporting.map(dataset => <section key={dataset.id}><h3 className="mb-2 text-[15px] font-semibold text-ink">{dataset.title}</h3><DatasetTable dataset={dataset} /></section>)}
        </div>
      </CollapsibleSection>}
      {full.map(dataset => <CollapsibleSection key={dataset.id} variant="plain" title={`All retrieved ${FULL_NOUN[dataset.kind] ?? 'rows'}`} meta={`${dataset.totalRows.toLocaleString('en-US')} rows · optional`}>
        <p className="mb-2 text-xs text-muted">Everything retrieved for this question, before filtering and ranking. Kept for follow-up questions and analysis.</p>
        <DatasetTable dataset={dataset} />
      </CollapsibleSection>)}
      {(deck.details?.length ?? 0) > 0 && <CollapsibleSection variant="plain" title="Report details">
        <dl className="grid max-w-[860px] gap-x-6 gap-y-2.5 text-[13px] sm:grid-cols-[170px_minmax(0,1fr)]" data-report-details>
          {deck.details!.map(item => <div key={item.label} className="contents"><dt className="font-medium text-muted">{item.label}</dt><dd className="whitespace-pre-line text-ink">{item.value}</dd></div>)}
        </dl>
      </CollapsibleSection>}
    </div>
  </div>;
}
