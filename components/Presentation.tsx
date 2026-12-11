'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { SlideBody, COMPARE_SHORT } from './SlideBody';
import type { ResolvedDeck } from '@/lib/report-types';

const TYPE_LABEL: Record<string, string> = {
  insights: 'Insights',
  kpi_tiles: 'Metrics',
  trend_chart: 'Trend',
  page_table: 'Pages',
  compare_bars: 'Comparison',
};

/**
 * The deck as a presentation: a table of contents, one slide at a time,
 * section tabs, and keyboard navigation. Charts keep their hover and legend
 * toggles — the whole point of presenting this instead of a PDF.
 */
export function Presentation({
  deck,
  toolbar,
}: {
  deck: ResolvedDeck;
  toolbar?: React.ReactNode;
}) {
  // null = table of contents
  const [index, setIndex] = useState<number | null>(null);
  const [isFullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const last = deck.slides.length - 1;

  const go = useCallback(
    (next: number) => setIndex(Math.max(0, Math.min(last, next))),
    [last]
  );

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      rootRef.current?.requestFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;

      switch (e.key) {
        case 'ArrowRight':
        case 'PageDown':
        case ' ':
          e.preventDefault();
          setIndex((i) => (i === null ? 0 : Math.min(last, i + 1)));
          break;
        case 'ArrowLeft':
        case 'PageUp':
          e.preventDefault();
          setIndex((i) => (i === null ? null : i === 0 ? null : i - 1));
          break;
        case 'Escape':
          if (!document.fullscreenElement) setIndex(null);
          break;
        case 'Home':
          e.preventDefault();
          setIndex(null);
          break;
        case 'f':
        case 'F':
          toggleFullscreen();
          break;
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [last, toggleFullscreen]);

  const current = index === null ? null : deck.slides[index];
  const currentSection =
    current && deck.sections.find((s) => s.key === current.section);

  return (
    <div ref={rootRef} className="flex min-h-screen flex-col bg-canvas">
      {/* ---------------- Top bar ---------------- */}
      <header className="no-print sticky top-0 z-20 border-b border-line bg-white/85 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
          <button
            onClick={() => setIndex(null)}
            className="flex shrink-0 items-center gap-2 text-left"
            title="Table of contents (Home)"
          >
            <img src="/images/fortinet-logo.png" alt="Fortinet" className="h-7 w-auto" />
            <span className="label-mono hidden sm:inline">Marketing Intelligence</span>
          </button>

          {/* Section tabs */}
          <nav className="flex min-w-0 flex-1 justify-center">
            <div className="flex max-w-full gap-1 overflow-x-auto rounded-full bg-canvas p-1">
              {deck.sections.map((section) => {
                const active = current?.section === section.key;
                return (
                  <button
                    key={section.key}
                    onClick={() => go(section.slides[0])}
                    className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                      active ? 'bg-accent text-white' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {section.label}
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Counter + prev/next */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={() => (index === null ? undefined : index === 0 ? setIndex(null) : go(index - 1))}
              disabled={index === null}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-white text-sm disabled:opacity-30"
              aria-label="Previous slide"
            >
              ←
            </button>
            <span className="w-12 text-center font-mono text-[11px] text-muted">
              {index === null ? 'TOC' : `${index + 1}/${deck.slides.length}`}
            </span>
            <button
              onClick={() => go(index === null ? 0 : index + 1)}
              disabled={index === last}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-white text-sm disabled:opacity-30"
              aria-label="Next slide"
            >
              →
            </button>
            <button
              onClick={toggleFullscreen}
              className="ml-1 hidden h-8 items-center rounded-full border border-line bg-white px-3 font-mono text-[10px] text-muted hover:text-ink sm:flex"
              title="Fullscreen (F)"
            >
              {isFullscreen ? 'EXIT' : 'FULL'}
            </button>
          </div>
        </div>
      </header>

      {toolbar && (
        <div className="no-print border-b border-line bg-white/60">
          <div className="mx-auto max-w-[1400px] px-4 py-2.5 sm:px-6">{toolbar}</div>
        </div>
      )}

      {/* ---------------- Body ---------------- */}
      <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-8 sm:px-6">
        {index === null ? (
          <TableOfContents deck={deck} onOpen={go} />
        ) : (
          current && (
            <article className="slide">
              <div className="mb-6 border-l-[3px] border-accent pl-4">
                <div className="label-mono text-accent">
                  {currentSection?.index ?? current.sectionIndex} — {current.sectionLabel}
                </div>
                <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">
                  {current.title}
                </h1>
                {current.subtitle && (
                  <p className="mt-2 max-w-3xl text-muted">{current.subtitle}</p>
                )}
              </div>

              {/* Sibling slides within this section */}
              {currentSection && currentSection.slides.length > 1 && (
                <div className="no-print mb-6 flex flex-wrap gap-2">
                  {currentSection.slides.map((slideIndex) => {
                    const sibling = deck.slides[slideIndex];
                    const active = slideIndex === index;
                    return (
                      <button
                        key={slideIndex}
                        onClick={() => go(slideIndex)}
                        className={`rounded-full border px-3.5 py-1.5 text-xs transition ${
                          active
                            ? 'border-accent bg-accent text-white'
                            : 'border-line bg-white text-muted hover:border-ink hover:text-ink'
                        }`}
                      >
                        {sibling.title}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="card p-5 sm:p-7">
                <SlideBody slide={current} deck={deck} chartHeight={400} />
              </div>

              <footer className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <span className="font-mono text-[11px] text-muted">
                  {deck.rangeLabel} · by {deck.granularity} · vs {COMPARE_SHORT[deck.compare]}
                </span>
                <div className="no-print flex items-center gap-1.5">
                  {deck.slides.map((_, i) => (
                    <button
                      key={i}
                      onClick={() => go(i)}
                      aria-label={`Slide ${i + 1}`}
                      className={`h-1.5 rounded-full transition-all ${
                        i === index ? 'w-6 bg-ink' : 'w-1.5 bg-line hover:bg-muted'
                      }`}
                    />
                  ))}
                </div>
              </footer>
            </article>
          )
        )}
      </main>

      <div className="no-print pb-6 text-center font-mono text-[10px] text-muted">
        ← → to navigate · Esc for contents · F for fullscreen
      </div>
    </div>
  );
}

function TableOfContents({
  deck,
  onOpen,
}: {
  deck: ResolvedDeck;
  onOpen: (i: number) => void;
}) {
  return (
    <div>
      <div className="mb-10 text-center">
        <div className="label-mono">{deck.rangeLabel}</div>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">{deck.title}</h1>
        <div className="mx-auto mt-4 h-[3px] w-16 rounded-full bg-accent" />
        <p className="mx-auto mt-4 max-w-2xl text-muted">
          {deck.subtitle ?? 'Select any section to open its slide.'}
        </p>
        {deck.notice && (
          <p className="mx-auto mt-4 max-w-2xl rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {deck.notice}
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {deck.sections.map((section) => (
          <div key={section.key} className="card p-5">
            <div className="flex items-center gap-3 border-b border-line pb-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 font-mono text-xs font-bold text-accent">
                {section.index}
              </span>
              <div>
                <div className="font-semibold">{section.label}</div>
                <div className="font-mono text-[11px] text-muted">
                  {section.slides.length} {section.slides.length === 1 ? 'slide' : 'slides'}
                </div>
              </div>
            </div>

            <div className="mt-3 space-y-2">
              {section.slides.map((slideIndex) => {
                const slide = deck.slides[slideIndex];
                return (
                  <button
                    key={slideIndex}
                    onClick={() => onOpen(slideIndex)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-line px-3.5 py-2.5 text-left transition hover:border-ink"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{slide.title}</span>
                      <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                        {TYPE_LABEL[slide.type] ?? slide.type}
                      </span>
                    </span>
                    <span className="shrink-0 text-accent">›</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-8 text-center">
        <button
          onClick={() => onOpen(0)}
          className="rounded-xl bg-ink px-6 py-3 text-sm font-medium text-white"
        >
          Start presenting →
        </button>
      </div>
    </div>
  );
}
