'use client';

import { Presentation } from './Presentation';
import { DeckView } from './DeckView';
import type { ResolvedDeck } from '@/lib/report-types';

/**
 * What the viewer sees (the presentation) and what the printer gets (the full
 * scrolling report) are different shapes of the same deck. Both are rendered;
 * CSS decides which is visible, so "Export PDF" captures every slide even
 * though the presentation only shows one at a time.
 */
export function DeckStage({ deck, toolbar }: { deck: ResolvedDeck; toolbar?: React.ReactNode }) {
  return (
    <>
      <div className="screen-only">
        <Presentation deck={deck} toolbar={toolbar} />
      </div>
      <div className="print-only mx-auto max-w-6xl px-4 py-8">
        <DeckView deck={deck} />
      </div>
    </>
  );
}
