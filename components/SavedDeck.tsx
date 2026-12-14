'use client';

import { DeckStage } from './DeckStage';
import { DeckToolbar } from './DeckToolbar';
import type { ResolvedDeck } from '@/lib/report-types';
import Link from 'next/link';

/** A saved presentation on its own URL — the shareable artefact. */
export function SavedDeck({ deck, slug }: { deck: ResolvedDeck; slug: string }) {
  return (
    <DeckStage
      deck={deck}
      toolbar={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DeckToolbar deck={deck} slug={slug} />
          <Link href="/" className="font-mono text-[11px] text-muted hover:text-ink">
            + New presentation
          </Link>
        </div>
      }
    />
  );
}
