'use client';

import { SlideBody, COMPARE_SHORT } from './SlideBody';
import type { ResolvedDeck } from '@/lib/report-types';

/**
 * Continuous screen response for Ask/Voice. The presentation component remains
 * available for saved decks and deliberate slide-by-slide presentations.
 */
export function UnifiedAssistantResponse({
  deck,
  toolbar,
}: {
  deck: ResolvedDeck;
  toolbar?: React.ReactNode;
}) {
  return (
    <article className="overflow-visible rounded-xl border border-edge bg-white p-4 sm:p-5">
      <header className="border-b border-edge pb-4">
        <div className="label-mono">{deck.rangeLabel} · by {deck.granularity}</div>
        <h3 className="mt-1.5 text-2xl font-semibold tracking-tight">{deck.title}</h3>
        {deck.subtitle && <p className="mt-1.5 max-w-3xl text-sm text-muted">{deck.subtitle}</p>}
        <div className="mt-2 font-mono text-[11px] text-muted">
          Comparison: {COMPARE_SHORT[deck.compare]}
          {deck.comparisonRange && ` (${deck.comparisonRange.from} → ${deck.comparisonRange.to})`}
        </div>
        {deck.notice && (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {deck.notice}
          </p>
        )}
        {toolbar && <div className="mt-4">{toolbar}</div>}
      </header>

      <div className="space-y-4 pt-4">
        {deck.slides.map((slide, index) => (
          <section key={`${slide.type}-${index}`} className="rounded-xl border border-edge bg-canvas p-4 sm:p-5">
            <div className="mb-4">
              <div className="label-mono">{String(index + 1).padStart(2, '0')} · {slide.type.replace('_', ' ')}</div>
              <h4 className="mt-1 text-lg font-semibold tracking-tight">{slide.title}</h4>
              {slide.subtitle && <p className="mt-1 text-sm text-muted">{slide.subtitle}</p>}
            </div>
            <SlideBody slide={slide} deck={deck} />
          </section>
        ))}
      </div>
    </article>
  );
}
