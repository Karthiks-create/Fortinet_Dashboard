'use client';

import { useEffect, useState } from 'react';
import { DeckStage } from './DeckStage';
import { DeckToolbar } from './DeckToolbar';
import type { ResolvedDeck } from '@/lib/report-types';
import { MicButton, SpeakerToggle, deckSummaryForSpeech, speak, stopSpeaking, useVoiceInput } from './VoiceInput';
import { StandardReports } from './StandardReports';

const EXAMPLES = [
  'Show organic traffic from March to June',
  'Non-branded organic vs goal, last 6 months',
  'LLM traffic by assistant this year, indexed',
  'Keyword performance Q1 vs Q1 last year',
  'Which blog pages lost the most traffic last quarter?',
];

export function Studio() {
  const [prompt, setPrompt] = useState('');
  const [deck, setDeck] = useState<ResolvedDeck | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readAloud, setReadAloud] = useState(true);
  const [mode, setMode] = useState<'standard' | 'dynamic'>('standard');
  const saved: { slug: string; title: string }[] = [];

  // Voice: the live transcript fills the box; when the person stops talking
  // the question is sent, and the answer is read back if they asked by voice.
  const voice = useVoiceInput(setPrompt, (text) => ask(text, { spoken: true }));
  const toggleMic = () => (voice.listening ? voice.stop() : voice.start());

  async function ask(question: string, opts: { spoken?: boolean } = {}) {
    if (!question.trim() || loading) return;
    stopSpeaking();
    setLoading(true);
    setError(null);
    try {
      // Refresh the free GSC source before asking Gemini to build a deck. The
      // existing connector persists the live rows, while Semrush remains
      const res = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: question }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Request failed');
      setDeck(json.deck);
      if (opts.spoken && readAloud) speak(deckSummaryForSpeech(json.deck));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong';
      setError(message);
      if (opts.spoken && readAloud) speak(message);
    } finally {
      setLoading(false);
    }
  }

  function submitPrompt(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(prompt);
  }

  async function loadDemo() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/demo');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Could not load the sample');
      setDeck(json.deck);
      setPrompt('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }

  /** Pull from the sources, re-render the deck, and say what happened. */
  async function refreshData(): Promise<string> {
    if (!deck) return '';
    const response = await fetch('/api/data', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ spec: deck.spec }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error ?? 'Live report refresh failed');
    setDeck(payload.deck);
    return 'Live GSC data refreshed';
    /*
    const sync = await fetch('/api/sync?source=all', { method: 'POST' });
    const syncJson = (await sync.json().catch(() => ({}))) as {
      error?: string;
      results?: { source: string; status: string; rows: number; message?: string }[];
    };
    if (!syncJson.results) return syncJson.error ?? `Sync failed (${sync.status})`;

    const bySource = new Map<string, { rows: number; status: string; message?: string }>();
    for (const r of syncJson.results) {
      const prev = bySource.get(r.source);
      if (!prev || r.status === 'ok' || (r.status === 'error' && prev.status !== 'ok')) {
        bySource.set(r.source, { rows: (prev?.rows ?? 0) + r.rows, status: r.status, message: r.message });
      } else prev.rows += r.rows;
    }
    const note = [...bySource]
      .filter(([, r]) => r.message !== 'not configured')
      .map(([source, r]) =>
        r.status === 'ok' ? `${source}: ${r.rows} rows` : r.status === 'error' ? `${source}: failed — ${r.message}` : `${source}: ${r.message}`
      )
      .join(' · ');

    if (deck) {
      const res = await fetch('/api/data', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spec: deck.spec }),
      });
      const json = await res.json();
      if (res.ok) setDeck(json.deck);
    }
    return note || 'No sources configured';
    */
  }

  // ---------------- Deck on screen ----------------
  if (mode === 'standard') {
    return (
      <div className="min-h-screen bg-[#f4f2ee]">
        <div className="border-b border-line bg-white">
          <div className="mx-auto flex max-w-[1400px] items-center justify-between px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3"><img src="/images/fortinet-logo.png" alt="Fortinet" className="h-7 w-auto" /><span className="hidden h-6 w-px bg-line sm:block" /><span className="font-normal text-muted">Marketing Intelligence</span></div>
            <div className="flex gap-1 rounded-lg border border-line p-1 text-xs">
              <button className="rounded-md bg-ink px-3 py-1.5 font-medium text-white">Standard Reports</button>
              <button onClick={() => setMode('dynamic')} className="rounded-md px-3 py-1.5 text-muted hover:text-ink">Dynamic Reports</button>
            </div>
          </div>
        </div>
        <StandardReports />
      </div>
    );
  }

  if (deck) {
    return (
      <div>
        <div className="no-print border-b border-line bg-white px-4 py-2 text-right sm:px-6">
          <button onClick={() => setMode('standard')} className="text-xs text-muted hover:text-ink">← Standard Reports</button>
        </div>
        <div className="no-print border-b border-line bg-white">
          <form
            onSubmit={submitPrompt}
            className="mx-auto flex max-w-[1400px] items-center gap-2 px-4 py-2.5 sm:px-6"
          >
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={voice.listening ? 'Listening… ask your question' : 'Ask for another range…'}
              className="min-w-0 flex-1 rounded-lg border border-line px-3 py-1.5 text-sm outline-none ring-accent/30 focus:ring-2"
            />
            <MicButton size="sm" supported={voice.supported} listening={voice.listening} onClick={toggleMic} />
            <button
              type="submit"
              disabled={loading}
              className="shrink-0 rounded-lg bg-ink px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {loading ? 'Building…' : 'Rebuild'}
            </button>
            <button
              type="button"
              onClick={() => {
                stopSpeaking();
                setDeck(null);
              }}
              className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:text-ink"
            >
              Close
            </button>
          </form>
          {voice.supported && (
            <div className="mx-auto max-w-[1400px] px-4 pb-2 sm:px-6">
              <SpeakerToggle on={readAloud} onChange={setReadAloud} />
            </div>
          )}
          {(error || voice.error) && (
            <p className="mx-auto max-w-[1400px] px-4 pb-2 text-sm text-red-700 sm:px-6">{error ?? voice.error}</p>
          )}
        </div>

        <DeckStage
          deck={deck}
          toolbar={
            <DeckToolbar deck={deck} onRefresh={refreshData} />
          }
        />
      </div>
    );
  }

  // ---------------- Empty state ----------------
  return (
    <div className="min-h-screen bg-[#f4f2ee]">
      <div className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3"><img src="/images/fortinet-logo.png" alt="Fortinet" className="h-7 w-auto" /><span className="hidden h-6 w-px bg-line sm:block" /><span className="font-normal text-muted">Marketing Intelligence</span></div>
          <button onClick={() => setMode('standard')} className="rounded-md bg-ink px-3 py-1.5 text-xs font-medium text-white">Standard Reports</button>
        </div>
      </div>
      <div className="mx-auto max-w-3xl px-4 py-20 sm:px-6">
      <div className="text-center">
        <div className="label-mono">Dynamic Reports</div>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">
          Ask for a date range. Get a presentation.
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-muted">
          Gemini picks the metrics, the range and the slide types. The numbers are read straight
          from your database — never written by the model.
        </p>
      </div>

          <form
        onSubmit={submitPrompt}
        className="mt-8 flex flex-col gap-2 sm:flex-row"
      >
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            voice.listening ? 'Listening… ask your question' : 'e.g. show me organic traffic from March to June'
          }
          className="flex-1 rounded-xl border border-line bg-white px-4 py-3 text-sm outline-none ring-accent/30 focus:ring-2"
        />
        <MicButton supported={voice.supported} listening={voice.listening} onClick={toggleMic} />
        <button
          type="submit"
          disabled={loading}
          className="rounded-xl bg-ink px-5 py-3 text-sm font-medium text-white disabled:opacity-50"
        >
          {loading ? 'Building…' : 'Build deck'}
        </button>
      </form>

      {voice.supported && (
        <div className="mt-3 flex items-center justify-center gap-4 text-xs text-muted">
          <span>Click the mic and ask out loud. It sends when you stop talking.</span>
          <SpeakerToggle on={readAloud} onChange={setReadAloud} />
        </div>
      )}

      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            onClick={() => {
              setPrompt(example);
              ask(example);
            }}
            className="rounded-full border border-line bg-white px-3 py-1.5 text-xs text-muted transition hover:border-ink hover:text-ink"
          >
            {example}
          </button>
        ))}
      </div>

      {(error || voice.error) && (
        <p className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error ?? voice.error}
        </p>
      )}

      <div className="mt-10 text-center">
        <button
          onClick={loadDemo}
          className="rounded-lg border border-line bg-white px-4 py-2 text-sm hover:border-ink"
        >
          See a sample deck
        </button>
      </div>

      {false && (
        <div className="mt-12 border-t border-line pt-6">
          <div className="label-mono mb-3">Saved presentations</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {saved.slice(0, 8).map((d) => (
              <a
                key={d.slug}
                href={`/d/${d.slug}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-line bg-white px-4 py-3 text-sm transition hover:border-ink"
              >
                <span className="min-w-0 truncate">{d.title}</span>
                <span className="shrink-0 text-accent">›</span>
              </a>
            ))}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
