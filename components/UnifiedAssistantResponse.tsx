'use client';

import { SlideBody, COMPARE_SHORT } from './SlideBody';
import { CollapsibleSection } from './approved/CollapsibleSection';
import { RichText } from './slides/RichText';
import type { ResolvedDeck, ResolvedSlide } from '@/lib/report-types';

export const VERIFIED_LABEL = 'VERIFIED FIGURES';

/**
 * Which sections start open.
 * Both layouts: KPI cards, line charts and tables open; area, bar, pie and donut charts
 * (including comparison bars and breakdown charts) collapsed.
 * - standard (dashboard Ask/Voice): the analysis (insights) is collapsed too.
 * - ask-ai: the analysis is open.
 */
export type ResponseLayout = 'standard' | 'ask-ai';

export function sectionDefaultOpen(slide: ResolvedSlide, layout: ResponseLayout) {
  if (slide.type === 'insights') return layout === 'ask-ai';
  if (slide.type === 'trend_chart') return slide.chart === 'line';
  return slide.type === 'kpi_tiles' || slide.type === 'page_table';
}

/** Splits the code-generated verified figures out of the analysis slide. */
export function separateVerifiedFigures(deck: ResolvedDeck) {
  let verified: string | null = null;
  const slides = deck.slides.map(slide => {
    if (slide.type !== 'insights') return slide;
    const found = slide.insights.find(insight => insight.label === VERIFIED_LABEL);
    if (!found) return slide;
    verified = found.body;
    return { ...slide, insights: slide.insights.filter(insight => insight !== found) };
  });
  return { verified: verified as string | null, slides };
}

export function VerifiedFiguresCard({ body }: { body: string }) {
  return <section aria-label="Verified figures" data-verified-figures className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-emerald-800">✓ {VERIFIED_LABEL}</h4>
      <span className="text-[11px] text-emerald-900/70">Calculated by code directly from Google Search Console, not written by the AI.</span>
    </div>
    <div className="mt-1.5 text-sm leading-relaxed text-ink"><RichText text={body} /></div>
  </section>;
}

/** Continuous screen response for Ask/Voice with independently collapsible sections. */
export function UnifiedAssistantResponse({ deck, toolbar, layout = 'standard' }: { deck: ResolvedDeck; toolbar?: React.ReactNode; layout?: ResponseLayout }) {
  const { verified, slides } = layout === 'ask-ai' ? separateVerifiedFigures(deck) : { verified: null, slides: deck.slides };
  return <article className="overflow-visible rounded-xl border border-edge bg-white p-4 sm:p-5" data-response-layout={layout}>
    <header className="border-b border-edge pb-4">
      <div className="label-mono">{deck.rangeLabel} · by {deck.granularity}</div>
      <h3 className="mt-1.5 text-2xl font-semibold tracking-tight">{deck.title}</h3>
      {deck.subtitle && <p className="mt-1.5 max-w-3xl text-sm text-muted">{deck.subtitle}</p>}
      <div className="mt-2 font-mono text-[11px] text-muted">Comparison: {deck.comparisonLabel ?? <>{COMPARE_SHORT[deck.compare]}{deck.comparisonRange && ` (${deck.comparisonRange.from} → ${deck.comparisonRange.to})`}</>}</div>
      {deck.notice && <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{deck.notice}</p>}
      {toolbar && <div className="mt-4">{toolbar}</div>}
    </header>
    <div className="space-y-3 pt-4">
      {verified && <VerifiedFiguresCard body={verified} />}
      {slides.map((slide, index) => {
        return <CollapsibleSection key={`${slide.type}-${index}`} title={slide.title} defaultOpen={sectionDefaultOpen(slide, layout)}>
          <div className="mb-4"><div className="label-mono">{String(index + 1).padStart(2, '0')} · {slide.type.replace('_', ' ')}</div>{slide.subtitle && <p className="mt-1 text-sm text-muted">{slide.subtitle}</p>}</div>
          <SlideBody slide={slide} deck={deck} />
        </CollapsibleSection>;
      })}
    </div>
  </article>;
}
