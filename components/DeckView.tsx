'use client';

import { SlideBody, COMPARE_SHORT } from './SlideBody';
import type { ResolvedDeck } from '@/lib/report-types';

/** The scrolling report view — also what Export PDF prints. */
export function DeckView({ deck }: { deck: ResolvedDeck }) {
  return (
    <div className="space-y-5">
      <header className="px-1">
        <div className="label-mono">
          {deck.rangeLabel} · by {deck.granularity}
        </div>
        <h1 className="mt-1.5 text-3xl font-semibold tracking-tight">{deck.title}</h1>
        {deck.subtitle && <p className="mt-1.5 max-w-3xl text-muted">{deck.subtitle}</p>}
        <div className="mt-2 font-mono text-[11px] text-muted">
          Comparison: {COMPARE_SHORT[deck.compare]}
          {deck.comparisonRange && ` (${deck.comparisonRange.from} → ${deck.comparisonRange.to})`}
        </div>
        {deck.notice && (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {deck.notice}
          </p>
        )}
      </header>

      {deck.slides.map((slide, i) => (
        <section key={i} className="slide card p-5 sm:p-6">
          <div className="mb-4">
            <div className="label-mono">
              {String(i + 1).padStart(2, '0')} — {slide.type.replace('_', ' ')}
            </div>
            <h2 className="mt-1 text-xl font-semibold tracking-tight">{slide.title}</h2>
            {slide.subtitle && <p className="mt-1 text-sm text-muted">{slide.subtitle}</p>}
          </div>

          <SlideBody slide={slide} deck={deck} />
        </section>
      ))}
    </div>
  );
}
